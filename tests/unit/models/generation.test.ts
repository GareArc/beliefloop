import { describe, expect, test } from "bun:test"
import { z } from "zod"
import { ActorKind, type ExecutionContext, type ModelGateway, type ModelMessage, OperationError, OperationErrorCode } from "../../../contracts"
import { normalizeUsage } from "../../../src/infrastructure/models/generation"
import { ScriptedModel } from "../../doubles/model"
import { accepted, CHARGED, completion, execution, fakeVendor, LOOKUP, models, request, SECRET, slow, status, USAGE } from "./support"

const vendor = fakeVendor()
const { generation } = models(vendor.url, { roles: "{ investigator: expert }" })
const ADAPTERS = [
  ["deepseek", generation(ActorKind.Dream)],
  ["openai-compatible", generation(ActorKind.Investigator)],
] as const
const gateway = ADAPTERS[0][1]
const withTools = { ...request, tools: [LOOKUP] }
const toolCall = (args = '{"q":"x"}', name = "lookup", id = "c1") => ({ id, type: "function", function: { name, arguments: args } })

function stopAfter(ms: number, reason: unknown): AbortSignal {
  const controller = new AbortController()
  setTimeout(() => controller.abort(reason), ms)
  return controller.signal
}

describe.each(ADAPTERS)("%s", (_, model) => {
  test("returns a validated answer and records one call with its usage", async () => {
    const { context, started, ended } = execution()
    const { output: _schema, ...recorded } = request
    vendor.reply(accepted())
    const result = await model.generate(request, context)
    expect(result).toEqual({ type: "output", output: { answer: "yes" }, usage: CHARGED, trace: { runId: context.runId, sequence: 1 } })
    expect(started()).toHaveLength(1)
    expect(started()[0]).toMatchObject({
      operation: "model.generate",
      input: { ...recorded, attempt: 1, outputSchema: { required: ["answer"] } },
    })
    expect(ended()).toEqual([
      {
        callId: started()[0].callId,
        output: { finishReason: "stop", content: '{"answer":"yes"}', toolCalls: [] },
        failure: null,
        model: { model: expect.stringContaining("/served"), usage: CHARGED },
      },
    ])
    expect(context.allowance.remaining()).toEqual({ tokens: 15_000 - 15, modelCalls: 6 })
    const { body, headers } = vendor.received.at(-1)!
    expect(body.max_tokens).toBe(100)
    expect(JSON.stringify(body)).toContain('"required')
    expect(headers.get("authorization")).toBe(`Bearer ${SECRET}`)
  })

  test("returns tool calls without running them and sends the private state back", async () => {
    const { context, trace } = execution()
    const thought = "private chain of thought"
    vendor.reply(completion({ content: "Checking", reasoning_content: thought, tool_calls: [toolCall()] }, "tool_calls"))
    const first = await model.generate(withTools, context)
    if (first.type !== "tool_calls") throw new Error(first.type)
    expect(first.message).toMatchObject({ content: "Checking", toolCalls: [{ id: "c1", name: "lookup", input: { q: "x" } }] })

    const messages: ModelMessage[] = [...request.messages, first.message, { role: "tool", toolCallId: "c1", content: { found: 1 } }]
    vendor.reply(accepted())
    expect(await model.generate({ ...withTools, messages }, context)).toMatchObject({ type: "output" })
    const sent = vendor.received.at(-1)!.body.messages
    expect(sent.at(-2)).toMatchObject({ reasoning_content: thought, tool_calls: [{ id: "c1", function: { name: "lookup" } }] })
    expect(sent.at(-1)).toMatchObject({ role: "tool", tool_call_id: "c1", content: '{"found":1}' })
    expect(JSON.stringify(trace.events)).not.toContain(thought)
    expect(JSON.stringify(trace.events)).not.toContain("providerState")
  })

  test.each([
    ["truncation", completion({ content: '{"answer":' }, "length", USAGE), OperationErrorCode.TruncatedOutput],
    ["a filtered answer", completion({ content: "" }, "content_filter", USAGE), OperationErrorCode.Refused],
    ["text that is not JSON", completion({ content: "Sure!" }, "stop", USAGE), OperationErrorCode.MalformedOutput],
    ["an answer of the wrong shape", completion({ content: '{"answer":1}' }, "stop", USAGE), OperationErrorCode.MalformedOutput],
    ["an unknown finish reason", completion({ content: '{"answer":"yes"}' }, "novel", USAGE), OperationErrorCode.MalformedOutput],
    ["no finish reason", completion({ content: '{"answer":"yes"}' }, null, USAGE), OperationErrorCode.MalformedOutput],
    ["announced but absent tool calls", completion({ content: "" }, "tool_calls", USAGE), OperationErrorCode.MalformedOutput],
    ["an unknown tool", completion({ tool_calls: [toolCall("{}", "rm")] }, "tool_calls", USAGE), OperationErrorCode.MalformedOutput],
    ["unreadable arguments", completion({ tool_calls: [toolCall("{bad")] }, "tool_calls", USAGE), OperationErrorCode.MalformedOutput],
    ["repeated call IDs", completion({ tool_calls: [toolCall(), toolCall()] }, "tool_calls", USAGE), OperationErrorCode.MalformedOutput],
  ])("rejects %s after one call, and keeps the answer and its usage", async (_, reply, code) => {
    const { context, ended } = execution()
    vendor.reply(reply)
    await expect(model.generate(withTools, context)).rejects.toMatchObject({ code })
    expect(ended()).toHaveLength(1)
    expect(ended()[0]).toMatchObject({ output: { toolCalls: expect.any(Array) }, failure: { code }, model: { usage: CHARGED } })
    expect(context.allowance.remaining()).toEqual({ tokens: 15_000 - 15, modelCalls: 6 })
  })
})

test("a caller sees the same result, events and allowance from the double and from the gateway", async () => {
  const observe = async (model: ModelGateway) => {
    const { context, trace } = execution()
    const result = await model.generate(request, context)
    return { result, events: trace.events.map(({ name }) => name), remaining: context.allowance.remaining() }
  }
  vendor.reply(accepted())
  expect(await observe(gateway)).toEqual(await observe(new ScriptedModel([{ output: { answer: "yes" }, usage: CHARGED }])))
})

test("a vendor refusal is a refusal", async () => {
  vendor.reply(completion({ content: null, refusal: "I cannot help" }, "stop"))
  const refused = ADAPTERS[1][1].generate(request, execution().context)
  await expect(refused).rejects.toMatchObject({ code: OperationErrorCode.Refused })
})

describe("failed calls", () => {
  test.each([
    [401, {}, OperationErrorCode.Misconfigured],
    [402, {}, OperationErrorCode.Misconfigured],
    [403, {}, OperationErrorCode.Misconfigured],
    [404, {}, OperationErrorCode.Misconfigured],
    [400, { error: { message: "context too long" } }, OperationErrorCode.InvalidInput],
    [400, { error: { message: "m does not support tools" } }, OperationErrorCode.UnsupportedCapability],
    [400, { error: { message: "This response_format type is unavailable now" } }, OperationErrorCode.UnsupportedCapability],
    [413, {}, OperationErrorCode.InvalidInput],
    [418, {}, OperationErrorCode.Unavailable],
  ])("HTTP %i %p is not retried and becomes %s", async (code, body, expected) => {
    const { context, ended } = execution()
    vendor.reply(status(code, body), accepted())
    await expect(gateway.generate(withTools, context)).rejects.toMatchObject({ code: expected })
    expect(ended()).toEqual([
      expect.objectContaining({ output: null, failure: expect.objectContaining({ code: expected }), model: { model: "deepseek/deepseek-flash", usage: null } }),
    ])
  })

  test.each([
    ["not JSON", () => new Response("<html>")],
    ["without choices", () => Response.json({ choices: [] })],
  ])("a successful response that is %s is malformed", async (_, reply) => {
    vendor.reply(reply)
    await expect(gateway.generate(request, execution().context)).rejects.toMatchObject({ code: OperationErrorCode.MalformedOutput })
  })

  test("a retry that succeeds is a second call with its own ID and usage", async () => {
    const { context, started, ended } = execution()
    vendor.reply(status(503), accepted())
    expect(await gateway.generate(request, context)).toMatchObject({ type: "output", trace: { sequence: 3 } })
    expect(started().map(({ input }) => input.attempt)).toEqual([1, 2])
    expect(new Set(started().map(({ callId }) => callId)).size).toBe(2)
    expect(ended().map(({ callId }) => callId)).toEqual(started().map(({ callId }) => callId))
    expect(ended().map(({ failure, model }) => [failure?.code ?? null, model.usage])).toEqual([
      [OperationErrorCode.Unavailable, null],
      [null, CHARGED],
    ])
    expect(context.allowance.remaining()).toEqual({ tokens: 15_000 - 15, modelCalls: 5 })
  })

  test("gives up after three calls", async () => {
    const { context, ended } = execution()
    vendor.reply(status(429), completion({ content: "" }, "insufficient_system_resource", USAGE), status(500), accepted())
    await expect(gateway.generate(request, context)).rejects.toMatchObject({ code: OperationErrorCode.Unavailable })
    expect(ended()).toHaveLength(3)
  })

  test("an unreachable provider is unavailable, and its address stays out of the trace", async () => {
    const unreachable = models("http://127.0.0.1:1/v1").generation(ActorKind.Dream)
    const { context, trace, ended } = execution({ budget: { maxModelCalls: 1 } })
    await expect(unreachable.generate(request, context)).rejects.toMatchObject({ code: OperationErrorCode.BudgetExhausted })
    expect(ended()).toEqual([expect.objectContaining({ failure: expect.objectContaining({ code: OperationErrorCode.Unavailable }) })])
    expect(JSON.stringify(trace.events)).not.toContain("127.0.0.1")
  })
})

describe("limits", () => {
  test("two calls race for the last one and only one starts", async () => {
    const { context, started } = execution({ budget: { maxModelCalls: 1 } })
    vendor.reply(slow(20, accepted()), accepted())
    const before = vendor.received.length
    const results = await Promise.allSettled([gateway.generate(request, context), gateway.generate(request, context)])
    expect(results.map(result => result.status).sort()).toEqual(["fulfilled", "rejected"])
    expect(results.find(result => result.status === "rejected")!.reason).toMatchObject({ code: OperationErrorCode.BudgetExhausted })
    expect(started()).toHaveLength(1)
    expect(vendor.received).toHaveLength(before + 1)
  })

  test("a call may pass the token limit, and the next one does not start", async () => {
    const { context, ended } = execution({ budget: { maxTokens: 20 } })
    vendor.reply(accepted(), accepted(), accepted())
    for (const left of [5, 0]) {
      await gateway.generate(request, context)
      expect(context.allowance.remaining().tokens).toBe(left)
    }
    await expect(gateway.generate(request, context)).rejects.toMatchObject({ code: OperationErrorCode.BudgetExhausted })
    expect(ended().map(({ model }) => model.usage.totalTokens)).toEqual([15, 15])
  })

  test("a call with unknown usage stays unknown and still counts", async () => {
    const { context, ended } = execution()
    vendor.reply(completion({ content: '{"answer":"yes"}' }))
    expect(await gateway.generate(request, context)).toMatchObject({ usage: null })
    expect(ended()[0].model).toEqual({ model: "deepseek/served", usage: null })
    expect(context.allowance.remaining()).toEqual({ tokens: 15_000, modelCalls: 6 })
  })

  const answered: ModelMessage = { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "lookup", input: {} }] }
  test.each<[string, object, OperationErrorCode]>([
    ["is too large", { instructions: "é".repeat(140_000) }, OperationErrorCode.InvalidInput],
    ["has no messages", { messages: [] }, OperationErrorCode.InvalidInput],
    ["allows no output", { maxOutputTokens: 0 }, OperationErrorCode.InvalidInput],
    ["repeats a tool name", { tools: [LOOKUP, LOOKUP] }, OperationErrorCode.InvalidInput],
    ["leaves a tool call open", { messages: [answered] }, OperationErrorCode.InvalidInput],
    ["answers an unknown call", { messages: [{ role: "tool", toolCallId: "c9", content: 1 }] }, OperationErrorCode.InvalidInput],
    ["has foreign provider state", { messages: [{ ...answered, toolCalls: [], providerState: "x" }] }, OperationErrorCode.InvalidInput],
    ["has no JSON schema", { output: z.instanceof(Uint8Array) }, OperationErrorCode.InvalidInput],
  ])("a request that %s makes no call and leaves no event", async (_, change, code) => {
    const { context, trace } = execution()
    const before = vendor.received.length
    await expect(gateway.generate({ ...request, ...change }, context)).rejects.toMatchObject({ code })
    expect(vendor.received).toHaveLength(before)
    expect(trace.events).toEqual([])
    expect(context.allowance.remaining().modelCalls).toBe(7)
  })

  test("a profile without tool calling rejects tools before any call, and still answers without them", async () => {
    const plain = models(vendor.url, { roles: "{ investigator: expert }", extra: ", tools: false" }).generation(ActorKind.Investigator)
    const { context, trace } = execution()
    await expect(plain.generate(withTools, context)).rejects.toMatchObject({ code: OperationErrorCode.UnsupportedCapability })
    expect(trace.events).toEqual([])
    vendor.reply(accepted())
    expect(await plain.generate(request, context)).toMatchObject({ type: "output" })
  })
})

describe.each([OperationErrorCode.Timeout, OperationErrorCode.Cancelled])("stopped by %s", code => {
  const reason = new OperationError(code, "Stopped")

  test("before the call", async () => {
    const { context, trace } = execution({ signal: AbortSignal.abort(reason) })
    await expect(gateway.generate(request, context)).rejects.toBe(reason)
    expect(trace.events).toEqual([])
  })

  test("during the call: the end is still recorded, with unknown usage, and nothing is retried", async () => {
    const { context, ended } = execution({ signal: stopAfter(30, reason) })
    vendor.reply(slow(1_000, accepted()), accepted())
    await expect(gateway.generate(request, context)).rejects.toBe(reason)
    expect(ended()).toEqual([expect.objectContaining({ output: null, failure: reason.toFailure(), model: expect.objectContaining({ usage: null }) })])
    expect(context.allowance.remaining().modelCalls).toBe(6)
  })

  test("while waiting to retry", async () => {
    const { context, ended } = execution({ signal: stopAfter(100, reason) })
    vendor.reply(status(503), accepted())
    await expect(gateway.generate(request, context)).rejects.toBe(reason)
    expect(ended()).toHaveLength(1)
  })
})

describe("secrets", () => {
  const { url } = vendor
  const leaks: [string, () => Response][] = [
    ["an error body and header", () => Response.json({ error: { message: `bad key ${SECRET}` } }, { status: 401, headers: { "x-key": SECRET } })],
    ["an echoed Authorization header", () => new Response(`Authorization: Bearer ${SECRET}`, { status: 400 })],
    ["an error that names the URL", () => Response.json({ error: { message: `POST ${url}/chat/completions?key=${SECRET}` } }, { status: 404 })],
    ["a retryable error", () => Response.json({ error: { message: `${url} rejected ${SECRET}` } }, { status: 503 })],
    ["an unreadable success", () => new Response(`<html>${SECRET} ${url}`, { headers: { "x-key": SECRET } })],
  ]
  test.each(leaks)("%s reaches neither the trace nor the error", async (_, reply) => {
    for (const [, model] of ADAPTERS) {
      const { context, trace } = execution({ budget: { maxModelCalls: 1 } })
      vendor.reply(reply)
      const error = await model.generate(request, context).catch((failure: unknown) => failure)
      expect(error).toBeInstanceOf(OperationError)
      const visible = [Bun.inspect(error), JSON.stringify((error as OperationError).toFailure()), JSON.stringify(trace.events)].join()
      expect(visible).not.toContain(SECRET)
      expect(visible).not.toContain(new URL(url).host)
    }
  })
})

test("runs that share a gateway keep their allowance, trace and cancellation apart", async () => {
  const reason = new OperationError(OperationErrorCode.Cancelled, "Stopped")
  const first = execution({ taskId: "first", signal: stopAfter(30, reason) })
  const second = execution({ taskId: "second", trace: first.trace })
  vendor.reply(slow(100, accepted()), slow(100, accepted()))
  const run = (context: ExecutionContext) => gateway.generate(request, context)
  const [stopped, finished] = await Promise.allSettled([run(first.context), run(second.context)])
  expect(stopped).toEqual({ status: "rejected", reason })
  expect(finished).toMatchObject({ status: "fulfilled", value: { trace: { runId: second.context.runId } } })
  expect(first.context.allowance.remaining()).toEqual({ tokens: 15_000, modelCalls: 6 })
  expect(second.context.allowance.remaining()).toEqual({ tokens: 15_000 - 15, modelCalls: 6 })
  expect([first.ended(), second.ended()].map(events => events.map(({ failure }) => failure?.code ?? null))).toEqual([
    [OperationErrorCode.Cancelled],
    [null],
  ])
})

test.each<[string, unknown, object | null]>([
  ["nothing", undefined, null],
  ["input only", { prompt_tokens: 5 }, null],
  ["a total that does not add up", { ...USAGE, total_tokens: 99 }, null],
  ["more cached than input", { ...USAGE, prompt_cache_hit_tokens: 11 }, null],
  ["fractions", { ...USAGE, prompt_tokens: 1.5 }, null],
  ["no breakdown", USAGE, CHARGED],
  ["no total", { ...USAGE, total_tokens: undefined }, CHARGED],
  ["zero cached tokens", { ...USAGE, prompt_cache_hit_tokens: 0 }, { ...CHARGED, cachedInputTokens: 0 }],
  [
    "a full breakdown",
    { ...USAGE, prompt_tokens_details: { cached_tokens: 4 }, completion_tokens_details: { reasoning_tokens: 3 } },
    { ...CHARGED, cachedInputTokens: 4, reasoningTokens: 3 },
  ],
])("usage with %s", (_, raw, expected) => {
  expect(normalizeUsage(raw)).toEqual(expected as any)
})

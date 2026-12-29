import { describe, expect, spyOn, test } from "bun:test"
import { ActorKind, OperationError, OperationErrorCode } from "@beliefloop/contracts"
import { CallSlots } from "../../../src/infrastructure/models/calls"
import { createRemoteEmbedding } from "../../../src/infrastructure/models/embedding"
import { PROVIDERS } from "../../../src/infrastructure/models/providers"
import type { RemoteEmbeddingPart } from "../../../src/infrastructure/models/providers/provider"
import { OPEN_GATE } from "../../../src/shared/paid-calls"
import { accepted, either, execution, fakeVendor, models, OUTSIDE_RUN, request, SECRET, slow, status } from "./support"

const vendor = fakeVendor()
const { embedding, generation } = models(vendor.url)
const gateway = generation(ActorKind.Investigator)
const vectors = (data: object[], more: object = {}) => () => Response.json({ data, ...more })
const pair = [{ embedding: [3, 4], index: 0 }, { embedding: [0, 2], index: 1 }]

describe("remote embedding (against a simulated vendor)", () => {
  test("returns normalized vectors in order and records the call without them", async () => {
    const { context, started, ended } = execution()
    vendor.reply(vectors(pair, { model: "embed-1", usage: { prompt_tokens: 7, total_tokens: 7 } }))
    const usage = { inputTokens: 7, cachedInputTokens: null, outputTokens: 0, reasoningTokens: null, totalTokens: 7 }
    const result = await embedding.embed(["a", "b"], context)
    expect(result).toEqual({ vectors: [[0.6, 0.8], [0, 1]], usage })
    expect(embedding.space).toEqual({
      backend: expect.stringMatching(/^acme@[0-9a-f]{12}$/),
      model: "embed-1",
      modelRevision: null,
      dimensions: 2,
      pooling: "not reported",
      normalized: true,
      preprocessing: "none",
    })
    expect(started()[0]).toMatchObject({ operation: "model.embed", input: { texts: ["a", "b"] } })
    expect(started()[0].input).toEqual({ texts: ["a", "b"] })
    expect(started()[0].model).toEqual({ model: "acme/embed-1", profile: "embedding", attempt: 1, purpose: null })
    expect(ended()[0]).toMatchObject({ output: { count: 2, dimensions: 2 }, failure: null, model: { model: "acme/embed-1", usage } })
    expect(context.allowance.remaining()).toEqual({ tokens: 15_000 - 7, modelCalls: 6 })
  })

  test("works outside a run and reports missing usage as unknown", async () => {
    vendor.reply(vectors([{ embedding: [1, 0] }]))
    expect(await embedding.embed(["a"], OUTSIDE_RUN)).toEqual({ vectors: [[1, 0]], usage: null })
  })

  test.each<[string, object[], object]>([
    ["too few vectors", [pair[0]!], {}],
    ["the wrong size", [{ embedding: [1] }, { embedding: [1, 0] }], {}],
    ["too large values", [{ embedding: [1.7e308, 1.7e308] }, { embedding: [1, 0] }], {}],
    ["no direction", [{ embedding: [0, 0] }, { embedding: [1, 0] }], {}],
    ["a null", [{ embedding: [null, 1] }, { embedding: [1, 0] }], {}],
    ["another order", [pair[1]!, pair[0]!], {}],
    ["another order and an unreadable model name", [pair[1]!, pair[0]!], { model: 7 }],
    ["positions in another form", [{ ...pair[1]!, index: "1" }, { ...pair[0]!, index: "0" }], {}],
  ])("rejects vectors with %s, and keeps the reported usage", async (_, data, more) => {
    const { context, ended } = execution()
    vendor.reply(vectors(data, { usage: { prompt_tokens: 7, total_tokens: 7 }, ...more }))
    await expect(embedding.embed(["a", "b"], context)).rejects.toMatchObject({ code: OperationErrorCode.MalformedOutput })
    expect(ended()).toEqual([expect.objectContaining({ model: expect.objectContaining({ usage: expect.objectContaining({ totalTokens: 7 }) }) })])
  })

  test("stops a running request when the caller does", async () => {
    const reason = new OperationError(OperationErrorCode.Cancelled, "Stopped")
    const controller = new AbortController()
    setTimeout(() => controller.abort(reason), 30)
    vendor.reply(slow(1_000, vectors([pair[0]!])))
    const startedAt = performance.now()
    await expect(embedding.embed(["a"], { outsideRun: true, signal: controller.signal })).rejects.toBe(reason)
    expect(performance.now() - startedAt).toBeLessThan(500)
  })

  test.each([
    ["never answers", () => new Promise<Response>(() => {})],
    ["never ends its answer", () => new Response(new ReadableStream({ start: stream => stream.enqueue('{"data":[') }), { headers: { "content-type": "application/json" } })],
  ])("gives up on a provider that %s, once, and leaves its slot to others", async (_, reply) => {
    const slots = new CallSlots(1)
    const profile = { name: "embedding", adapter: "openai-compatible", provider: "acme", model: "embed-1", dimensions: 2, baseUrl: vendor.url, keyEnv: null, maxRequestBytes: 1_000 }
    const part = PROVIDERS.get("openai-compatible")!.embedding as RemoteEmbeddingPart
    const impatient = createRemoteEmbedding(profile, part, async () => ({ apiKey: null, priceOf: () => null }), slots, OPEN_GATE, 50)
    const before = vendor.received.length
    vendor.reply(reply)
    await expect(impatient.embed(["a"], OUTSIDE_RUN)).rejects.toMatchObject({ code: OperationErrorCode.Timeout })
    expect(vendor.received.length).toBe(before + 1)
    vendor.reply(vectors([pair[0]!]))
    expect((await impatient.embed(["a"], OUTSIDE_RUN)).vectors).toHaveLength(1)
  })

  test("retries a transient failure, and hides what a vendor error contains", async () => {
    const { context, trace, ended } = execution()
    vendor.reply(status(503), status(401, { error: { message: `Bearer ${SECRET}` } }, { "x-key": SECRET }))
    const error = await embedding.embed(["a"], context).catch((failure: unknown) => failure)
    expect(error).toMatchObject({ code: OperationErrorCode.Misconfigured, profile: { profile: "embedding", provider: "acme", model: "embed-1" } })
    expect(ended()).toHaveLength(2)
    expect(Bun.inspect(error) + JSON.stringify(trace.events)).not.toContain(SECRET)
  })

  test("sends nothing for no texts or too much text", async () => {
    const before = vendor.received.length
    expect(await embedding.embed([], OUTSIDE_RUN)).toEqual({ vectors: [], usage: null })
    // Also if only the last call would be too large, so nobody pays for the others.
    for (const texts of [["a".repeat(300_000)], [...new Array<string>(32).fill("a"), "a".repeat(300_000)]]) {
      await expect(embedding.embed(texts, OUTSIDE_RUN)).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
    }
    expect(vendor.received).toHaveLength(before)
  })
})

describe("more texts than one call takes", () => {
  const texts = Array.from({ length: 40 }, (_, index) => `text ${index}`)
  // Each vector says which text it belongs to.
  const answer = (usage?: object) => async (received: Request) => {
    const { input } = (await received.json()) as { input: string[] }
    return Response.json({ data: input.map((text, index) => ({ index, embedding: [1, Number(text.split(" ")[1])] })), usage })
  }

  test("go in several, which each count and stay in order", async () => {
    const { context, started } = execution()
    const before = vendor.received.length
    vendor.reply(answer({ prompt_tokens: 32, total_tokens: 32 }), answer({ prompt_tokens: 8, total_tokens: 8 }))
    const { vectors, usage } = await embedding.embed(texts, context)
    expect(vendor.received.slice(before).map(({ body }) => body.input.length)).toEqual([32, 8])
    expect(vectors.map(([one, other]) => Math.round(other! / one!))).toEqual(texts.map((_, index) => index))
    expect(usage).toEqual({ inputTokens: 40, cachedInputTokens: null, outputTokens: 0, reasoningTokens: null, totalTokens: 40 })
    expect(started()).toHaveLength(2)
    expect(context.allowance.remaining()).toEqual({ tokens: 15_000 - 40, modelCalls: 5 })
  })

  test("have an unknown usage as soon as one call does not say it", async () => {
    vendor.reply(answer({ prompt_tokens: 32, total_tokens: 32 }), answer())
    expect((await embedding.embed(texts, OUTSIDE_RUN)).usage).toBeNull()
  })
})

test("another address is another space, because nobody knows whether the same model answers there", () => {
  const other = models("https://other.example.com/v1").embedding
  expect(other.space).toEqual({ ...embedding.space, backend: expect.any(String) })
  expect(other.space.backend).not.toBe(embedding.space.backend)
  expect(JSON.stringify(other.space)).not.toContain("example.com")
  // Another spelling of one address is none.
  expect(models("https://Other.example.com:443/v1/").embedding.space).toEqual(other.space)
})

describe("the model name that the vendor reports", () => {
  const usage = { prompt_tokens: 7, total_tokens: 7 }
  const named = (more: object) => vectors(pair, { usage, ...more })

  test.each([["the configured name", { model: "embed-1" }], ["no name", {}]])("%s is accepted", async (_, more) => {
    const { context, ended } = execution()
    vendor.reply(named(more))
    expect((await embedding.embed(["a", "b"], context)).vectors).toHaveLength(2)
    expect(ended()[0]).toMatchObject({ failure: null, model: { model: "acme/embed-1", usage: { totalTokens: 7 } } })
  })

  const { Misconfigured, MalformedOutput } = OperationErrorCode
  test.each<[string, unknown, OperationErrorCode, string]>([
    ["another model", "embed-2", Misconfigured, "acme/embed-2"],
    ["an alias", "embed-1-large", Misconfigured, "acme/embed-1-large"],
    ["another case", "Embed-1", Misconfigured, "acme/Embed-1"],
    ["null", null, MalformedOutput, "acme/embed-1"],
    ["a number", 1, MalformedOutput, "acme/embed-1"],
    ["an empty name", "", MalformedOutput, "acme/embed-1"],
    ["a blank name", "  ", MalformedOutput, "acme/embed-1"],
    ["a padded name", " embed-1 ", MalformedOutput, "acme/embed-1"],
    ["NUL", "embed-1\u0000", MalformedOutput, "acme/embed-1"],
    ["an unpaired surrogate", "embed-1\ud800", MalformedOutput, "acme/embed-1"],
  ])("%s rejects valid vectors at once, and keeps the attempt with its usage", async (_, model, code, charged) => {
    const { context, started, ended } = execution()
    const before = vendor.received.length
    vendor.reply(named({ model }), named({}))
    await expect(embedding.embed(["a", "b"], context)).rejects.toMatchObject({ code })
    expect(vendor.received).toHaveLength(before + 1)
    expect(started()).toHaveLength(1)
    expect(ended()).toEqual([
      expect.objectContaining({
        output: { count: 2, dimensions: 2 },
        failure: expect.objectContaining({ code }),
        model: { model: charged, usage: expect.objectContaining({ inputTokens: 7, totalTokens: 7 }) },
      }),
    ])
    expect(context.allowance.remaining()).toEqual({ tokens: 15_000 - 7, modelCalls: 6 })
  })
})

// Each test counts the requests that reached the vendor, not only what the allowance says.
describe("the budget of a run", () => {
  const embedded = { data: [pair[0]!], usage: { prompt_tokens: 7, total_tokens: 7 } }
  const exhausted = { code: OperationErrorCode.BudgetExhausted }
  const requestsSince = (before: number) => vendor.received.length - before

  test.each(["generation first", "embedding first"])("a generation and an embedding race for the last call: %s", async order => {
    const { context, started } = execution({ budget: { maxModelCalls: 1 } })
    const before = vendor.received.length
    vendor.reply(slow(20, either(embedded)), either(embedded))
    const calls = [() => gateway.generate(request, context), () => embedding.embed(["a"], context)]
    if (order === "embedding first") calls.reverse()
    const results = await Promise.allSettled(calls.map(call => call() as Promise<unknown>))
    expect(results.map(result => result.status).sort()).toEqual(["fulfilled", "rejected"])
    expect(results.find(result => result.status === "rejected")!.reason).toMatchObject(exhausted)
    expect(requestsSince(before)).toBe(1)
    expect(started()).toHaveLength(1)
    expect(context.allowance.remaining().modelCalls).toBe(0)
  })

  test("every retry takes a call, and none is left over for another request", async () => {
    const { context, started, ended } = execution({ budget: { maxModelCalls: 2 } })
    const before = vendor.received.length
    vendor.reply(status(503), status(503), vectors([pair[0]!]))
    await expect(embedding.embed(["a"], context)).rejects.toMatchObject(exhausted)
    expect(requestsSince(before)).toBe(2)
    expect(started().map(({ model }) => model.attempt)).toEqual([1, 2])
    expect(new Set(started().map(({ callId }) => callId)).size).toBe(2)
    expect(ended().map(({ failure }) => failure.code)).toEqual(["unavailable", "unavailable"])
  })

  test("a retry that succeeds takes two calls and charges its tokens once", async () => {
    const { context } = execution()
    const before = vendor.received.length
    vendor.reply(status(503), either(embedded))
    await embedding.embed(["a"], context)
    expect(requestsSince(before)).toBe(2)
    expect(context.allowance.remaining()).toEqual({ tokens: 15_000 - 7, modelCalls: 5 })
  })

  test.each([["call", { maxModelCalls: 0 }], ["token", { maxTokens: 0 }]])("without a %s left nothing is sent", async (_, budget) => {
    const { context, trace } = execution({ budget })
    const before = vendor.received.length
    await expect(embedding.embed(["a"], context)).rejects.toMatchObject(exhausted)
    expect(requestsSince(before)).toBe(0)
    expect(trace.events).toEqual([])
  })

  test("an embedding may pass the token limit, and then no generation starts", async () => {
    const { context } = execution({ budget: { maxTokens: 5 } })
    const before = vendor.received.length
    vendor.reply(either(embedded), accepted())
    expect((await embedding.embed(["a"], context)).usage).toMatchObject({ totalTokens: 7 })
    expect(context.allowance.remaining().tokens).toBe(0)
    await expect(gateway.generate(request, context)).rejects.toMatchObject(exhausted)
    expect(requestsSince(before)).toBe(1)
  })

  test("a stopped run stops its embedding", async () => {
    const reason = new OperationError(OperationErrorCode.Timeout, "Stopped")
    const controller = new AbortController()
    setTimeout(() => controller.abort(reason), 30)
    const { context, ended } = execution({ signal: controller.signal })
    vendor.reply(slow(1_000, either(embedded)))
    await expect(embedding.embed(["a"], context)).rejects.toBe(reason)
    expect(ended()).toEqual([expect.objectContaining({ failure: reason.toFailure() })])
    expect(context.allowance.remaining().modelCalls).toBe(6)
  })

  test("work outside a run goes on while a run has nothing left, and leaves no event in it", async () => {
    const { context, trace } = execution({ budget: { maxModelCalls: 0, maxTokens: 0 } })
    const before = vendor.received.length
    vendor.reply(either(embedded))
    expect((await embedding.embed(["a"], { ...context, outsideRun: true })).vectors).toHaveLength(1)
    expect(requestsSince(before)).toBe(1)
    expect(trace.events).toEqual([])
  })
})

// The limit of Bun is several minutes long, so this shows what the request asks for and not that it lasts.
test("only within a run, which has a deadline of its own, is the limit of Bun for a request without an answer off", async () => {
  const sent = spyOn(globalThis, "fetch")
  try {
    vendor.reply(accepted(), vectors([{ embedding: [1, 0] }]))
    await gateway.generate(request, execution().context)
    await embedding.embed(["a"], OUTSIDE_RUN)
    expect(sent.mock.calls.map(([, init]) => (init as { timeout?: boolean }).timeout)).toEqual([false, undefined])
  } finally {
    sent.mockRestore()
  }
})

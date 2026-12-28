import { describe, expect, test } from "bun:test"
import { ActorKind, OperationError, OperationErrorCode, RunKind, type TextRequest } from "@beliefloop/contracts"
import { paidCallsPaused } from "../../../src/shared/paid-calls"
import { createModels, parseModelConfig } from "../../../src/infrastructure/models"
import { CHARGED, ENVIRONMENT, execution, fakeVendor, models, SECRET, status, USAGE } from "./support"
import { streamed } from "../../streaming-vendor"

const vendor = fakeVendor()
const { generation } = models(vendor.url, { roles: "{ investigator: expert }" })
const ADAPTERS = [
  ["deepseek", generation(RunKind.Assistant)],
  ["openai-compatible", generation(ActorKind.Investigator)],
] as const
const question: TextRequest = { instructions: "Answer in short", messages: [{ role: "user", content: "Is it public?" }], maxOutputTokens: 100 }
const failureOf = (work: Promise<unknown>) => work.then(() => null, (error: unknown) => error as OperationError)

describe.each(ADAPTERS)("%s", (_, model) => {
  test("hands each piece on while the answer is still written, and records one call with its usage", async () => {
    const { context, started, ended } = execution()
    const { promise: heard, resolve: hear } = Promise.withResolvers<void>()
    // The rest only comes once the first piece was read, so an answer that is collected first would never end.
    vendor.reply(streamed(["Yes", () => heard, ", it is", "."], { usage: USAGE }))
    const pieces: string[] = []
    const result = await model.stream(question, context, piece => {
      pieces.push(piece)
      hear()
    })
    expect(pieces).toEqual(["Yes", ", it is", "."])
    expect(result).toEqual({ text: "Yes, it is.", usage: CHARGED, trace: { runId: context.runId, sequence: 1 } })
    expect(started()).toMatchObject([{ operation: "model.stream", model: { attempt: 1, purpose: null } }])
    expect(ended()).toEqual([{ callId: started()[0].callId, output: { finishReason: "stop", content: "Yes, it is." }, failure: null, model: { model: expect.stringContaining("/served"), usage: CHARGED } }])
    expect(context.allowance.remaining()).toEqual({ tokens: 15_000 - 15, modelCalls: 6 })
    const { body, headers } = vendor.received.at(-1)!
    expect(body).toMatchObject({ stream: true, stream_options: { include_usage: true }, max_tokens: 100 })
    for (const absent of ["tools", "response_format"]) expect(body[absent]).toBeUndefined()
    expect(headers.get("authorization")).toBe(`Bearer ${SECRET}`)
  })

  test("a failure before the first word is retried, and each attempt is a call of the run", async () => {
    const { context, started, ended } = execution()
    vendor.reply(status(503), streamed(["Yes"], { usage: USAGE }))
    expect(await model.stream(question, context, () => {})).toMatchObject({ text: "Yes" })
    expect(started().map(({ model }) => model.attempt)).toEqual([1, 2])
    expect(ended()[0]).toMatchObject({ failure: { code: OperationErrorCode.Unavailable }, model: { usage: null } })
    expect(context.allowance.remaining().modelCalls).toBe(5)
  })

  test.each([
    ["a lost connection", streamed(["Yes"], { end: "cut" }), OperationErrorCode.Unavailable],
    ["an end without a reason", streamed(["Yes"], { end: "silent" }), OperationErrorCode.Unavailable],
    ["an error of the provider", streamed(["Yes", { error: { message: `late ${SECRET}`, type: "server_error" } }], {}), OperationErrorCode.Unavailable],
    ["something that is not JSON", streamed(["Yes", { raw: `{"late ${SECRET}` }], {}), OperationErrorCode.MalformedOutput],
    ["another form than agreed", streamed(["Yes", { choices: `late ${SECRET}` }], {}), OperationErrorCode.MalformedOutput],
    ["truncation", streamed(["Yes"], { reason: "length", usage: USAGE }), OperationErrorCode.TruncatedOutput],
    ["a filter", streamed(["Yes"], { reason: "content_filter", usage: USAGE }), OperationErrorCode.Refused],
  ])("%s after the first word ends the answer, and nothing is asked again", async (_, reply, code) => {
    const { context, trace, ended } = execution()
    const before = vendor.received.length
    vendor.reply(reply, streamed(["Another answer"], {}))
    const pieces: string[] = []
    const error = await failureOf(model.stream(question, context, piece => void pieces.push(piece)))
    expect(error).toMatchObject({ code })
    expect(pieces).toEqual(["Yes"])
    expect(vendor.received).toHaveLength(before + 1)
    expect(ended()).toMatchObject([{ failure: { code }, model: { usage: [OperationErrorCode.TruncatedOutput, OperationErrorCode.Refused].includes(code as never) ? CHARGED : null } }])
    expect(Bun.inspect(error) + JSON.stringify(trace.events)).not.toContain(SECRET)
  })

  test("nothing at all is no answer, and neither is a call of a tool that nobody offered", async () => {
    const call = { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "resolve_ticket", arguments: "{}" } }] } }] }
    for (const reply of [streamed([], { usage: USAGE }), streamed([" \n"], { usage: USAGE }), streamed([call], { reason: "tool_calls", usage: USAGE })]) {
      vendor.reply(reply)
      expect(await failureOf(model.stream(question, execution().context, () => {}))).toMatchObject({ code: OperationErrorCode.MalformedOutput })
    }
  })

  test("a stop reaches the request of the provider, and its end is recorded", async () => {
    const stop = new AbortController()
    const { context, ended } = execution({ signal: stop.signal })
    const { promise: left, resolve: leave } = Promise.withResolvers<void>()
    vendor.reply(streamed(["Yes", () => new Promise(() => {})], { onLeave: leave }))
    const pieces: string[] = []
    const error = await failureOf(
      model.stream(question, context, piece => {
        pieces.push(piece)
        stop.abort(new OperationError(OperationErrorCode.Cancelled, "Somebody stopped it"))
      }),
    )
    expect(error).toMatchObject({ code: OperationErrorCode.Cancelled, message: "Somebody stopped it" })
    expect(pieces).toEqual(["Yes"])
    await left
    expect(ended()).toMatchObject([{ failure: { code: OperationErrorCode.Cancelled }, model: { usage: null } }])
  })
})

test("a pause and a spent budget refuse it before anything is sent", async () => {
  const before = vendor.received.length
  const config = parseModelConfig(`
profiles:
  standard: { adapter: deepseek, model: deepseek-flash, baseUrl: "${vendor.url}", keyEnv: STANDARD_KEY }
  local: { adapter: transformers, model: Xenova/multilingual-e5-small }
generation: standard
embedding: local
`)
  const paused = createModels(config, ENVIRONMENT, { check: async () => {}, issue: async () => Promise.reject(paidCallsPaused()) }).generation(RunKind.Assistant)
  const { context, ended } = execution()
  expect(await failureOf(paused.stream(question, context, () => {}))).toMatchObject({ code: OperationErrorCode.Paused })
  expect(ended()).toMatchObject([{ failure: { code: OperationErrorCode.Paused } }])

  const spent = execution({ budget: { maxTokens: 15_000, maxModelCalls: 0, timeoutMs: 60_000 } }).context
  expect(await failureOf(ADAPTERS[0][1].stream(question, spent, () => {}))).toMatchObject({ code: OperationErrorCode.BudgetExhausted })
  expect(vendor.received).toHaveLength(before)
})

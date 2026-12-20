import { describe, expect, test } from "bun:test"
import { OperationError, OperationErrorCode } from "../../../contracts"
import { execution, fakeVendor, models, SECRET, slow, status } from "./support"

const vendor = fakeVendor()
const { embedding } = models(vendor.url)
const vectors = (data: object[], more: object = {}) => () => Response.json({ data, ...more })
const pair = [{ embedding: [3, 4], index: 0 }, { embedding: [0, 2], index: 1 }]

describe("remote embedding (against a simulated vendor)", () => {
  test("returns normalized vectors in order and records the call without them", async () => {
    const { context, started, ended } = execution()
    vendor.reply(vectors(pair, { model: "embed-1-large", usage: { prompt_tokens: 7, total_tokens: 7 } }))
    const usage = { inputTokens: 7, cachedInputTokens: null, outputTokens: 0, reasoningTokens: null, totalTokens: 7 }
    const result = await embedding.embed(["a", "b"], context)
    expect(result).toEqual({ vectors: [[0.6, 0.8], [0, 1]], usage })
    expect(embedding.space).toEqual({
      backend: "acme",
      model: "embed-1",
      modelRevision: null,
      dimensions: 2,
      pooling: "not reported",
      normalized: true,
      preprocessing: "none",
    })
    expect(started()[0]).toMatchObject({ operation: "model.embed", input: { profile: "remote", texts: ["a", "b"], attempt: 1 } })
    expect(ended()[0]).toMatchObject({ output: { count: 2, dimensions: 2 }, failure: null, model: { model: "acme/embed-1-large", usage } })
    // The port receives no allowance, so an embedding does not use up the run's calls.
    expect(context.allowance.remaining().modelCalls).toBe(7)
  })

  test("works without a recorder and reports missing usage as unknown", async () => {
    vendor.reply(vectors([{ embedding: [1, 0] }]))
    expect(await embedding.embed(["a"])).toEqual({ vectors: [[1, 0]], usage: null })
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
    await expect(embedding.embed(["a"], { signal: controller.signal })).rejects.toBe(reason)
    expect(performance.now() - startedAt).toBeLessThan(500)
  })

  test("retries a transient failure, and hides what a vendor error contains", async () => {
    const { context, trace, ended } = execution()
    vendor.reply(status(503), status(401, { error: { message: `Bearer ${SECRET}` } }, { "x-key": SECRET }))
    const error = await embedding.embed(["a"], context).catch((failure: unknown) => failure)
    expect(error).toMatchObject({ code: OperationErrorCode.Misconfigured })
    expect(ended()).toHaveLength(2)
    expect(Bun.inspect(error) + JSON.stringify(trace.events)).not.toContain(SECRET)
  })

  test("sends nothing for no texts, too many texts or too much text", async () => {
    const before = vendor.received.length
    expect(await embedding.embed([])).toEqual({ vectors: [], usage: null })
    for (const texts of [new Array<string>(2049).fill("a"), ["a".repeat(300_000)]]) {
      await expect(embedding.embed(texts)).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
    }
    expect(vendor.received).toHaveLength(before)
  })
})

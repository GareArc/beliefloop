import { describe, expect, test } from "bun:test"
import { OperationError, OperationErrorCode } from "../../../contracts"
import { createLocalEmbedding } from "../../../src/infrastructure/models/embedding"
import { execution, fakeVendor, models, SECRET, status } from "./support"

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

  test.each([
    ["too few vectors", [pair[0]!]],
    ["the wrong size", [{ embedding: [1] }, { embedding: [1, 0] }]],
    ["no direction", [{ embedding: [0, 0] }, { embedding: [1, 0] }]],
    ["a null", [{ embedding: [null, 1] }, { embedding: [1, 0] }]],
    ["another order", [pair[1]!, pair[0]!]],
  ])("rejects vectors with %s", async (_, data) => {
    const { context, ended } = execution()
    vendor.reply(vectors(data))
    await expect(embedding.embed(["a", "b"], context)).rejects.toMatchObject({ code: OperationErrorCode.MalformedOutput })
    expect(ended()).toHaveLength(1)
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

// `bun run smoke:embedding` runs the real weights. These cases load nothing.
describe("local embedding", () => {
  const profile = { name: "local", adapter: "transformers", model: "Xenova/multilingual-e5-small", maxRequestBytes: 100 } as const
  const local = createLocalEmbedding(profile)

  test("declares the space its vectors live in", () => {
    expect(local.space).toEqual({
      backend: "transformers.js/q8",
      model: "Xenova/multilingual-e5-small",
      modelRevision: "761b726dd34fb83930e26aab4e9ac3899aa1fa78",
      dimensions: 384,
      pooling: "mean",
      normalized: true,
      preprocessing: 'prefix "query: ", cut at 512 tokens',
    })
  })

  test("stops before loading the model", async () => {
    await expect(local.embed(["a".repeat(100)])).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
    const reason = new OperationError(OperationErrorCode.Cancelled, "Stopped")
    await expect(local.embed(["a"], { signal: AbortSignal.abort(reason) })).rejects.toBe(reason)
    await local.close()
  })
})

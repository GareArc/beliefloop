import { beforeEach, expect, mock, test } from "bun:test"
import { OperationError, OperationErrorCode } from "@beliefloop/contracts"
import { createLocalEmbedding } from "../../../src/infrastructure/models/local-embedding"
import { execution, OUTSIDE_RUN } from "./support"

// SIMULATED pipeline. `bun run smoke:embedding` runs the real weights.
const DIMENSIONS = 384
const LogLevel = { WARNING: 30, NONE: 50 }
const env = { logLevel: LogLevel.WARNING }
const unit = Array.from({ length: DIMENSIONS }, (_, index) => (index === 0 ? 1 : 0))
let log: string[] = []
let loading: () => Promise<void>
let running: () => Promise<void>
const pipeline = mock(async (..._: unknown[]) => {
  log.push(`load at level ${env.logLevel}`)
  await loading()
  const extract = async (text: string) => {
    log.push(text)
    await running()
    return { tolist: () => [unit] }
  }
  return Object.assign(extract, { dispose: async () => void log.push("dispose") })
})
mock.module("@huggingface/transformers", () => ({ env, LogLevel, pipeline }))

beforeEach(() => {
  log = []
  loading = running = async () => {}
  pipeline.mockClear()
})

const create = (maxRequestBytes = 1_000) =>
  createLocalEmbedding({ name: "embedding", adapter: "transformers", provider: "transformers.js", baseUrl: null, keyEnv: null, dimensions: DIMENSIONS, model: "Xenova/multilingual-e5-small", maxRequestBytes })

test("declares the space its vectors live in", () => {
  expect(create().space).toEqual({
    backend: "transformers.js/q8",
    model: "Xenova/multilingual-e5-small",
    modelRevision: "761b726dd34fb83930e26aab4e9ac3899aa1fa78",
    dimensions: DIMENSIONS,
    pooling: "mean",
    normalized: true,
    preprocessing: 'prefix "query: ", cut at 512 tokens',
  })
})

test("loads the pinned model once, with its console output off, and embeds one prefixed text at a time", async () => {
  const local = create()
  const { context, started, ended } = execution({ budget: { maxModelCalls: 0, maxTokens: 0 } })
  const [first] = await Promise.all([local.embed(["a", "b"], context), local.embed(["c"], OUTSIDE_RUN)])
  expect(first).toEqual({ vectors: [unit, unit], usage: null })
  expect(pipeline).toHaveBeenCalledTimes(1)
  expect(pipeline.mock.calls[0]).toEqual([
    "feature-extraction",
    local.space.model,
    { dtype: "q8", device: "cpu", revision: local.space.modelRevision },
  ])
  expect(log[0]).toBe(`load at level ${LogLevel.NONE}`)
  expect(log.slice(1).sort()).toEqual(["query: a", "query: b", "query: c"])
  // A local model is recorded, and works for a run that has no call and no token left.
  expect(started()).toEqual([
    {
      callId: ended()[0].callId,
      operation: "model.embed",
      input: { texts: ["a", "b"] },
      model: { model: "transformers.js/Xenova/multilingual-e5-small", profile: "embedding", attempt: 1, purpose: null },
    },
  ])
  expect(ended()).toEqual([
    expect.objectContaining({ output: { count: 2, dimensions: DIMENSIONS }, model: { model: "transformers.js/Xenova/multilingual-e5-small", usage: null } }),
  ])
})

test("a failed load is recorded and can be tried again", async () => {
  const local = create()
  const { context, ended } = execution()
  loading = async () => {
    throw new Error("https://weights.test/private")
  }
  await expect(local.embed(["a"], context)).rejects.toMatchObject({ code: OperationErrorCode.Unavailable })
  expect(JSON.stringify(ended())).not.toContain("weights.test")
  loading = async () => {}
  expect((await local.embed(["a"], context)).vectors).toEqual([unit])
})

test("rejects too much text, and a stopped call, before loading the model", async () => {
  const reason = new OperationError(OperationErrorCode.Cancelled, "Stopped")
  await expect(create(10).embed(["a".repeat(100)], OUTSIDE_RUN)).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
  await expect(create().embed(["a"], { outsideRun: true, signal: AbortSignal.abort(reason) })).rejects.toBe(reason)
  expect(pipeline).not.toHaveBeenCalled()
})

test("a caller can stop waiting while the model loads", async () => {
  loading = () => Bun.sleep(100)
  const call = create().embed(["a"], { outsideRun: true, signal: AbortSignal.timeout(10) })
  await expect(call).rejects.toMatchObject({ code: OperationErrorCode.Timeout })
  expect(log).toHaveLength(1)
})

test.each([1, 2])("cancelling during the last of %i extractions returns no vectors and is recorded", async count => {
  const reason = new OperationError(OperationErrorCode.Cancelled, "Stopped")
  const controller = new AbortController()
  const { context, ended } = execution({ signal: controller.signal })
  const local = create()
  let extraction = 0
  running = async () => {
    extraction += 1
    if (extraction < count) return
    await Bun.sleep(5)
    controller.abort(reason)
    await Bun.sleep(20)
    log.push("extracted")
  }
  const call = local.embed(["a", "b"].slice(0, count), context)
  const failed = expect(call).rejects.toBe(reason)
  await Bun.sleep(10)
  await Promise.all([failed, local.close(), local.close()])
  expect(ended()).toEqual([expect.objectContaining({ output: null, failure: reason.toFailure(), model: expect.objectContaining({ usage: null }) })])
  expect(log.slice(-2)).toEqual(["extracted", "dispose"])
})

test.each(["loading", "running"])("close while %s waits for the call, then rejects new ones and can be repeated", async phase => {
  if (phase === "loading") loading = () => Bun.sleep(30)
  else running = () => Bun.sleep(30)
  const local = create()
  const call = local.embed(["a", "b"], OUTSIDE_RUN)
  await Bun.sleep(5)
  const closing = local.close()
  const { context, trace } = execution()
  await expect(local.embed(["c"], context)).rejects.toMatchObject({ code: OperationErrorCode.Cancelled })
  expect(trace.events).toEqual([])
  await Promise.all([closing, local.close()])
  expect((await call).vectors).toEqual([unit, unit])
  expect(log.slice(1)).toEqual(["query: a", "query: b", "dispose"])
  await local.close()
  expect(log.filter(entry => entry === "dispose")).toHaveLength(1)
  await expect(local.embed(["c"], OUTSIDE_RUN)).rejects.toMatchObject({ code: OperationErrorCode.Cancelled })
})

test("close disposes a model whose caller stopped waiting, and loads nothing by itself", async () => {
  loading = () => Bun.sleep(30)
  const local = create()
  await local.embed(["a"], { outsideRun: true, signal: AbortSignal.timeout(5) }).catch(() => {})
  await local.close()
  expect(log.at(-1)).toBe("dispose")

  pipeline.mockClear()
  await create().close()
  expect(pipeline).not.toHaveBeenCalled()
})

test("close is safe after a failed load", async () => {
  loading = async () => {
    throw new Error("offline")
  }
  const local = create()
  await local.embed(["a"], OUTSIDE_RUN).catch(() => {})
  await local.close()
})

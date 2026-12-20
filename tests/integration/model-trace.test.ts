import { afterAll, beforeAll, expect, test } from "bun:test"
import { ActorKind, type CognitiveRead, type ExecutionContext, ModelPurpose, OperationErrorCode, type RunBudget, TraceEventName } from "../../contracts"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { breakDownUsage, createTraceReader, findUnfinishedCalls, traceReads } from "../../src/modules/trace"
import { as } from "../contract/examples"
import { simulatedFacts } from "../doubles/canonical-facts"
import { SimulatedCore } from "../doubles/cognitive-core"
import { simulatedExecution } from "../doubles/execution"
import { RecordingReviewDesk } from "../doubles/interaction"
import { traceHarness } from "../trace-harness"
import { accepted, either, fakeVendor, models, request, SECRET, slow, status } from "../unit/models/support"
import { createMigratedDatabase } from "./support"

// The gateway, the recorder and PostgreSQL are real. The model vendor is SIMULATED by a local HTTP server.
const vendor = fakeVendor()
const { embedding, generation } = models(vendor.url)
const gateway = generation(ActorKind.Investigator)
const EMBEDDED = { data: [{ embedding: [3, 4] }], usage: { prompt_tokens: 7, total_tokens: 7 } }

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
beforeAll(async () => {
  migrated = await createMigratedDatabase()
})
afterAll(() => migrated.drop())

async function startRun(taskId: string, budget: Partial<RunBudget> = {}) {
  const store = createPostgresTraceStore(migrated.database)
  const { recorder, eventsOf } = traceHarness(store, async () => {})
  const context = simulatedExecution({ taskId, ...as(ActorKind.Investigator), trace: { recorder }, budget })
  const { causes, actor } = context
  await context.trace.record({
    name: TraceEventName.RunStarted,
    data: { invocation: { taskId, causes, actor, budget: context.budget } },
  })
  const reader = createTraceReader({ store, facts: simulatedFacts(new SimulatedCore()), reviews: new RecordingReviewDesk() })
  return { context, events: () => eventsOf(context.runId), usage: () => reader.usage(context.runId) }
}

const counter = (known: number, unknownCalls = 0) => ({ known, unknownCalls })
const ask = (context: ExecutionContext, purpose?: ModelPurpose) => gateway.generate({ ...request, purpose }, context)

test("real gateway events give usage by model, operation and purpose, and a replay calls no model", async () => {
  const { context, events, usage } = await startRun("usage", { maxModelCalls: 10 })
  const before = vendor.received.length
  vendor.reply(status(503), accepted(), accepted({}), status(401), accepted(), status(503), either(EMBEDDED), accepted())
  await ask(context, ModelPurpose.Planning)
  await ask(context, ModelPurpose.Judgment)
  await expect(ask(context, ModelPurpose.Judgment)).rejects.toMatchObject({ code: OperationErrorCode.Misconfigured })
  await ask(context)
  await embedding.embed(["a"], context)
  // The process stops after the vendor was asked, so the end of this call is never recorded.
  const record: ExecutionContext["trace"]["record"] = event =>
    event.name === TraceEventName.CallEnded ? Promise.reject(new Error("stopped")) : context.trace.record(event)
  await expect(ask({ ...context, trace: { ...context.trace, record } }, ModelPurpose.Repair)).rejects.toThrow("stopped")

  const recorded = await events()
  const lines = breakDownUsage(recorded)
  expect(lines.map(({ tokens, ...line }) => ({ ...line, total: tokens.totalTokens }))).toEqual([
    { model: "acme/embed-1", operation: "model.embed", purpose: null, calls: 2, failed: 1, unfinished: 0, retries: counter(1), total: counter(7, 1) },
    // Calls that failed or never ended did not say which model ran, so they count under the configured one.
    { model: "deepseek/deepseek-flash", operation: "model.generate", purpose: "judgment", calls: 1, failed: 1, unfinished: 0, retries: counter(0), total: counter(0, 1) },
    { model: "deepseek/deepseek-flash", operation: "model.generate", purpose: "planning", calls: 1, failed: 1, unfinished: 0, retries: counter(0), total: counter(0, 1) },
    { model: "deepseek/deepseek-flash", operation: "model.generate", purpose: "repair", calls: 1, failed: 0, unfinished: 1, retries: counter(0), total: counter(0, 1) },
    { model: "deepseek/served", operation: "model.generate", purpose: "judgment", calls: 1, failed: 0, unfinished: 0, retries: counter(0), total: counter(0, 1) },
    { model: "deepseek/served", operation: "model.generate", purpose: "planning", calls: 1, failed: 0, unfinished: 0, retries: counter(1), total: counter(15) },
    { model: "deepseek/served", operation: "model.generate", purpose: null, calls: 1, failed: 0, unfinished: 0, retries: counter(0), total: counter(15) },
  ])
  expect(findUnfinishedCalls(recorded)).toHaveLength(1)
  expect((await usage()).map(({ model, calls }) => [model, calls]).sort()).toEqual([
    ["acme/embed-1", 2],
    ["deepseek/deepseek-flash", 2],
    ["deepseek/served", 3],
  ])

  expect(breakDownUsage((await events()).toReversed())).toEqual(lines)
  expect(vendor.received).toHaveLength(before + 8)
  expect(context.allowance.remaining().modelCalls).toBe(2)
  expect(JSON.stringify(recorded)).not.toContain(SECRET)
})

test("a generation and the embedding inside a search compete for the last call of the run", async () => {
  const { context, events } = await startRun("race", { maxModelCalls: 1 })
  const before = vendor.received.length
  const search: CognitiveRead["search"] = async ({ text }, scope) => {
    await embedding.embed([text], scope)
    return { hits: [], contributions: [] }
  }
  const reads = traceReads({ search } as CognitiveRead, context)
  vendor.reply(slow(20, either(EMBEDDED)), either(EMBEDDED))
  const results = await Promise.allSettled([reads.search({ text: "a" }), ask(context)])
  const lost = results.filter(result => result.status === "rejected")
  expect(lost.map(({ reason }) => reason.code)).toEqual([OperationErrorCode.BudgetExhausted])
  expect(vendor.received).toHaveLength(before + 1)
  expect(breakDownUsage(await events()).map(({ calls }) => calls)).toEqual([1])
})

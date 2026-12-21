import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import {
  ActorKind,
  createsOf,
  type ExecutionContext,
  type Investigator,
  MutationStatus,
  OperationError,
  OperationErrorCode,
  ReadStatus,
  type Review,
  type ReviewDesk,
  TraceEventName,
} from "../../contracts"
import { DEFAULT_SETTINGS } from "../../src/composition"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { createTraceRecorder } from "../../src/modules/trace"
import { as } from "../contract/examples"
import { RecordingReviewDesk } from "../doubles/interaction"
import { admitEvidence, SIMULATED_KEY } from "../simulated-services"
import { accepted, fakeVendor, status } from "../unit/models/support"
import { arrange, type Arranged, whileTimePasses } from "./dispatch-support"

setDefaultTimeout(15_000)

const vendor = fakeVendor()
const replies = (count: number) => vendor.reply(...Array.from({ length: count }, () => accepted()))
const requests = () => vendor.received.length

let current: Arranged[] = []
const start = async (options: Partial<Parameters<typeof arrange>[0]> = {}) => {
  const arranged = await arrange({ vendorUrl: vendor.url, ...options })
  current.push(arranged)
  return arranged
}
afterEach(async () => {
  for (const arranged of current.reverse()) await arranged.end()
  current = []
})

const failing = (code: OperationErrorCode) => new OperationError(code, `Simulated ${code}`)
// Fails after the model was asked, as often as there are errors.
const failingAfterwards = (errors: OperationError[]) => (investigator: Investigator): Investigator => ({
  async investigate(unit, context) {
    const error = errors.shift()
    const recordJudgment: ExecutionContext["trace"]["recordJudgment"] = () => Promise.reject(error)
    return investigator.investigate(unit, error ? { ...context, trace: { ...context.trace, recordJudgment } } : context)
  },
})
class FailingDesk extends RecordingReviewDesk {
  constructor(private failures: number) {
    super()
  }
  override async publish(...input: Parameters<ReviewDesk["publish"]>) {
    if (this.failures-- > 0) throw failing(OperationErrorCode.Unavailable)
    return super.publish(...input)
  }
}

const budgets = (runs: Awaited<ReturnType<Arranged["runsOf"]>>) =>
  runs.map(events => (events[0]!.data as any).invocation.budget)
const endOf = (events: Awaited<ReturnType<Arranged["runsOf"]>>[number]) =>
  events.find(({ name }) => name === "run.ended")!.data as any

test("a retry waits for its delay and spends only what is left, whatever the configuration says by then", async () => {
  const errors = [failing(OperationErrorCode.Timeout)]
  const first = await start({ around: failingAfterwards(errors) })
  const { clock, databaseUrl, settings } = first
  await admitEvidence(first.core, "evidence")
  replies(2)
  first.runtime.start()
  clock.advance(settings.batch.maxAgeMs)
  await first.until("attempt_settled")
  await first.runtime.stop()
  const [waiting] = await first.tasks()
  expect(waiting).toMatchObject({ state: "pending", attempts: 1, claim: null, failure: { code: "timeout" } })
  expect(Date.parse(waiting!.claimableAt) - clock.now().getTime()).toBe(settings.retryDelayMs)

  const limits = { ...settings.limits, tokensForOneSeed: 99_999, modelCalls: 99, timeoutMs: 1_234 }
  const second = await start({ databaseUrl, clock, settings: { limits } })
  const begun = clock.now().getTime()
  const drained = whileTimePasses(second, second.runtime.drain())
  expect(await drained).toEqual({ completed: 1, failed: 0, pending: 0, halted: false })
  expect(clock.now().getTime() - begun).toBeGreaterThanOrEqual(settings.retryDelayMs)
  expect(budgets(await second.runsOf(waiting!.taskId))).toEqual([
    { maxTokens: 5_000, maxModelCalls: 7, timeoutMs: 180_000 },
    { maxTokens: 4_985, maxModelCalls: 6, timeoutMs: 1_234 },
  ])
  expect(await second.tasks()).toMatchObject([{ state: "completed", attempts: 2, failure: null }])
})

test("a task without a decision after its last attempt fails with its reason in the row and in Trace", async () => {
  const errors = Array.from({ length: 5 }, () => failing(OperationErrorCode.MalformedOutput))
  const arranged = await start({ around: failingAfterwards(errors) })
  await admitEvidence(arranged.core, "evidence")
  replies(5)
  const before = requests()
  const drained = await whileTimePasses(arranged, arranged.runtime.drain())
  expect(drained).toEqual({ completed: 0, failed: 1, pending: 0, halted: false })
  expect(requests() - before).toBe(3)
  const [task] = await arranged.tasks()
  const failure = {
    code: "budget_exhausted",
    message: "No attempt is left and nothing was decided. The last failure was malformed_output: Simulated malformed_output",
    retryable: false,
  }
  expect(task).toMatchObject({ state: "failed", attempts: 4, claim: null, failure })
  const runs = await arranged.runsOf(task!.taskId)
  expect(runs.map(events => endOf(events).failure.code)).toEqual([...Array(3).fill("malformed_output"), "budget_exhausted"])
  expect(endOf(runs[3]!)).toEqual({ status: "failed", failure })
  expect(await arranged.commits()).toHaveLength(1)
})

test("a failure that no retry can cure ends the task at once and leaves the others alone", async () => {
  const { core, runtime, tasks } = await start({ around: failingAfterwards([failing(OperationErrorCode.Refused)]) })
  await admitEvidence(core, "many", 20)
  replies(2)
  expect(await runtime.drain()).toEqual({ completed: 1, failed: 1, pending: 0, halted: false })
  const failed = (await tasks()).filter(({ state }) => state === "failed")
  expect(failed).toMatchObject([{ attempts: 1, failure: { code: "refused", retryable: false } }])
})

test("a recorded decision is finished without another model call, also by the closing attempt", async () => {
  const arranged = await start({ desk: new FailingDesk(3) })
  await admitEvidence(arranged.core, "evidence")
  replies(5)
  const before = requests()
  const drained = await whileTimePasses(arranged, arranged.runtime.drain())
  expect(drained).toMatchObject({ completed: 1, failed: 0 })
  expect(requests() - before).toBe(1)
  const [task] = await arranged.tasks()
  expect(task).toMatchObject({ state: "completed", attempts: 4 })
  expect(await arranged.commits()).toHaveLength(2)
  expect(await arranged.desk.findByOperation(task!.taskId)).toMatchObject({ value: [{ operationId: task!.taskId }] })
})

test("a person who does not complete a waiting task leaves its row as it was", async () => {
  const errors = [failing(OperationErrorCode.Timeout), failing(OperationErrorCode.Refused)]
  const arranged = await start({ around: failingAfterwards(errors) })
  const { core, runtime, investigate, tasks, clock, settings } = arranged
  await admitEvidence(core, "evidence")
  replies(3)
  runtime.start()
  clock.advance(settings.batch.maxAgeMs)
  await arranged.until("attempt_settled")
  await runtime.stop()
  const waiting = await tasks()
  const { taskId, seeds, claimableAt } = waiting[0]!
  expect(waiting).toMatchObject([{ state: "pending", attempts: 1, claim: null, failure: { code: "timeout" } }])
  expect(Date.parse(claimableAt) - clock.now().getTime()).toBe(settings.retryDelayMs)

  const other = { ...seeds[0]!, revision: seeds[0]!.revision + 1 }
  await expect(investigate(taskId, [other])).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
  expect(await tasks()).toEqual(waiting)
  await expect(investigate(taskId, seeds)).rejects.toMatchObject({ code: OperationErrorCode.Refused })
  expect(await tasks()).toEqual(waiting)
  await investigate(taskId, seeds)
  expect(await tasks()).toMatchObject([{ state: "completed", claim: null, failure: null }])
})

test("a recorded decision is finished with no call left", async () => {
  const limits = { ...DEFAULT_SETTINGS.limits, modelCalls: 1 }
  const arranged = await start({ desk: new FailingDesk(1), settings: { limits } })
  await admitEvidence(arranged.core, "evidence")
  replies(2)
  const before = requests()
  expect(await whileTimePasses(arranged, arranged.runtime.drain())).toMatchObject({ completed: 1, failed: 0 })
  const [task] = await arranged.tasks()
  expect(budgets(await arranged.runsOf(task!.taskId)).map(({ maxModelCalls }) => maxModelCalls)).toEqual([1, 0])
  expect(requests() - before).toBe(1)
  expect(await arranged.commits()).toHaveLength(2)
  expect(await arranged.desk.findByOperation(task!.taskId)).toMatchObject({ value: { length: 1 } })
})

test("an Investigator that commits and publishes by itself leaves one commit and one question", async () => {
  const around = ({ investigate }: Investigator): Investigator => ({
    async investigate(unit, context) {
      const record = await investigate(unit, context)
      const { taskId: operation_id, actor, causes } = context
      const written = await arranged.core.commit({ operation_id, actor, causes, mutations: createsOf(record) }, context)
      if (written.status !== MutationStatus.Committed) throw new Error(written.status)
      const judgment = (await arranged.runsOf(operation_id)).flat().find(({ name }) => name === "judgment.recorded")!
      const { runId, sequence } = judgment
      published.push(...(await arranged.desk.publish({ judgment: { runId, sequence }, record, commit: written.commit })))
      return record
    },
  })
  const published: Review[] = []
  const arranged: Arranged = await start({ around })
  await admitEvidence(arranged.core, "evidence")
  replies(1)
  expect(await arranged.runtime.drain()).toMatchObject({ completed: 1, failed: 0 })
  const [task] = await arranged.tasks()
  expect(published).toHaveLength(1)
  expect(await arranged.desk.findByOperation(task!.taskId)).toEqual({ status: ReadStatus.Ok, value: published })
  expect(await arranged.commits()).toHaveLength(2)
  expect(task).toMatchObject({ state: "completed", attempts: 1 })
})

test("a decision that even the closing attempt cannot finish fails visibly, and a person can finish it later", async () => {
  const arranged = await start({ desk: new FailingDesk(4) })
  await admitEvidence(arranged.core, "evidence")
  replies(5)
  const before = requests()
  expect(await whileTimePasses(arranged, arranged.runtime.drain())).toMatchObject({ completed: 0, failed: 1 })
  const [task] = await arranged.tasks()
  const { taskId, seeds } = task!
  expect(task!.failure!.message).toStartWith("No attempt is left, but a recorded decision is waiting.")
  expect(endOf((await arranged.runsOf(taskId))[3]!).failure).toEqual(task!.failure)

  await arranged.investigate(taskId, seeds)
  expect(requests() - before).toBe(1)
  expect(await arranged.tasks()).toMatchObject([{ state: "completed", claim: null, failure: null }])
  expect(await arranged.commits()).toHaveLength(2)
  expect(await arranged.desk.findByOperation(taskId)).toMatchObject({ value: [{ operationId: taskId }] })
})

test("a manual task continues under its ID, and refuses other seeds and tasks of other roles", async () => {
  const { core, investigate, tasks, commits, runsOf } = await start()
  const { changes } = await admitEvidence(core, "evidence", 2)
  const [first, second] = changes.map(({ after }) => after) as [any, any]
  replies(3)
  const before = requests()
  await investigate("manual-1", [first])
  await investigate("manual-1", [first])
  expect(requests() - before).toBe(1)
  expect(await commits()).toHaveLength(2)
  expect(await tasks()).toEqual([])
  expect((await runsOf("manual-1")).map(events => endOf(events).status)).toEqual(["completed", "completed"])

  const refused = { code: OperationErrorCode.InvalidInput }
  await expect(investigate("manual-1", [second])).rejects.toMatchObject(refused)
  await expect(investigate("manual-1", [first, second])).rejects.toMatchObject(refused)
  await expect(investigate("manual-2", [{ belief_id: "B-missing", revision: 1 }])).rejects.toMatchObject(refused)
  expect(await commits()).toHaveLength(2)
})

// An earlier process called its local profile otherwise, and used today's name of it for a paid one.
test("a task keeps what its calls cost when the profiles change across a restart", async () => {
  const first = await start()
  const { changes } = await admitEvidence(first.core, "evidence")
  const invocation = { taskId: "manual-1", causes: [], ...as(ActorKind.Investigator) }
  const budget = { maxTokens: 100, maxModelCalls: 2, timeoutMs: 1_000 }
  const store = createPostgresTraceStore(first.database)
  const trace = createTraceRecorder({ store, now: () => first.clock.now() }, { ...invocation, runId: "run-1" })
  await trace.record({ name: TraceEventName.RunStarted, data: { invocation: { ...invocation, budget } } })
  const calls = [
    { model: "transformers.js/Xenova/multilingual-e5-small", profile: "renamed-local", totalTokens: null },
    { model: "vendor/embedding", profile: "local", totalTokens: 20 },
  ]
  for (const { model, profile, totalTokens } of calls) {
    const attempt = { model, profile, attempt: 1, purpose: null }
    await trace.record({ name: TraceEventName.CallStarted, data: { callId: profile, operation: "model.embed", input: null, model: attempt } })
    const counters = { inputTokens: totalTokens!, cachedInputTokens: null, outputTokens: 0, reasoningTokens: null, totalTokens: totalTokens! }
    const charge = { model, usage: totalTokens === null ? null : counters }
    await trace.record({ name: TraceEventName.CallEnded, data: { callId: profile, output: null, failure: null, model: charge } })
  }

  first.clock.advance(1)
  const second = await start({ databaseUrl: first.databaseUrl, clock: first.clock })
  replies(1)
  await second.investigate("manual-1", [changes[0]!.after!])
  expect(budgets(await second.runsOf("manual-1"))).toEqual([
    budget,
    { maxTokens: 80, maxModelCalls: 1, timeoutMs: second.settings.limits.timeoutMs },
  ])
})

test("a missing model key stops the claiming, loses no attempt, and the next start continues", async () => {
  const key = process.env[SIMULATED_KEY]
  delete process.env[SIMULATED_KEY]
  const first = await start({ settings: { concurrentRuns: 1 } })
  process.env[SIMULATED_KEY] = key
  const { databaseUrl, clock } = first
  expect(first.events("missing_secrets")).toEqual([{ variables: [SIMULATED_KEY] }])
  await admitEvidence(first.core, "many", 30)
  expect(await first.runtime.drain()).toEqual({ completed: 0, failed: 0, pending: 3, halted: true })
  expect(first.events("dispatch_halted")).toEqual([
    { ...SIMULATED_PROFILE, category: "model_configuration", code: "misconfigured", reason: `${SIMULATED_KEY} is not set`, action: RESTART },
  ])
  expect(first.events("attempt_started")).toHaveLength(1)
  expect((await first.tasks()).every(({ state, attempts, claim }) => state === "pending" && attempts === 0 && !claim)).toBe(true)

  const second = await start({ databaseUrl, clock })
  replies(3)
  expect(await second.runtime.drain()).toMatchObject({ completed: 3, pending: 0 })
})

const SIMULATED_PROFILE = { profile: "simulated", provider: "deepseek", model: "deepseek-flash" }
const RESTART = expect.stringContaining("then restart Runtime")

test("rejected credentials pause this instance until a restart, while evidence still comes in, and nothing secret is logged", async () => {
  const leak = "sk-live-from-the-provider-body"
  const first = await start({ settings: { concurrentRuns: 1 } })
  const { databaseUrl, clock } = first
  await admitEvidence(first.core, "many", 30)
  vendor.reply(status(401, { error: { message: `Incorrect API key ${leak}` } }))
  expect(await first.runtime.drain()).toEqual({ completed: 0, failed: 0, pending: 3, halted: true })
  expect(first.events("dispatch_halted")).toEqual([
    {
      ...SIMULATED_PROFILE,
      category: "model_configuration",
      code: "misconfigured",
      reason: "The provider rejected the credentials (HTTP 401)",
      action: RESTART,
    },
  ])
  expect(first.events("attempt_started")).toHaveLength(1)
  const everything = JSON.stringify([first.logged, await first.tasks(), await first.runsOf((await first.tasks())[0]!.taskId)])
  for (const secret of [leak, process.env[SIMULATED_KEY]!]) expect(everything).not.toContain(secret)

  // Ingestion goes on. The new evidence waits as a pending task, and no task is claimed or loses an attempt.
  await admitEvidence(first.core, "more", 10)
  expect(await first.runtime.drain()).toEqual({ completed: 0, failed: 0, pending: 4, halted: true })
  expect(first.events("attempt_started")).toHaveLength(1)
  expect(await first.tasks()).toHaveLength(4)
  expect((await first.tasks()).every(({ state, attempts, claim }) => state === "pending" && attempts === 0 && !claim)).toBe(true)
  await first.runtime.stop()

  // An operator corrects the configuration and restarts. Nothing resumes by itself before that.
  const second = await start({ databaseUrl, clock })
  replies(4)
  expect(await second.runtime.drain()).toEqual({ completed: 4, failed: 0, pending: 0, halted: false })
  expect((await second.tasks()).every(({ attempts }) => attempts === 1)).toBe(true)
})

test.each([
  ["a rate limit", 429],
  ["an unavailable provider", 503],
])("%s takes the normal retry path and halts nothing", async (_, code) => {
  const arranged = await start()
  await admitEvidence(arranged.core, "evidence")
  // The gateway tries three times within one attempt, then the attempt fails and waits for its retry.
  vendor.reply(status(code), status(code), status(code), accepted())
  const drained = await whileTimePasses(arranged, arranged.runtime.drain())
  expect(drained).toEqual({ completed: 1, failed: 0, pending: 0, halted: false })
  expect(arranged.events("dispatch_halted")).toEqual([])
  expect(arranged.events("attempt_settled")).toMatchObject([{ state: "pending", code: "unavailable" }, { state: "completed" }])
  expect(await arranged.tasks()).toMatchObject([{ state: "completed", attempts: 2 }])
})

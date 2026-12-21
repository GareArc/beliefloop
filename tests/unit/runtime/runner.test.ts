import { expect, test } from "bun:test"
import {
  ActorKind,
  type ExecutionContext,
  type InvocationContext,
  OperationError,
  OperationErrorCode,
  SeedStatus,
  TraceEventName,
  type TraceRecorder,
} from "../../../contracts"
import { createTraceRecorder } from "../../../src/modules/trace"
import { createRunner } from "../../../src/runtime/runner"
import { ControlledClock } from "../../clock"
import { createMemoryTraceStore } from "../../contract/memory-trace-store"

const GRACE_MS = 100
const invocation: InvocationContext = {
  taskId: "task-1",
  causes: ["commit-1"],
  actor: { kind: ActorKind.Investigator, id: "investigator" },
  budget: { maxTokens: 100, maxModelCalls: 2, timeoutMs: 1_000 },
}
const CHARGE = { inputTokens: 60, cachedInputTokens: null, outputTokens: 0, reasoningTokens: null, totalTokens: 60 }
const never = new Promise<never>(() => {})

function setUp(around: (recorder: TraceRecorder) => TraceRecorder = recorder => recorder) {
  const clock = new ControlledClock()
  const store = createMemoryTraceStore()
  const logged: string[] = []
  const runner = createRunner({
    clock,
    log: (event, fields) => void logged.push(`${event} ${JSON.stringify(fields)}`),
    recorderOf: run => around(createTraceRecorder({ store, now: () => clock.now() }, run)),
    graceMs: GRACE_MS,
  })
  const eventsOf = async (runId: string) => (await store.findRun(runId))?.events ?? []
  const ends = async () => {
    const runs = await Promise.all((await store.runsOf("task-1")).map(eventsOf))
    return runs.map(events => events.find(({ name }) => name === TraceEventName.RunEnded)?.data as any)
  }
  return { clock, store, logged, runner, eventsOf, ends }
}

// Lets the operation begin, and gives its context to the test.
function begin(operation: (context: ExecutionContext) => Promise<unknown>) {
  const begun = Promise.withResolvers<ExecutionContext>()
  return {
    begun: begun.promise,
    operation: (context: ExecutionContext) => {
      begun.resolve(context)
      return operation(context)
    },
  }
}
const untilAborted = ({ signal }: ExecutionContext) =>
  new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))

test("a run records its invocation and its end with the time of the clock, and returns the result", async () => {
  const { runner, eventsOf, clock } = setUp()
  const runId = await runner.run(invocation, async context => {
    clock.advance(10)
    return context.runId
  })
  expect(await eventsOf(runId)).toEqual([
    { runId, sequence: 0, timestamp: "2026-01-01T00:00:00.000Z", name: "run.started", links: [], data: { invocation } },
    { runId, sequence: 1, timestamp: "2026-01-01T00:00:00.010Z", name: "run.ended", links: [], data: { status: "completed", failure: null } },
  ])
  expect(clock.waiting).toBe(0)
})

test("concurrent attempts of one task share nothing", async () => {
  const { runner } = setUp()
  const contexts = await Promise.all([1, 2].map(() => runner.run(invocation, async context => context)))
  const [first, second] = contexts as [ExecutionContext, ExecutionContext]
  expect(first.runId).not.toBe(second.runId)
  expect(first.signal).not.toBe(second.signal)
  expect(first.allowance).not.toBe(second.allowance)
  expect(first.trace).not.toBe(second.trace)
})

test("the allowance stops calls at the last token or call, and takes nothing for unknown usage", async () => {
  const { runner } = setUp()
  await runner.run(invocation, async ({ allowance }) => {
    expect(allowance.startCall()).toBe(true)
    allowance.recordUsage(null)
    expect(allowance.remaining()).toEqual({ tokens: 100, modelCalls: 1 })
    expect(allowance.startCall()).toBe(true)
    expect(allowance.startCall()).toBe(false)
  })
  await runner.run(invocation, async ({ allowance }) => {
    allowance.startCall()
    allowance.recordUsage(CHARGE)
    allowance.recordUsage(CHARGE)
    expect(allowance.remaining()).toEqual({ tokens: 0, modelCalls: 1 })
    expect(allowance.startCall()).toBe(false)
  })
})

test("a failure is recorded and thrown unchanged", async () => {
  const { runner, ends, clock, logged } = setUp()
  const refused = new OperationError(OperationErrorCode.Refused, "The model refused")
  await expect(runner.run(invocation, () => Promise.reject(refused))).rejects.toBe(refused)
  expect(await ends()).toEqual([{ status: "failed", failure: refused.toFailure() }])
  expect(clock.waiting).toBe(0)
  expect(logged).toEqual([])
})

test("an unexpected error is recoverable, and nothing repeats its message", async () => {
  const { runner, ends, logged } = setUp()
  const bug = () => Promise.reject(new TypeError("postgres://user:hunter2@host"))
  await expect(runner.run(invocation, bug)).rejects.toMatchObject({ code: OperationErrorCode.Unavailable })
  expect(await ends()).toEqual([
    {
      status: "failed",
      failure: { code: "unavailable", message: "The operation stopped with an unexpected TypeError", retryable: true },
    },
  ])
  expect(logged.join()).toContain("runner.test.ts")
  expect(logged.join()).not.toContain("hunter2")
})

test("a message that cannot be stored does not lose the end of the run", async () => {
  const { runner, ends } = setUp()
  const broken = new OperationError(OperationErrorCode.Refused, "a\u0000b")
  await expect(runner.run(invocation, () => Promise.reject(broken))).rejects.toBe(broken)
  expect(await ends()).toEqual([{ status: "failed", failure: { code: "refused", message: "refused", retryable: false } }])
})

test("the deadline aborts the signal with a timeout", async () => {
  const { runner, ends, clock } = setUp()
  const { begun, operation } = begin(untilAborted)
  const run = runner.run(invocation, operation)
  await begun
  clock.advance(invocation.budget.timeoutMs)
  await expect(run).rejects.toMatchObject({ code: OperationErrorCode.Timeout })
  expect(await ends()).toMatchObject([{ status: "failed", failure: { code: "timeout", retryable: true } }])
  expect(clock.waiting).toBe(0)
})

test("a stop cancels the attempt, and an operation that fails with a foreign abort error counts as cancelled", async () => {
  const { runner, ends, clock } = setUp()
  const { begun, operation } = begin(
    ({ signal }) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(new DOMException("x", "AbortError")))),
  )
  const stop = new AbortController()
  const run = runner.run(invocation, operation, stop.signal)
  await begun
  stop.abort()
  // Not with `rejects`, which would block the whole test process if the run never ended.
  const [outcome] = await Promise.allSettled([run])
  expect(outcome).toMatchObject({ status: "rejected", reason: { code: OperationErrorCode.Cancelled } })
  expect(await ends()).toMatchObject([{ status: "cancelled", failure: { code: "cancelled" } }])
  expect(clock.waiting).toBe(0)
})

test("nothing starts after a stop", async () => {
  const { runner, store } = setUp()
  const run = runner.run(invocation, async () => "ran", AbortSignal.abort())
  await expect(run).rejects.toMatchObject({ code: OperationErrorCode.Cancelled })
  expect(await store.runsOf("task-1")).toEqual([])
})

test("an operation that still succeeds during the grace period keeps its result", async () => {
  const { runner, ends, clock } = setUp()
  const { begun, operation } = begin(
    ({ signal }) => new Promise(resolve => signal.addEventListener("abort", () => resolve("committed"))),
  )
  const run = runner.run(invocation, operation)
  await begun
  clock.advance(invocation.budget.timeoutMs)
  expect(await run).toBe("committed")
  expect(await ends()).toEqual([{ status: "completed", failure: null }])
})

test("an operation that ignores its signal is abandoned and can do nothing more in its run", async () => {
  const { runner, ends, eventsOf, clock } = setUp()
  const { begun, operation } = begin(() => never)
  const run = runner.run(invocation, operation)
  const context = await begun
  clock.advance(invocation.budget.timeoutMs + GRACE_MS)
  await expect(run).rejects.toMatchObject({ code: OperationErrorCode.Timeout })
  expect(await ends()).toMatchObject([{ status: "failed", failure: { code: "timeout" } }])

  const recorded = await eventsOf(context.runId)
  const seed = { belief_id: "B-1", revision: 1 }
  const unresolved = { results: [{ seed, status: SeedStatus.Unresolved, reason: "Too late", outputs: [] }] }
  const ended = { code: OperationErrorCode.Cancelled }
  await expect(context.trace.recordJudgment({ seeds: [seed], minWatermark: 0 }, unresolved)).rejects.toMatchObject(ended)
  const call = { callId: "late", operation: "late", input: null }
  await expect(context.trace.record({ name: TraceEventName.CallStarted, data: call })).rejects.toMatchObject(ended)
  expect(context.allowance.startCall()).toBe(false)
  expect(await eventsOf(context.runId)).toEqual(recorded)
})

const unavailable = () => Promise.reject(new OperationError(OperationErrorCode.Unavailable, "No database"))
const failing = (name: TraceEventName, fail: () => Promise<never>) => (recorder: TraceRecorder): TraceRecorder => ({
  ...recorder,
  record: event => ((event.name as string) === name ? fail() : recorder.record(event)),
})

test("an attempt whose start cannot be recorded does not run", async () => {
  const { runner, store } = setUp(failing(TraceEventName.RunStarted, unavailable))
  let ran = false
  const run = runner.run(invocation, async () => void (ran = true))
  await expect(run).rejects.toMatchObject({ code: OperationErrorCode.Unavailable })
  expect(ran).toBe(false)
  expect(await store.runsOf("task-1")).toEqual([])
})

test("a lost end changes neither the result nor the failure, and is logged", async () => {
  const { runner, logged } = setUp(failing(TraceEventName.RunEnded, unavailable))
  expect(await runner.run(invocation, async () => "committed")).toBe("committed")
  const refused = new OperationError(OperationErrorCode.Refused, "The model refused")
  await expect(runner.run(invocation, () => Promise.reject(refused))).rejects.toBe(refused)
  expect(logged.map(line => line.split(" ")[0])).toEqual(["run_end_not_recorded", "run_end_not_recorded"])
})

test("a storage that never answers cannot keep an attempt open", async () => {
  const start = setUp(failing(TraceEventName.RunStarted, () => never))
  const notStarted = start.runner.run(invocation, async () => "ran")
  start.clock.advance(invocation.budget.timeoutMs + GRACE_MS)
  await expect(notStarted).rejects.toMatchObject({ code: OperationErrorCode.Timeout })

  const asked = Promise.withResolvers<void>()
  const end = setUp(failing(TraceEventName.RunEnded, () => (asked.resolve(), never)))
  const notEnded = end.runner.run(invocation, async () => "committed")
  await asked.promise
  await Promise.resolve()
  end.clock.advance(GRACE_MS)
  expect(await notEnded).toBe("committed")
})

test("only the Runner starts and ends a run, so an operation cannot record another budget or causes", async () => {
  const { runner, eventsOf } = setUp()
  const larger = { ...invocation, causes: ["forged"], budget: { ...invocation.budget, maxModelCalls: 99 } }
  let runId = ""
  await runner.run(invocation, async context => {
    runId = context.runId
    const started = context.trace.record({ name: TraceEventName.RunStarted, data: { invocation: larger } })
    await expect(started).rejects.toMatchObject({ code: OperationErrorCode.Forbidden })
    const ended = context.trace.record({ name: TraceEventName.RunEnded, data: { status: "completed", failure: null } })
    await expect(ended).rejects.toMatchObject({ code: OperationErrorCode.Forbidden })
  })
  expect((await eventsOf(runId)).map(({ name }) => name)).toEqual([TraceEventName.RunStarted, TraceEventName.RunEnded])
})

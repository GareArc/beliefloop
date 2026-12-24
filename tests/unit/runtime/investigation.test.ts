import { expect, test } from "bun:test"
import {
  ActorKind,
  type BeliefRef,
  type CognitiveWorkUnit,
  type ExecutionContext,
  type JudgmentOutput,
  type LifecycleManager,
  type MutationResult,
  MutationStatus,
  OperationError,
  OperationErrorCode,
  type ProjectionProgress,
  ReadStatus,
  SeedStatus,
  TraceEventName,
} from "../../../contracts"
import { runsLocally } from "../../../src/infrastructure/models"
import { createTraceRecorder, tracedCall } from "../../../src/modules/trace"
import type { NewCandidate } from "../../../src/runtime/candidates"
import { createFinishJudgment } from "../../../src/runtime/finish-judgment"
import { createInvestigation } from "../../../src/runtime/investigation"
import { createRunner } from "../../../src/runtime/runner"
import { ControlledClock } from "../../clock"
import { createMemoryTraceStore } from "../../contract/memory-trace-store"
import { as, draft } from "../../contract/examples"

const seed = { belief_id: "B-1", revision: 1 }
const task = { taskId: "task-1", role: ActorKind.Investigator, unit: { seeds: [seed], minWatermark: 7 }, causes: ["evidence-1"], claim: null }
const LIMITS = { tokensForOneSeed: 100, tokensForManySeeds: 300, modelCalls: 5, timeoutMs: 1_000, projectionWaitMs: 50 }
const QUIET_MS = 60_000
const PROGRESS: ProjectionProgress[] = [{ projection: "index", checkpoint: 3, status: "not_ready" }]
const COMMIT = {
  operation_id: "task-1",
  watermark: 8,
  ...as(ActorKind.Investigator),
  causes: ["evidence-1"],
  changes: [{ before: null, after: { belief_id: "B-2", revision: 1 } }],
}

type Investigate = (context: ExecutionContext, unit: CognitiveWorkUnit) => Promise<unknown>

function setUp(written: MutationResult = { status: MutationStatus.Committed, commit: COMMIT }) {
  const clock = new ControlledClock()
  const store = createMemoryTraceStore()
  const staged: NewCandidate[] = []
  const commits: Parameters<LifecycleManager["commit"]>[] = []
  const waits: unknown[][] = []
  const commit: LifecycleManager["commit"] = async (...input) => (commits.push(input), written)
  let investigate: Investigate = async () => {}
  const during = { wait: () => {} }
  const investigation = createInvestigation({
    runnerFor: () => createRunner({ clock, log: () => {}, graceMs: 10, recorderOf: run => createTraceRecorder({ store }, run) }),
    investigator: { investigate: async (unit, context) => (await investigate(context, unit)) as never },
    skeptic: null,
    finishJudgment: createFinishJudgment({
      lifecycle: { commit },
      candidates: { stage: async candidates => void staged.push(...candidates) },
      clock,
      quietMs: QUIET_MS,
    }),
    monitor: { waitFor: async (...input) => (waits.push(input.slice(0, 2)), during.wait(), PROGRESS) },
    traces: store,
    reader: {
      async findJudgment(operationId) {
        const event = await store.findJudgment(operationId)
        if (!event) return { status: ReadStatus.NotFound }
        return { status: ReadStatus.Ok, value: { trace: { runId: event.runId, sequence: event.sequence }, record: event.data as any } }
      },
    },
    isCharged: model => !runsLocally(model),
    limits: { investigator: LIMITS, skeptic: LIMITS },
  })
  const attempt = async (operation: Investigate, options = {}) => {
    investigate = operation
    await investigation(task, options)
  }
  const investigateTask = async (assigned: typeof task, operation: Investigate) => {
    investigate = operation
    await investigation(assigned)
  }
  const eventsOf = async () =>
    (await Promise.all((await store.runsOf("task-1")).map(runId => store.findRun(runId)))).flatMap(run => run!.events)
  return { attempt, investigation: investigateTask, during, commits, waits, staged, store, eventsOf }
}

const QUESTION = {
  type: "review" as const,
  classification: "open_question" as const,
  intent: { target: { outputIndex: 0 }, question: "Is this intended?", reason: "Simulated", delivery: "board" as const },
  reads: [],
}

// Records that the Belief was read, and then one inference about it, with questions about the inference.
const decide = (context: ExecutionContext) => decideFor(context, task.unit, [seed])
const ask = (context: ExecutionContext, question: JudgmentOutput) => decideFor(context, task.unit, [seed], [question])

// Answers `seeds`, and records the judgment for `unit`.
async function decideFor({ trace }: ExecutionContext, unit: CognitiveWorkUnit, seeds: BeliefRef[], questions: JudgmentOutput[] = []) {
  const value = { belief: { id: "B-1", revision: 1, ...draft(), recorded_at: "2026-01-01T00:00:00.000Z" }, head: seed }
  const read = await tracedCall(trace, "read.get", seed, async () => ({ status: ReadStatus.Ok, value }))
  const basis = { source_refs: [], premise_refs: [seed], reason: "Simulated" }
  const inference = { type: "inferred" as const, draft: draft({ kind: "inferred", basis }), reads: [read.trace] }
  const covered = (answered: BeliefRef) => ({ seed: answered, status: SeedStatus.Covered, outputs: [inference, ...questions] })
  return trace.recordJudgment(unit, { results: seeds.map(covered) })
}

const LOCAL = "transformers.js/Xenova/multilingual-e5-small"
const start = (trace: ExecutionContext["trace"], callId: string, profile: string, model = "vendor/m") =>
  trace.record({
    name: TraceEventName.CallStarted,
    data: { callId, operation: "model", input: null, model: { model, profile, attempt: 1, purpose: null } },
  })
const end = (trace: ExecutionContext["trace"], callId: string, totalTokens: number | null, model = "vendor/m") => {
  const counted = { inputTokens: totalTokens!, cachedInputTokens: null, outputTokens: 0, reasoningTokens: null, totalTokens: totalTokens! }
  const usage = totalTokens === null ? null : counted
  return trace.record({
    name: TraceEventName.CallEnded,
    data: { callId, output: null, failure: null, model: { model, usage } },
  })
}

test("the wait for the projections happens once, and its answer is in Trace even if they lag", async () => {
  const { attempt, waits, eventsOf } = setUp()
  await attempt(decide)
  expect(waits).toEqual([[7, 50]])
  const ended = (await eventsOf()).find(({ name }) => name === TraceEventName.CallEnded)
  expect(ended!.data).toMatchObject({ output: PROGRESS, failure: null })
})

test("a stop during the wait for the projections starts no Investigator", async () => {
  const { attempt, during, waits } = setUp()
  const stop = new AbortController()
  during.wait = () => stop.abort()
  let started = false
  const stopped = attempt(async context => {
    started = true
    return decide(context)
  }, { stop: stop.signal })
  await expect(stopped).rejects.toMatchObject({ code: OperationErrorCode.Cancelled })
  expect({ waits: waits.length, started }).toEqual({ waits: 1, started: false })
})

test("calls without an end or a usage take one call each, and a local model takes nothing", async () => {
  const { attempt } = setUp()
  const failed = new OperationError(OperationErrorCode.Timeout, "Simulated")
  const spend: Investigate = async ({ trace }) => {
    for (const [callId, profile] of [["1", "vendor"], ["2", "vendor"], ["3", "vendor"]] as const) {
      await start(trace, callId, profile)
    }
    await start(trace, "4", "local", LOCAL)
    await end(trace, "1", 30)
    await end(trace, "2", null)
    await end(trace, "4", null, LOCAL)
    throw failed
  }
  await expect(attempt(spend)).rejects.toBe(failed)
  let left: unknown
  await attempt(context => {
    left = context.allowance.remaining()
    return decide(context)
  })
  expect(left).toEqual({ tokens: 70, modelCalls: 2 })
})

// Whether a call was paid follows from the model it recorded. A renamed or reused profile name changes nothing.
test("what earlier runs spent depends on what their calls recorded, not on the configuration of today", async () => {
  const { attempt } = setUp()
  const stopped = new OperationError(OperationErrorCode.Unavailable, "Simulated")
  // One local call under a name that no longer exists, and a paid call under the name that local work has today.
  await expect(
    attempt(async ({ trace }) => {
      await start(trace, "1", "renamed-local", LOCAL)
      await end(trace, "1", null, LOCAL)
      await start(trace, "2", "local")
      await end(trace, "2", 20)
      throw stopped
    }),
  ).rejects.toBe(stopped)
  // A paid call that never ended, under a call ID that the first run used for its local call.
  await expect(
    attempt(async ({ trace }) => {
      await start(trace, "1", "vendor")
      throw stopped
    }),
  ).rejects.toBe(stopped)
  let left: unknown
  await attempt(context => {
    left = context.allowance.remaining()
    return decide(context)
  })
  expect(left).toEqual({ tokens: 80, modelCalls: 3 })
})

test("more spending than the limits leaves zero, which still finishes a recorded decision", async () => {
  const { attempt, commits } = setUp()
  const stopped = new OperationError(OperationErrorCode.Unavailable, "Simulated")
  const first = attempt(async context => {
    await start(context.trace, "1", "vendor")
    await end(context.trace, "1", 10_000)
    await decide(context)
    throw stopped
  })
  await expect(first).rejects.toBe(stopped)
  await attempt(() => Promise.reject(new Error("must not infer again")))
  expect(commits).toHaveLength(1)
  expect(commits[0]![0]).toMatchObject({ operation_id: "task-1", causes: ["evidence-1"], mutations: [{ type: "create" }] })
})

test.each([
  [{ status: MutationStatus.Unavailable, reason: "Lost" }, OperationErrorCode.Unavailable],
  [{ status: MutationStatus.Forbidden, reason: "No" }, OperationErrorCode.Forbidden],
  [{ status: MutationStatus.Invalid, issues: [{ path: [], message: "No" }] }, OperationErrorCode.InvalidInput],
  [{ status: MutationStatus.Conflict, conflicts: [{ target: seed, head: seed }] }, OperationErrorCode.InvalidInput],
  [{ status: MutationStatus.IdempotencyMismatch, operation_id: "task-1" }, OperationErrorCode.InvalidInput],
] as [MutationResult, OperationErrorCode][])("a write answered with $status leaves no candidate and stays visible", async (written, code) => {
  const { attempt, staged, eventsOf } = setUp(written)
  const stopped = new OperationError(OperationErrorCode.Unavailable, "Simulated")
  await expect(attempt(context => ask(context, QUESTION).then(() => Promise.reject(stopped)))).rejects.toBe(stopped)
  await expect(attempt(async () => {})).rejects.toMatchObject({ code })
  expect(staged).toEqual([])
  expect(JSON.stringify(await eventsOf())).toContain(JSON.stringify(written).slice(1, -1).split(",")[0]!)
})

test("an Investigator that ends without a recorded decision fails the attempt", async () => {
  const { attempt, commits, eventsOf } = setUp()
  await expect(attempt(async () => ({ operationId: "task-1", results: [] }))).rejects.toMatchObject({
    code: OperationErrorCode.MalformedOutput,
  })
  expect(commits).toEqual([])
  expect((await eventsOf()).at(-1)!.data).toMatchObject({ status: "failed", failure: { code: "malformed_output" } })
})

test("an Investigator only has to record its decision, and the attempt commits it and keeps its questions private", async () => {
  const { attempt, commits, staged } = setUp()
  await attempt(context => ask(context, QUESTION))
  expect(commits).toHaveLength(1)
  const dependencies = [seed, COMMIT.changes[0]!.after]
  const candidate = { operationId: "task-1", output: { resultIndex: 0, outputIndex: 1 } }
  const quietUntil = new Date(new ControlledClock().now().getTime() + QUIET_MS)
  expect(staged).toEqual([{ candidate, dependencies, state: "waiting", reason: null, quietUntil }])
})

test("Runtime commits under the original actor, causes and operation ID, and a judgment without mutations writes nothing", async () => {
  const { attempt, commits } = setUp()
  await attempt(decide)
  expect(commits[0]![0]).toMatchObject({ operation_id: "task-1", causes: ["evidence-1"], actor: { kind: ActorKind.Investigator } })

  const empty = setUp()
  await empty.attempt(({ trace }) => trace.recordJudgment(task.unit, { results: [{ seed, status: SeedStatus.Covered, outputs: [] }] }))
  expect(empty.commits).toEqual([])
  expect(empty.staged).toEqual([])
})

test("a role that changes its actor, causes or budget changes neither the commit nor a later task", async () => {
  const { investigation, commits, eventsOf } = setUp()
  const meddle: Investigate = async context => {
    context.actor.id = "someone-else"
    context.causes.push("forged")
    context.budget.maxModelCalls = 99
    return decide(context)
  }
  await investigation(structuredClone(task), meddle)
  const original = { operation_id: "task-1", causes: ["evidence-1"], actor: { kind: ActorKind.Investigator, id: "investigator" } }
  expect(commits[0]![0]).toMatchObject(original)
  const started = (await eventsOf()).find(({ name }) => name === TraceEventName.RunStarted)!.data as any
  expect(started.invocation).toMatchObject({ causes: ["evidence-1"], actor: original.actor, budget: { maxModelCalls: 5 } })

  // The shared Investigator actor of the next task is untouched too.
  const next = { ...structuredClone(task), taskId: "task-2" }
  let seen: ExecutionContext | undefined
  await investigation(next, async context => ((seen = context), decideFor(context, next.unit, [seed]))).catch(() => {})
  expect(seen).toMatchObject({ actor: { kind: ActorKind.Investigator, id: "investigator" }, budget: { maxModelCalls: 5 } })
})

const second = { belief_id: "B-2", revision: 1 }
const twoSeeds = { ...task, unit: { seeds: [seed, second], minWatermark: 7 } }

test.each([
  ["a smaller unit in its place", (unit: CognitiveWorkUnit) => ({ ...unit, seeds: [seed] })],
  ["the assigned unit changed in place", (unit: CognitiveWorkUnit) => (unit.seeds.pop(), unit)],
])("a judgment for %s is refused before it is recorded, and a valid retry succeeds", async (_, change) => {
  const created = [COMMIT.changes[0]!, { before: null, after: { belief_id: "B-3", revision: 1 } }]
  const { investigation, store } = setUp({ status: MutationStatus.Committed, commit: { ...COMMIT, changes: created } })
  const cheat: Investigate = async (context, unit) => decideFor(context, change(unit), [seed])
  await expect(investigation(structuredClone(twoSeeds), cheat)).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
  expect(await store.findJudgment("task-1")).toBeNull()
  await investigation(structuredClone(twoSeeds), context => decideFor(context, twoSeeds.unit, [seed, second]))
  expect(await store.findJudgment("task-1")).toMatchObject({ data: { results: [{ seed }, { seed: second }] } })
})

test("a caller that changes its task during the attempt does not change what the judgment must answer", async () => {
  const { investigation, store } = setUp()
  const given = structuredClone(twoSeeds)
  const investigate: Investigate = async context => {
    given.unit.seeds.pop()
    return decideFor(context, twoSeeds.unit, [seed])
  }
  await expect(investigation(given, investigate)).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
  expect(await store.findJudgment("task-1")).toBeNull()
})

test("a task of another role is refused before anything runs", async () => {
  const { attempt, store } = setUp()
  const invocation = { taskId: "task-1", causes: [], ...as(ActorKind.Provider), budget: { maxTokens: 1, maxModelCalls: 1, timeoutMs: 1 } }
  const recorder = createTraceRecorder({ store }, { runId: "provider-run", ...invocation })
  await recorder.record({ name: TraceEventName.RunStarted, data: { invocation } })
  await expect(attempt(async () => {})).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
  expect(await store.runsOf("task-1")).toEqual(["provider-run"])
})

import {
  ActorKind,
  type ActorRef,
  BeliefKind,
  type BeliefRef,
  BeliefState,
  type CommitFeed,
  type ExecutionContext,
  type Id,
  Maintenance,
  OperationErrorCode,
  type ProjectionMonitor,
  TRACE_EVENT_DATA,
  type TraceEvent,
  TraceEventName,
} from "../../contracts"
import type { BeliefCatalog } from "../modules/cognitive-core"
import { type Dream, MAINTAIN, maintenanceIn, MaintenanceResult, type MaintenanceTarget, MaintenanceTrigger, type RecordedMaintenanceRun } from "../modules/dream"
import type { Sources } from "../modules/sources"
import { tracedCall } from "../modules/trace"
import type { Clock } from "../shared/clock"
import type { Log } from "../shared/log"
import { type Admission, guardPaidWork, type PaidWork, UNSUPERVISED } from "../shared/paid-work"
import { type AttemptPorts, forRole, resume } from "./attempt"
import { allowanceOf, historyOf } from "./budget"
import { toFailure, toOperationError } from "./failure"
import { createPeriodicTrigger } from "./periodic"

const DREAM: ActorRef = { kind: ActorKind.Dream, id: ActorKind.Dream }

export type MaintenancePolicy = {
  // How often it looks for a new version of a guidance document. That costs no model call.
  pollMs: number
  // How many runs one poll starts for guidance, dependents included. The rest follows with the next polls.
  runs: number
  // One random sample of this many Active Beliefs per period.
  everyMs: number
  sample: number
  // How many inferences that rest on a retired Belief are looked at again.
  dependents: number
  // Doubles with each failure of a task, up to 64 times as long.
  retryDelayMs: number
}
export type MaintenanceLimits = { tokens: number; modelCalls: number; timeoutMs: number; projectionWaitMs: number }

export type MaintenancePorts = AttemptPorts & {
  dream: Dream
  sources: Pick<Sources, "pendingMaintenance" | "acknowledge">
  catalog: Pick<BeliefCatalog, "citing" | "sampleActive">
  feed: Pick<CommitFeed, "snapshot">
  monitor: ProjectionMonitor
  clock: Clock
  log: Log
  policy: MaintenancePolicy
  limits: MaintenanceLimits
  paidWork?: PaidWork
}

export type Maintained = { taskId: Id } & RecordedMaintenanceRun

export type MaintenanceRuntime = {
  // Checks guidance with every poll and takes one sample per period, until `stop`.
  start(): void
  stop(): Promise<void>
  // One bounded pass now: guidance that waits, and then a sample of its own. Resolves with what the new runs decided.
  pass(): Promise<Maintained[]>
}

type Task = MaintenanceTarget & { taskId: Id; causes: Id[] }
// "waiting" ends with a later pass. A task that is given up stays without an outcome: its model calls are used up, or it
// failed in a way that no retry cures.
type Settled = "done" | "waiting" | "given_up"
type Pass = { runs: number; made: Maintained[] }

// Decides when Dream looks at what. Trace is the only record of it: a task has an ID that follows from what asked for it,
// so after a restart its outcome, its recorded change or what is left of its model calls is found there. Nothing is
// queued. A lost random check does not matter, and guidance stays pending in M2 until it is acknowledged.
export function createMaintenance(ports: MaintenancePorts): MaintenanceRuntime {
  const { dream, sources, catalog, clock, log, policy, limits, paidWork = UNSUPERVISED } = ports
  let stopping = new AbortController()
  let running: Promise<unknown> = Promise.resolve()
  const guard = guardPaidWork(paidWork)
  let failing: string | null = null
  let sampledPeriod: number | null = null
  const reported = new Set<Id>()

  // One pass at a time, whoever asks.
  function alone<T>(work: () => Promise<T>): Promise<T> {
    const next = running.then(work, work)
    running = next.catch(() => {})
    return next
  }

  const isStopped = (pass: Pass) => guard.isHalted() || guard.isPaused() || stopping.signal.aborted || pass.runs <= 0

  // Finds the outcome of a task or makes one attempt at it, and then looks at what rests on the Beliefs that it retired.
  async function settle(task: Task, pass: Pass): Promise<Settled> {
    const history = await historyOf(ports.traces, task.taskId)
    const known = runsIn(history).find(({ outcome }) => outcome)?.outcome
    let outcome = known
    if (!outcome) {
      if (isGivenUp(history)) return giveUp(task)
      if (isStopped(pass) || !isDue(history)) return "waiting"
      const admission = await guard.admit()
      if (!admission) return "waiting"
      pass.runs -= 1
      outcome = (await attempt(task, history, admission)) ?? undefined
    }
    if (!outcome) return "waiting"
    if (!known) pass.made.push({ taskId: task.taskId, ...targetOf(task), outcome })
    // A merge keeps the claim with all its evidence, so nothing that rests on it loses anything.
    if (outcome.result !== MaintenanceResult.Retired) return "done"
    for (const dependent of await dependentsOf(task.taskId, outcome.retired)) {
      if ((await settle(dependent, pass)) === "waiting") return "waiting"
    }
    return "done"
  }

  async function dependentsOf(operationId: Id, retired: BeliefRef[]): Promise<Task[]> {
    const citing = (await Promise.all(retired.map(({ belief_id }) => catalog.citing(belief_id)))).flat()
    const inferences = citing.filter(({ kind }) => kind === BeliefKind.Inferred)
    const distinct = [...new Map(inferences.map(belief => [belief.id, belief])).values()].sort((a, b) => (a.id < b.id ? -1 : 1))
    // The limit comes before the filter, so that a repetition finds the same ones whatever was retired since.
    return distinct.slice(0, policy.dependents).filter(({ state }) => state === BeliefState.Active).map(({ id, revision }) => ({
      taskId: `recheck-${operationId}-${id}`,
      target: { belief_id: id, revision },
      trigger: MaintenanceTrigger.Dependent,
      guidance: null,
      causes: [operationId],
    }))
  }

  async function attempt(task: Task, history: TraceEvent[], admission: Admission) {
    const { taskId, causes, target, trigger } = task
    // An attempt that was cut off before its write may have decided, and then nobody pays for another decision.
    const decided = history.findLast(({ name }) => name === TraceEventName.MaintenanceRecorded)
    const recorded = decided ? Maintenance.parse(decided.data) : null
    try {
      const budget = { maxTokens: limits.tokens, maxModelCalls: limits.modelCalls, timeoutMs: limits.timeoutMs }
      const invocation = await resume(ports, { taskId, causes, actor: DREAM }, budget)
      const outcome = await ports.runnerFor({ taskId, claim: null }).run(
        invocation,
        async context => {
          const { result } = await tracedCall(context.trace, MAINTAIN, targetOf(task), async () => {
            if (!recorded) await waitForIndex(context)
            return dream.maintain({ target, trigger, recorded }, forRole(context))
          })
          return result
        },
        stopping.signal,
      )
      log("maintenance_settled", { taskId, trigger, result: outcome.result })
      return outcome
    } catch (error) {
      const { code } = toFailure(toOperationError(error))
      if (stopping.signal.aborted || code === OperationErrorCode.Paused) return null
      log("maintenance_failed", { taskId, code })
      // Every other task would fail in the same way until the configuration changes.
      if (code === OperationErrorCode.Misconfigured && guard.halt(admission)) {
        log("maintenance_halted", { code, action: "Correct the model configuration. Maintenance then goes on by itself" })
      }
      return null
    }
  }

  async function waitForIndex({ trace, signal }: ExecutionContext): Promise<void> {
    const waitMs = limits.projectionWaitMs
    const { watermark: minWatermark } = await ports.feed.snapshot()
    await tracedCall(trace, "projection.wait", { minWatermark, waitMs }, () => ports.monitor.waitFor(minWatermark, waitMs, signal))
    signal.throwIfAborted()
  }

  function giveUp({ taskId, guidance }: Task): Settled {
    if (!reported.has(taskId)) log("maintenance_given_up", { taskId, ...guidance })
    reported.add(taskId)
    return "given_up"
  }

  const isGivenUp = (history: TraceEvent[]): boolean => {
    const last = failuresIn(history).at(-1)
    if (last && !last.failure.retryable) return true
    // Writing what was decided costs nothing.
    if (history.some(({ name }) => name === TraceEventName.MaintenanceRecorded)) return false
    const left = allowanceOf(history, ports.isCharged)?.left
    return left !== undefined && (left.maxModelCalls === 0 || left.maxTokens === 0)
  }

  function isDue(history: TraceEvent[]): boolean {
    const failures = failuresIn(history)
    const last = failures.at(-1)
    if (!last) return true
    return clock.now().getTime() >= Date.parse(last.timestamp) + policy.retryDelayMs * 2 ** Math.min(failures.length - 1, 6)
  }

  // A version is acknowledged only once each of its Beliefs has an outcome and what followed from it was looked at. If the
  // acknowledgment is lost, the next poll finds all outcomes and only repeats that.
  async function checkGuidance(pass: Pass): Promise<void> {
    for (const { document, version, operationId, beliefs } of await sources.pendingMaintenance()) {
      let done = 0
      for (const [index, target] of beliefs.entries()) {
        const taskId = `maintain-${operationId}-${index + 1}`
        const settled = await settle({ taskId, target, trigger: MaintenanceTrigger.Guidance, guidance: { document, version }, causes: [operationId] }, pass)
        if (settled === "done") done += 1
        else if (isStopped(pass)) return
      }
      if (done < beliefs.length) continue
      await sources.acknowledge({ document, version })
      log("guidance_maintained", { document, version, beliefs: beliefs.length })
    }
  }

  // True once every place of the sample is settled. After a restart, a place that has a run keeps its Belief.
  async function checkSample(sampleId: string, pass: Pass): Promise<boolean> {
    const beliefs = await catalog.sampleActive(policy.sample)
    let isSettled = beliefs.length > 0
    for (const [index, { id, revision }] of beliefs.entries()) {
      const taskId = `maintain-${sampleId}-${index + 1}`
      const earlier = runsIn(await historyOf(ports.traces, taskId))[0]
      const target = earlier?.target ?? { belief_id: id, revision }
      const settled = await settle({ taskId, target, trigger: MaintenanceTrigger.Sample, guidance: null, causes: [] }, pass)
      if (settled === "waiting") isSettled = false
    }
    return isSettled
  }

  const samplePass = (made: Maintained[]): Pass => ({ runs: policy.sample + policy.dependents, made })

  async function poll(): Promise<void> {
    try {
      const isAdmitted = await guard.admit()
      await checkGuidance({ runs: policy.runs, made: [] })
      if (!isAdmitted) return
      const period = Math.floor(clock.now().getTime() / policy.everyMs) * policy.everyMs
      if (sampledPeriod !== period && (await checkSample(String(period), samplePass([])))) sampledPeriod = period
      failing = null
    } catch (error) {
      const { code } = toFailure(toOperationError(error))
      // Once per run of failures, so that a lasting outage does not flood the log.
      if (failing !== code && !stopping.signal.aborted) log("maintenance_interrupted", { code })
      failing = code
    }
  }
  const trigger = createPeriodicTrigger(clock, policy.pollMs, () => alone(poll))

  return {
    start() {
      stopping = new AbortController()
      trigger.start()
    },
    async stop() {
      stopping.abort()
      await trigger.stop()
      await running
    },
    pass: () =>
      alone(async () => {
        const made: Maintained[] = []
        await guard.admit()
        await checkGuidance({ runs: policy.runs, made })
        await checkSample(`now-${clock.now().getTime()}`, samplePass(made))
        return made
      }),
  }
}

const targetOf = ({ target, trigger, guidance }: MaintenanceTarget): MaintenanceTarget => ({ target, trigger, guidance })

const runsIn = (history: TraceEvent[]): RecordedMaintenanceRun[] =>
  [...Map.groupBy(history, ({ runId }) => runId).values()].flatMap(events => maintenanceIn(events) ?? [])

// The attempts that failed by themselves. A stop, a pause of paid calls and a wrong configuration say nothing
// about the task.
const NOT_ITS_FAULT: ReadonlySet<OperationErrorCode> = new Set([OperationErrorCode.Cancelled, OperationErrorCode.Paused, OperationErrorCode.Misconfigured])
const failuresIn = (history: TraceEvent[]) =>
  history
    .filter(({ name }) => name === TraceEventName.RunEnded)
    .flatMap(({ timestamp, data }) => {
      const { failure } = TRACE_EVENT_DATA[TraceEventName.RunEnded].parse(data)
      return failure && !NOT_ITS_FAULT.has(failure.code) ? [{ timestamp, failure }] : []
    })
    .sort((a, b) => (a.timestamp < b.timestamp ? -1 : 1))

import { ActorKind, type BeliefRef, type Id, type OperationFailure, type Timestamp } from "@beliefloop/contracts"
import { MaintenanceTrigger, maintenanceIn, type RecordedMaintenanceRun } from "../modules/dream"
import type { Sources, VersionKey } from "../modules/sources"
import { type RunRecord, runRecord, type TraceCatalog } from "../modules/trace"
import type { AttemptPorts } from "./attempt"
import { dueAt, isGivenUp, maintenanceTaskId, NOT_ITS_FAULT, samplePeriod } from "./maintenance"

// One check of one Belief, over all its attempts.
export type MaintenanceTask = {
  taskId: Id
  target: BeliefRef
  trigger: MaintenanceTrigger
  guidance: VersionKey | null
  state: "pending" | "running" | "succeeded" | "failed"
  // Null if it waits for its first attempt.
  startedAt: Timestamp | null
  // When it came to an outcome or failed last.
  endedAt: Timestamp | null
  // Those that a stop, a pause of paid calls or a wrong configuration cut off are left out.
  attempts: number
  // When a pending one is tried again. Null if it can start at once.
  nextAttemptAt: Timestamp | null
  failure: OperationFailure | null
}

export type MaintenanceTasksPorts = {
  traces: Pick<TraceCatalog, "runsBy" | "eventsOf">
  sources: Pick<Sources, "pendingMaintenance">
  // How long one attempt can last at most. A run without an end that is older died with its process.
  attemptMs: number
  retryDelayMs: number
  isCharged: AttemptPorts["isCharged"]
  // The present length of the period between two samples.
  everyMs(): Promise<number>
  now(): Date
}

type Run = { taskId: Id; record: RunRecord; run: RecordedMaintenanceRun }

const RUNS_PER_READ = 50

// Reads the checks of Dream from Trace, which is their only record, and what waits from the handoff of M2.
export function createMaintenanceTasks({ traces, sources, attemptMs, retryDelayMs, isCharged, everyMs, now }: MaintenanceTasksPorts) {
  // A run that ended never changes, so its events are read once in the life of this process.
  const ended = new Map<Id, Run | null>()

  async function readRuns(): Promise<Run[]> {
    const all = await traces.runsBy(ActorKind.Dream)
    const open = new Map<Id, Run>()
    const unread = all.filter(({ runId }) => !ended.has(runId))
    for (let start = 0; start < unread.length; start += RUNS_PER_READ) {
      const part = unread.slice(start, start + RUNS_PER_READ)
      const byRun = Map.groupBy(await traces.eventsOf(part.map(({ runId }) => runId)), ({ runId }) => runId)
      for (const { runId, taskId } of part) {
        const events = byRun.get(runId) ?? []
        const [record, run] = [runRecord(events), maintenanceIn(events)]
        const read = record && run ? { taskId, record, run } : null
        if (record?.end) ended.set(runId, read)
        else if (read) open.set(runId, read)
      }
    }
    // The first one first.
    return all.flatMap(({ runId }) => open.get(runId) ?? ended.get(runId) ?? []).reverse()
  }

  // Null for one that was cut off and that nobody asks for again, such as a sample of an earlier period.
  async function toTask(taskId: Id, runs: Run[], isAsked: boolean): Promise<MaintenanceTask | null> {
    const last = runs.at(-1)!
    const { target, trigger, guidance } = runs[0]!.run
    const failures = runs.flatMap(({ record: { end } }) => (end?.failure ? [{ at: end.at, failure: end.failure }] : []))
    const own = failures.filter(({ failure }) => !NOT_ITS_FAULT.has(failure.code))
    const task = { taskId, target, trigger, guidance, startedAt: runs[0]!.record.startedAt, endedAt: null, attempts: runs.length - failures.length + own.length, nextAttemptAt: null }
    const settled = runs.find(({ run }) => run.outcome)
    if (settled) return { ...task, state: "succeeded", endedAt: settled.record.end?.at ?? null, failure: null }
    const failure = own.at(-1)?.failure ?? null
    if (last.record.end === null && now().getTime() - Date.parse(last.record.startedAt) < attemptMs) return { ...task, state: "running", failure }
    if (!isAsked && own.length === 0) return null
    const history = isAsked ? await traces.eventsOf(runs.map(({ record }) => record.runId)) : []
    if (!isAsked || isGivenUp(history, isCharged)) return { ...task, state: "failed", endedAt: own.at(-1)?.at ?? null, failure }
    const due = dueAt(history, retryDelayMs)
    return { ...task, state: "pending", nextAttemptAt: due > now().getTime() ? new Date(due).toISOString() : null, failure }
  }

  // In no particular order. Guidance is asked for until it is done, and a sample during its period.
  return async function maintenanceTasks(): Promise<MaintenanceTask[]> {
    const [runs, waiting, period] = await Promise.all([readRuns(), sources.pendingMaintenance(), everyMs()])
    const asked = new Map(
      waiting.flatMap(({ document, version, operationId, beliefs }) =>
        beliefs.map((target, index) => [maintenanceTaskId(operationId, index), { target, guidance: { document, version } }] as const),
      ),
    )
    const sampled = maintenanceTaskId(String(samplePeriod(now(), period)), 0).slice(0, -1)
    const isAsked = (id: Id) => asked.has(id) || id.startsWith(sampled)
    const started = Map.groupBy(runs, ({ taskId }) => taskId)
    const found = await Promise.all([...started].map(([taskId, own]) => toTask(taskId, own, isAsked(taskId) || own[0]!.record.causes.some(isAsked))))
    const untouched = [...asked].filter(([taskId]) => !started.has(taskId))
    return [
      ...found.filter(task => task !== null),
      ...untouched.map(([taskId, { target, guidance }]): MaintenanceTask => ({
        taskId,
        target,
        trigger: MaintenanceTrigger.Guidance,
        guidance,
        state: "pending",
        startedAt: null,
        endedAt: null,
        attempts: 0,
        nextAttemptAt: null,
        failure: null,
      })),
    ]
  }
}

import type { Id, OperationErrorCode, Timestamp } from "@beliefloop/contracts"
import {
  ApiError,
  ApiErrorCode,
  type Handlers,
  type PaidCalls,
  type RUNTIME_OPERATIONS,
  type RuntimeComponent,
  RuntimeComponentKind,
  type RuntimeTask,
  RuntimeTaskKind,
  RuntimeTaskState,
  type ScheduleKind,
  type StatusReason,
  type SystemStatus,
  type WaitingReason,
  WorkKind,
} from "@beliefloop/contracts/http"
import type { ModelReadiness } from "../../modules/models"
import { type Repository, StateConflict, type Sources } from "../../modules/sources"
import type { BackgroundWork } from "../../shared/config"
import type { Log } from "../../shared/log"
import { failureOf, nextSyncOf, pauseOf } from "../intake-state"
import { createTaskDetails, type TaskDetailPorts } from "./detail"
import { nextSampleAt, readDiagnostics, type SchedulePorts } from "./diagnostics"
import type { RuntimePolicies } from "./settings"
import { lastCreatedFirst, type MaintenanceReader, type TaskFinder, type TaskQuery, type TaskReader } from "./tasks"
import { INVESTIGATING, modelAction, modelOf, type OperationalRecords, part, type Roles } from "../status"

export { createRuntimeSettings, type RuntimePolicies } from "./settings"
export type { TaskRuns } from "./detail"
export { createTaskFinder, createTaskReaders, type InvestigationOrigin, type InvestigationTask, type MaintenanceTask } from "./tasks"

type Failure = RuntimeComponent["lastFailure"]
// How the last tries of something without tasks went, in this process.
export type Health = { lastSuccessAt: Timestamp | null; lastFailure: { at: Timestamp; code: OperationErrorCode } | null; isFailing: boolean }

export type RuntimePorts = {
  status(): Promise<SystemStatus>
  records: Pick<OperationalRecords, "intake" | "conclusions" | "investigation">
  tasks: Record<RuntimeTaskKind, TaskReader>
  findTask: TaskFinder
  details: TaskDetailPorts
  schedule: SchedulePorts
  sources: Pick<Sources, "repositories" | "sync" | "isHalted">
  paidCalls: {
    state(): Promise<PaidCalls>
    pause(change: { by: Id; at: Timestamp; reason: string | null }): Promise<PaidCalls>
    release(change: { by: Id; at: Timestamp }): Promise<PaidCalls>
  }
  // What this process runs. `isHalted` says that a wrong model configuration holds it up.
  investigations: { trigger(): Promise<number>; isHalted(): Promise<boolean> }
  maintenance: { trigger(): void; isHalted(): Promise<boolean> }
  checks: MaintenanceReader
  projection(): Health
  models(): Promise<ModelReadiness>
  policies(): Promise<Pick<RuntimePolicies, "syncEveryMs" | "investigates" | "allowance" | "exploration" | "checksGuidance" | "maintenance">>
  startedAt: Date
  // Null if this process does no work on its own.
  mode: BackgroundWork | null
  log: Log
  now(): Date
}

type RuntimeHandlers = Pick<Handlers<typeof RUNTIME_OPERATIONS>, "getRuntime" | "listTasks" | "getTask" | "getRuntimeDiagnostics" | "pausePaidCalls" | "resumePaidCalls" | "triggerWork">
type Part = Pick<RuntimeComponent, "state" | "reason" | "action">
type Counts = Record<RuntimeTaskState, number>

const READING: Roles = ["provider"]
const CHECKING: Roles = ["dream", null]
const partFor = (reason: "model_key_missing" | "model_rejected", models: ModelReadiness): Part => {
  const found = part(reason)
  return { ...found, action: modelAction(found.action, models) }
}
// What the settings lack for these roles, or null.
function missing(models: ModelReadiness, roles: Roles): Part | null {
  const { isMissing, isHalted } = modelOf(models, roles)
  return isMissing ? partFor("model_key_missing", models) : isHalted ? partFor("model_rejected", models) : null
}

const KINDS = Object.values(RuntimeTaskKind)
const NOTHING = { counts: null, lastSuccessAt: null, lastFailure: null, nextRunAt: null }
const { Pending, Running, Succeeded, Failed } = RuntimeTaskState
// What holds up all that waits, whatever its own time says.
const BLOCKS: ReadonlySet<StatusReason> = new Set<WaitingReason>(["paused", "model_key_missing", "model_rejected", "background_off", "switched_off", "not_run_here"])
const conflict = (message: string) => new ApiError(ApiErrorCode.Conflict, message)
const last = (times: (Timestamp | null)[]) => times.filter(time => time !== null).toSorted().at(-1) ?? null

const lastOf = (failures: Failure[]): Failure => failures.filter(failure => failure !== null).toSorted((a, b) => ((a.at ?? "") < (b.at ?? "") ? 1 : -1))[0] ?? null
const failureIn = (tasks: RuntimeTask[]) => lastOf(tasks.map(({ failure, finishedAt }) => failure && { at: finishedAt, code: failure.code }))
const countIn = (tasks: RuntimeTask[], state: RuntimeTaskState) => tasks.filter(task => task.state === state).length

// The components and the tasks of the server for an Admin. It reads what the owners recorded, and starts work only through
// them. What is private stays out, because nothing here ever asks for it.
export function createRuntimeHandlers(ports: RuntimePorts): RuntimeHandlers {
  const { records, tasks: readers, sources, paidCalls, investigations, maintenance, mode, log, now } = ports
  const detailOf = createTaskDetails(ports.details)

  // One look at everything, so that an answer does not contradict itself.
  async function look() {
    const at = now()
    const [status, paid, intake, policies, models] = await Promise.all([ports.status(), paidCalls.state(), records.intake(at), ports.policies(), ports.models()])
    const isModelReady = missing(models, READING) === null && !sources.isHalted()
    const base = { now: at, isModelReady, limit: Number.MAX_SAFE_INTEGER }
    const checks = await readers.maintenance({ ...base, block: null })
    const checked: Counts = { pending: countIn(checks, Pending), running: countIn(checks, Running), succeeded: countIn(checks, Succeeded), failed: countIn(checks, Failed) }
    const checking = await maintenanceState(checks, checked, models, paid.isPaused, policies)

    const blockOf = (reason: StatusReason) => (paid.isPaused && mode !== null && mode !== "off" ? "paused" : BLOCKS.has(reason) ? (reason as WaitingReason) : null)
    // Documents, pull requests and conclusions are read whatever BACKGROUND_WORK says.
    const readBlock = (reason: StatusReason) => (paid.isPaused && mode !== null ? "paused" : blockOf(reason))
    const blocks: Record<RuntimeTaskKind, WaitingReason | null> = {
      document: readBlock(status.documents.reason),
      pull_request: readBlock(status.pullRequests.reason),
      conclusion: readBlock(status.conclusions.reason),
      // What was started goes on also if new investigations are switched off.
      investigation: status.investigation.reason === "switched_off" ? null : blockOf(status.investigation.reason),
      maintenance: blockOf(checking.reason),
    }
    const { documents, pullRequests } = intake
    const { counts: investigated } = status.investigation
    const settled = ({ waiting, held, running, admitted, empty, failed }: SystemStatus["documents"]["counts"]): Counts => ({ pending: waiting + held, running, succeeded: admitted + empty, failed })
    const counts: Record<RuntimeTaskKind, Counts> = {
      document: settled(documents),
      pull_request: settled(pullRequests),
      conclusion: settled(status.conclusions.counts),
      investigation: { pending: investigated.waiting, running: investigated.running, succeeded: investigated.completed, failed: investigated.failed },
      maintenance: checked,
    }
    const query = (kind: RuntimeTaskKind, limit: number, state?: RuntimeTaskState): TaskQuery => ({ ...base, limit, state, block: blocks[kind] })
    return { at, status, paid, intake, policies, models, isModelReady, checks, checking, counts, query }
  }
  type Look = Awaited<ReturnType<typeof look>>

  // What keeps work that nobody asks for from starting, in the order in which somebody has to deal with it. Null if nothing
  // does.
  function holdOf({ isOn, isPaused, models, roles, isHalted }: { isOn: boolean; isPaused: boolean; models: ModelReadiness; roles: Roles; isHalted: boolean }): Part | null {
    if (mode === "off") return part("background_off")
    if (mode === null) return part("not_run_here")
    if (!isOn) return part("switched_off", null)
    if (isPaused) return part("paused")
    return missing(models, roles) ?? (isHalted ? partFor("model_rejected", models) : null)
  }

  async function maintenanceState(checks: RuntimeTask[], counts: Counts, models: ModelReadiness, isPaused: boolean, { checksGuidance, maintenance: { sample } }: Look["policies"]): Promise<Part> {
    if (counts.running > 0) return part("working")
    const hold = holdOf({ isOn: checksGuidance || sample > 0, isPaused, models, roles: CHECKING, isHalted: await maintenance.isHalted() })
    if (hold) return hold
    if (counts.pending > 0) return part(checks.some(({ state, nextAttemptAt }) => state === Pending && nextAttemptAt === null) ? "queued" : "retry_scheduled")
    const ended = checks.filter(({ finishedAt }) => finishedAt !== null).toSorted((a, b) => (a.finishedAt! < b.finishedAt! ? 1 : -1))
    return part(ended[0]?.state === Failed ? "last_task_failed" : "nothing_left")
  }

  // While nothing runs, a pause or a missing key comes before whatever else is true of a component that needs a model,
  // also if nothing waits.
  function held(own: Part, { paid, models }: Look, roles: Roles, isRunning: boolean): Part {
    if (isRunning || own.reason === "not_run_here" || own.reason === "background_off") return partOf(own)
    if (paid.isPaused) return part("paused")
    return missing(models, roles) ?? partOf(own)
  }
  const partOf = ({ state, reason, action }: Part): Part => ({ state, reason, action })

  async function components(seen: Look): Promise<RuntimeComponent[]> {
    const { at, status, intake, policies, checks, checking, counts, query } = seen
    const [repositories, concluded, investigated] = await Promise.all([sources.repositories(), records.conclusions(at), records.investigation(at)])
    const enabled = repositories.filter(({ archivedAt, enabled }) => archivedAt === null && enabled)
    const isServing = mode !== null
    const unfinished = async (kind: RuntimeTaskKind) => {
      const limit = Number.MAX_SAFE_INTEGER
      return failureIn((await Promise.all([Pending, Running, Failed].map(state => readers[kind](query(kind, limit, state))))).flat())
    }
    const [documents, pullRequests, conclusions, investigation] = await Promise.all([
      unfinished(RuntimeTaskKind.Document),
      unfinished(RuntimeTaskKind.PullRequest),
      unfinished(RuntimeTaskKind.Conclusion),
      unfinished(RuntimeTaskKind.Investigation),
    ])
    const shown = (kind: RuntimeTaskKind) => ({ pending: counts[kind].pending, running: counts[kind].running, failed: counts[kind].failed })
    const working = (kind: RuntimeComponentKind, task: RuntimeTaskKind, own: Part & { until: Timestamp | null }, lastSuccessAt: Timestamp | null, lastFailure: Failure): RuntimeComponent => {
      const present = held(own, seen, task === RuntimeTaskKind.Investigation ? INVESTIGATING : READING, counts[task].running > 0)
      return { kind, ...present, counts: shown(task), lastSuccessAt, lastFailure, nextRunAt: present.reason === own.reason ? own.until : null }
    }
    const projection = ports.projection()
    const memory = partOf(status.database.memory)
    const { sample, everyMs } = policies.maintenance
    const takesSamples = sample > 0 && !["background_off", "not_run_here", "paused", "model_key_missing", "model_rejected"].includes(checking.reason)
    return [
      { kind: RuntimeComponentKind.Api, ...part("serving"), ...NOTHING },
      { kind: RuntimeComponentKind.Database, ...partOf(status.database.core), ...NOTHING },
      {
        kind: RuntimeComponentKind.MemoryProjection,
        ...(memory.reason === "ready" && projection.isFailing ? part("sync_failed") : memory),
        ...NOTHING,
        lastSuccessAt: projection.lastSuccessAt,
        lastFailure: projection.lastFailure,
      },
      {
        kind: RuntimeComponentKind.Collection,
        ...partOf(status.github),
        ...NOTHING,
        lastSuccessAt: last(enabled.map(({ lastSyncedAt }) => lastSyncedAt)),
        lastFailure: lastOf(enabled.map(repository => failureOf(repository, at.toISOString())).map(failure => failure && { at: null, code: failure.code })),
        nextRunAt: isServing ? nextCollection(enabled, at) : null,
      },
      working(RuntimeComponentKind.Documents, RuntimeTaskKind.Document, status.documents, intake.documents.lastSucceededAt, documents),
      working(RuntimeComponentKind.PullRequests, RuntimeTaskKind.PullRequest, status.pullRequests, intake.pullRequests.lastSucceededAt, pullRequests),
      working(RuntimeComponentKind.Conclusions, RuntimeTaskKind.Conclusion, status.conclusions, concluded.lastSucceededAt, conclusions),
      working(RuntimeComponentKind.Investigation, RuntimeTaskKind.Investigation, status.investigation, investigated.lastFinishedAt, investigation),
      // Only what the settings say. Whether there is a candidate shows nowhere.
      { kind: RuntimeComponentKind.Review, ...partOf(status.review), ...NOTHING },
      {
        kind: RuntimeComponentKind.Maintenance,
        ...checking,
        counts: shown(RuntimeTaskKind.Maintenance),
        lastSuccessAt: last(checks.map(({ state, finishedAt }) => (state === Succeeded ? finishedAt : null))),
        lastFailure: failureIn(checks),
        nextRunAt: takesSamples ? nextSampleAt(at, everyMs) : null,
      },
    ]
  }

  async function diagnostics() {
    const { at, status, paid, policies, models } = await look()
    const [repositories, investigated, checks, isInvestigationHalted, isCheckHalted] = await Promise.all([
      sources.repositories(),
      records.investigation(at),
      ports.checks(),
      investigations.isHalted(),
      maintenance.isHalted(),
    ])
    const enabled = repositories.filter(({ archivedAt, enabled }) => archivedAt === null && enabled)
    const hold = (isOn: boolean, roles: Roles, isHalted: boolean) => holdOf({ isOn, isPaused: paid.isPaused, models, roles, isHalted })?.reason ?? null
    const lastCheck = (trigger: "guidance" | "sample") => last(checks.filter(check => check.trigger === trigger).map(({ startedAt }) => startedAt))
    const isServing = mode !== null
    const { checksGuidance, investigates, exploration, maintenance: { sample } } = policies
    const held: Record<ScheduleKind, StatusReason | null> = {
      projection: isServing ? (status.database.memory.reason === "ready" ? null : status.database.memory.reason) : "not_run_here",
      // Reading GitHub costs no model call, so nothing but the repositories themselves holds it up.
      collection: !isServing ? "not_run_here" : enabled.length === 0 ? status.github.reason : null,
      investigation: hold(investigates, INVESTIGATING, isInvestigationHalted) ?? (status.investigation.reason === "allowance_used" ? "allowance_used" : null),
      exploration: hold(investigates && exploration.seeds > 0, INVESTIGATING, isInvestigationHalted),
      guidance: hold(checksGuidance, CHECKING, isCheckHalted),
      sample: hold(sample > 0, CHECKING, isCheckHalted),
    }
    return readDiagnostics(ports.schedule, {
      now: at,
      policies,
      held,
      lastAt: {
        projection: ports.projection().lastSuccessAt,
        collection: last(enabled.map(({ lastSyncedAt }) => lastSyncedAt)),
        investigation: investigated.lastFinishedAt,
        guidance: lastCheck("guidance"),
        sample: lastCheck("sample"),
      },
      nextCollectionAt: nextCollection(enabled, at),
      investigationUntil: status.investigation.until,
    })
  }
  const nextCollection = (enabled: Repository[], at: Date) => enabled.flatMap(repository => nextSyncOf(repository, at.toISOString()) ?? []).toSorted()[0] ?? null

  // What keeps this server from starting paid work, or null.
  async function obstacle(isHalted: boolean, roles: Roles): Promise<string | null> {
    const [models, { isPaused }] = await Promise.all([ports.models(), paidCalls.state()])
    const problem = missing(models, roles)
    if (mode === "off") return "BACKGROUND_WORK is off in this deployment. Whoever runs the server has to change it"
    if (isPaused) return "Paid model calls are paused. Resume them first"
    if (problem?.reason === "model_key_missing") return "The key of the model is missing. Set it first"
    if (isHalted || problem) return "The provider refuses the model configuration. Correct it first. If the account was out of credit, store the key again once it has some"
    return null
  }

  async function syncAll(): Promise<number> {
    const stamp = now().toISOString()
    const ready = (await sources.repositories()).filter(repository => repository.archivedAt === null && repository.enabled && repository.continuousSync && !pauseOf(repository, stamp))
    const asked = await Promise.all(
      ready.map(async ({ repository }) => {
        try {
          await sources.sync(repository)
          return 1
        } catch (error) {
          // Somebody disabled it meanwhile.
          if (error instanceof StateConflict) return 0
          throw error
        }
      }),
    )
    return asked.reduce<number>((sum, count) => sum + count, 0)
  }

  async function start(kind: WorkKind): Promise<number | null> {
    if (mode === null) throw conflict("This server does no work on its own")
    if (kind === WorkKind.Collection) return syncAll()
    const service = kind === WorkKind.Investigation ? investigations : maintenance
    const refusal = await obstacle(await service.isHalted(), kind === WorkKind.Investigation ? INVESTIGATING : CHECKING)
    if (refusal) throw conflict(refusal)
    return (await service.trigger()) ?? null
  }

  return {
    async getRuntime() {
      const seen = await look()
      const { status, paid } = seen
      return { pollSeconds: status.pollSeconds, startedAt: ports.startedAt.toISOString(), backgroundWork: mode ?? "unknown", paidCalls: paid, components: await components(seen) }
    },

    async listTasks({ query: { kind, state, limit, offset } }) {
      const { counts, query } = await look()
      const asked = KINDS.filter(each => kind === undefined || each === kind)
      const sum = (state: RuntimeTaskState) => asked.reduce((total, each) => total + counts[each][state], 0)
      const all = { pending: sum(Pending), running: sum(Running), succeeded: sum(Succeeded), failed: sum(Failed) }
      // Whatever stands on this page is among the last ones of its own kind.
      const found = await Promise.all(asked.map(each => readers[each](query(each, offset + limit, state))))
      const total = state === undefined ? all.pending + all.running + all.succeeded + all.failed : all[state]
      return { items: found.flat().toSorted(lastCreatedFirst).slice(offset, offset + limit), total, limit, offset, counts: all }
    },

    async getTask({ params: { taskId } }) {
      const { models, isModelReady, query } = await look()
      const found = await ports.findTask(taskId, kind => query(kind, 1))
      // The same words for an ID that never was and for one that is private.
      if (!found) throw new ApiError(ApiErrorCode.NotFound, "There is no such task")
      const lacking = missing(models, READING)?.reason
      return detailOf(found, { models, readerProblem: isModelReady ? null : lacking === "model_key_missing" ? "model_key_missing" : "model_rejected" })
    },
    getRuntimeDiagnostics: diagnostics,

    async pausePaidCalls({ principal, body }) {
      const state = await paidCalls.pause({ by: principal.memberId, at: now().toISOString(), reason: body.reason ?? null })
      log("paid_calls_paused")
      return state
    },
    async resumePaidCalls({ principal }) {
      const state = await paidCalls.release({ by: principal.memberId, at: now().toISOString() })
      log("paid_calls_resumed")
      return state
    },

    async triggerWork({ body: { kind } }) {
      const started = await start(kind)
      return { kind, acceptedAt: now().toISOString(), started }
    },
  }
}

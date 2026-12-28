import type { Examples, NamedExamples } from "./examples"
import { toLink } from "./entity"
import type {
  PaidCalls,
  RUNTIME_OPERATIONS,
  RuntimeComponent,
  RuntimeComponentKind,
  RuntimeDiagnostics,
  RuntimeOverview,
  RuntimeSettings,
  RuntimeSettingsValues,
  RuntimeTask,
  RuntimeTaskDetail,
  RuntimeTaskState,
  ScheduleEntry,
  TaskOrigin,
  TaskRecovery,
} from "./runtime"
import { type NextAction, STATUS_REASONS, type StatusReason } from "./status"

const at = (minute: number) => new Date(Date.UTC(2026, 11, 20, 9, minute)).toISOString()

const running: PaidCalls = { isPaused: false, changedAt: null, changedBy: null, reason: null }
const paused: PaidCalls = { isPaused: true, changedAt: at(15), changedBy: "alex", reason: "The bill of this month is higher than planned" }
const resumed: PaidCalls = { isPaused: false, changedAt: at(40), changedBy: "alex", reason: null }

const NO_LINKS = { waitsFor: null, nextAttemptAt: null, failure: null, retry: null, document: null, pullRequest: null, ticketId: null, beliefs: [] }
const PULL_REQUEST = { repository: "acme/billing", number: 7 }
const TASKS: RuntimeTask[] = [
  {
    ...NO_LINKS,
    id: "challenge-3-1",
    kind: "investigation",
    state: "running",
    title: "The mobile gateway accepts request bodies of up to 50 MB.",
    createdAt: at(13),
    finishedAt: null,
    attempts: 1,
    beliefs: [{ belief_id: "belief-mobile" }],
  },
  {
    ...NO_LINKS,
    id: "document/faq.txt/1",
    kind: "document",
    state: "failed",
    title: "faq.txt, version 1",
    createdAt: at(12),
    finishedAt: at(13),
    attempts: 1,
    failure: { code: "malformed_output", message: "The model gave no answer that could be used", retryable: false },
    retry: { operation: "retryDocumentVersion", params: { document: "faq.txt", version: 1 } },
    document: { name: "faq.txt", version: 1 },
  },
  {
    ...NO_LINKS,
    id: "challenge-2-1",
    kind: "investigation",
    state: "succeeded",
    title: "The web gateway refuses request bodies above 20 MB.",
    createdAt: at(12),
    finishedAt: at(14),
    attempts: 1,
    beliefs: [{ belief_id: "belief-gateway" }],
  },
  {
    ...NO_LINKS,
    id: "pull-request/acme/mobile/29",
    kind: "pull_request",
    state: "pending",
    waitsFor: "retry_scheduled",
    title: "Raise the upload limit",
    createdAt: at(8),
    finishedAt: null,
    attempts: 1,
    nextAttemptAt: at(18),
    failure: { code: "unavailable", message: "The model provider is not reachable", retryable: true },
    retry: { operation: "retryPullRequest", params: { owner: "acme", name: "mobile", number: 29 } },
    pullRequest: { repository: "acme/mobile", number: 29 },
  },
  {
    ...NO_LINKS,
    id: "pull-request/acme/billing/7",
    kind: "pull_request",
    state: "failed",
    title: "Import the old invoices",
    createdAt: at(8),
    finishedAt: at(11),
    attempts: 1,
    failure: { code: "unsupported_capability", message: "The pull request is too large to be read", retryable: false },
    retry: { operation: "retryPullRequest", params: { owner: "acme", name: "billing", number: 7 } },
    pullRequest: PULL_REQUEST,
  },
  {
    ...NO_LINKS,
    id: "document/upload-rules.md/1",
    kind: "document",
    state: "succeeded",
    title: "upload-rules.md, version 1",
    createdAt: at(0),
    finishedAt: at(1),
    attempts: 1,
    document: { name: "upload-rules.md", version: 1 },
  },
]

export const countTasks = (tasks: RuntimeTask[]): Record<RuntimeTaskState, number> => {
  const count = (state: RuntimeTaskState) => tasks.filter(task => task.state === state).length
  return { pending: count("pending"), running: count("running"), succeeded: count("succeeded"), failed: count("failed") }
}
const listOf = (items: RuntimeTask[]) => ({ items, total: items.length, limit: 50, offset: 0, counts: countTasks(items) })
// What a pause makes of the same tasks. One that is on its way may finish its call, and then it waits too.
export const pausedTasks = (tasks: RuntimeTask[]): RuntimeTask[] =>
  tasks.map(task => (task.state === "pending" || task.state === "running" ? { ...task, state: "pending", waitsFor: "paused", nextAttemptAt: task.nextAttemptAt ?? task.createdAt } : task))

const action = (code: NextAction["code"], by: NextAction["by"], operation: NextAction["operation"] = null): NextAction => ({ code, by, operation })
const RESUME = action("resume_paid_calls", "admin", "resumePaidCalls")
const STORE_KEY = action("store_model_key", "admin", "setModelCredential")

const ORIGINS: Record<RuntimeTask["kind"], TaskOrigin> = { document: "document_added", pull_request: "pull_request_merged", conclusion: "ticket_resolved", investigation: "new_evidence", maintenance: "sample" }
const WAIT: TaskRecovery = { ...action("wait", "nobody"), params: null }
// The detail of any of these tasks, with one recorded attempt for each that it counts.
export function detailOfTask(task: RuntimeTask): RuntimeTaskDetail {
  const { id, kind, state, waitsFor, title, attempts, createdAt, finishedAt, failure, document, beliefs } = task
  const isRunning = state === "running"
  const retry: TaskRecovery[] = task.retry
    ? [{ ...action(task.retry.operation === "retryDocumentVersion" ? "retry_documents" : task.retry.operation === "retryPullRequest" ? "retry_pull_requests" : "retry_conclusions", "admin", task.retry.operation), params: task.retry.params }]
    : []
  const first: TaskRecovery[] = waitsFor === "paused" ? [{ ...RESUME, params: null }] : waitsFor ? [WAIT] : []
  const endedAt = isRunning ? null : (finishedAt ?? at(17))
  return {
    task,
    origins: [ORIGINS[kind]],
    causes: kind === "investigation" ? ["pull-acme-gateway-412"] : [],
    attempts: {
      items: Array.from({ length: attempts }, (_, index) => ({
        number: index + 1,
        runId: `run-${id}-${index + 1}`,
        startedAt: createdAt,
        endedAt,
        durationMs: endedAt === null ? null : Date.parse(endedAt) - Date.parse(createdAt),
        outcome: isRunning ? ("running" as const) : failure ? ("failed" as const) : ("completed" as const),
        failure: failure && { code: failure.code, retryable: failure.retryable },
      })),
      total: attempts,
    },
    recovery: [...first, ...retry],
    foundBy: task.pullRequest && { id: 12, repository: task.pullRequest.repository, kind: "sync", startedAt: at(10) },
    links: [...(document ? [toLink({ kind: "document", document: document.name }, document.name)] : []), ...beliefs.map(belief => toLink({ kind: "belief", belief }, title))],
  }
}
const [investigated, failedDocument, , retried] = TASKS as [RuntimeTask, RuntimeTask, RuntimeTask, RuntimeTask]

type Change = Partial<RuntimeComponent> & { reason: StatusReason }
const component = (kind: RuntimeComponentKind, { reason, ...rest }: Change): RuntimeComponent => ({
  kind,
  state: STATUS_REASONS[reason],
  action: null,
  counts: null,
  lastSuccessAt: null,
  lastFailure: null,
  nextRunAt: null,
  ...rest,
  reason,
})
const NONE = { pending: 0, running: 0, failed: 0 }

// Everything is done and nothing failed.
const IDLE: Record<RuntimeComponentKind, Change> = {
  api: { reason: "serving" },
  database: { reason: "ready" },
  memory_projection: { reason: "ready", lastSuccessAt: at(16) },
  collection: { reason: "nothing_left", lastSuccessAt: at(12), nextRunAt: at(17) },
  documents: { reason: "nothing_left", counts: NONE, lastSuccessAt: at(1) },
  pull_requests: { reason: "nothing_left", counts: NONE, lastSuccessAt: at(11) },
  conclusions: { reason: "nothing_added", counts: NONE },
  investigation: { reason: "nothing_left", counts: NONE, lastSuccessAt: at(14) },
  review: { reason: "withheld" },
  maintenance: { reason: "nothing_left", counts: NONE, nextRunAt: at(180) },
}
const overview = (changes: Partial<Record<RuntimeComponentKind, Change>>, paidCalls: PaidCalls = running): RuntimeOverview => ({
  pollSeconds: 15,
  startedAt: at(0),
  backgroundWork: "full",
  paidCalls,
  components: Object.entries({ ...IDLE, ...changes }).map(([kind, change]) => component(kind as RuntimeComponentKind, change)),
})

const NEEDS_MODEL = ["documents", "pull_requests", "conclusions", "investigation", "review", "maintenance"] as const
const held = (reason: StatusReason, next: NextAction, from: Partial<Record<RuntimeComponentKind, Change>> = {}) =>
  Object.fromEntries(NEEDS_MODEL.map(kind => [kind, { ...IDLE[kind], ...from[kind], reason, action: next, nextRunAt: null }]))

const FAILED: Partial<Record<RuntimeComponentKind, Change>> = {
  documents: {
    ...IDLE.documents,
    reason: "some_failed",
    action: action("retry_documents", "admin", "retryDocumentVersion"),
    counts: { ...NONE, failed: 1 },
    lastFailure: { at: at(13), code: "malformed_output" },
  },
  pull_requests: {
    ...IDLE.pull_requests,
    reason: "retry_scheduled",
    action: action("wait", "nobody"),
    counts: { ...NONE, pending: 1, failed: 1 },
    lastFailure: { at: at(11), code: "unsupported_capability" },
    nextRunAt: at(18),
  },
}
const present = overview({ ...FAILED, investigation: { ...IDLE.investigation, reason: "working", counts: { ...NONE, running: 1 } } })
const pausedOverview = overview(
  held("paused", RESUME, { ...FAILED, investigation: { ...IDLE.investigation, reason: "paused", counts: { ...NONE, pending: 1 } } }),
  paused,
)

const DEFAULTS: RuntimeSettingsValues = {
  collection: { everyMinutes: 5 },
  investigation: { isEnabled: true, beliefsPerHour: 200, inferredBeliefsPerHour: 80, modelCalls: 10 },
  challenge: { isEnabled: true, modelCalls: 8 },
  exploration: { isEnabled: true, everyHours: 6, beliefs: 5 },
  review: { modelCalls: 6 },
  maintenance: { checksGuidance: true, takesSamples: true, everyHours: 6, beliefs: 5, modelCalls: 4 },
}
const initial: RuntimeSettings = { version: 0, origin: "default", updatedAt: null, updatedBy: null, values: DEFAULTS, defaults: DEFAULTS, backgroundWork: "full", effective: DEFAULTS }
const slower: RuntimeSettingsValues = { ...DEFAULTS, collection: { everyMinutes: 30 }, investigation: { ...DEFAULTS.investigation, beliefsPerHour: 100, inferredBeliefsPerHour: 40 } }
const stored = (version: number, values: RuntimeSettingsValues): RuntimeSettings => ({ ...initial, version, origin: "stored", updatedAt: at(20), updatedBy: "alex", values, effective: values })
const reducedValues: RuntimeSettingsValues = {
  ...slower,
  investigation: { ...slower.investigation, beliefsPerHour: 20, inferredBeliefsPerHour: 5 },
  challenge: { ...slower.challenge, isEnabled: false },
  exploration: { ...slower.exploration, isEnabled: false },
  maintenance: { ...slower.maintenance, takesSamples: false },
}

const every = (kind: ScheduleEntry["kind"], everySeconds: number, rest: Partial<ScheduleEntry> = {}): ScheduleEntry => ({ kind, everySeconds, lastAt: null, nextAt: null, heldBy: null, ...rest })
const SCHEDULE = [
  every("projection", 1, { lastAt: at(16) }),
  every("collection", 300, { lastAt: at(12), nextAt: at(17) }),
  every("investigation", 1, { lastAt: at(14) }),
  every("exploration", 21_600, { lastAt: at(12), nextAt: at(372) }),
  every("guidance", 60),
  every("sample", 21_600, { nextAt: at(180) }),
]
const diagnostics: RuntimeDiagnostics = {
  observedAt: at(16),
  index: { lastCommit: 3, projections: [{ projection: "memory.hybrid", status: "ready", indexedTo: 3, behind: 0 }, { projection: "memory.cluster", status: "ready", indexedTo: 2, behind: 1 }] },
  schedule: SCHEDULE,
  allowance: { from: at(0), until: at(60), beliefs: { limit: 200, started: 4, left: 196 }, inferred: { limit: 80, started: 0, left: 80 } },
  retries: { attempts: 3, firstDelaySeconds: 60 },
}
const pausedDiagnostics: RuntimeDiagnostics = { ...diagnostics, schedule: SCHEDULE.map(entry => (entry.kind === "projection" || entry.kind === "collection" ? entry : { ...entry, nextAt: null, heldBy: "paused" })) }

// A quarter of an hour after the start: one document and one pull request failed, one waits, and an investigation runs.
export const RUNTIME_EXAMPLES: Pick<Examples, keyof typeof RUNTIME_OPERATIONS> = {
  getRuntime: { response: present },
  listTasks: { query: {}, response: listOf(TASKS) },
  getTask: { params: { taskId: retried.id }, response: detailOfTask(retried) },
  getRuntimeDiagnostics: { response: diagnostics },
  pausePaidCalls: { body: { reason: paused.reason! }, response: paused },
  resumePaidCalls: { body: {}, response: resumed },
  triggerWork: { body: { kind: "collection" }, response: { kind: "collection", acceptedAt: at(16), started: 1 } },
  getRuntimeSettings: { response: initial },
  updateRuntimeSettings: { body: { expectedVersion: 0, values: slower }, response: stored(1, slower) },
  resetRuntimeSettings: { body: { expectedVersion: 1 }, response: stored(2, DEFAULTS) },
}

const stale = { conflict: { stale: "Somebody changed these settings meanwhile. Read them again" } }
export const RUNTIME_NAMED: NamedExamples = {
  getRuntime: {
    responses: {
      idle: { summary: "Nothing is left to do", value: overview({}) },
      paused: { summary: "An Admin paused paid calls. Collection goes on", value: pausedOverview },
      unconfigured: { summary: "The key of the model is missing", value: overview(held("model_key_missing", STORE_KEY)) },
      failed: {
        summary: "The last investigation failed, and the search index is out of reach",
        value: overview({
          memory_projection: { reason: "unreachable", action: action("restore_memory_database", "operator"), lastSuccessAt: at(9), lastFailure: { at: at(16), code: "unavailable" } },
          investigation: { reason: "last_task_failed", counts: { ...NONE, failed: 1 }, lastFailure: { at: at(14), code: "budget_exhausted" } },
        }),
      },
    },
  },
  listTasks: {
    responses: {
      paused: { summary: "Everything that is not done waits for the end of the pause", value: listOf(pausedTasks(TASKS)) },
      noTasks: { summary: "Nothing was added yet", value: listOf([]) },
    },
  },
  getTask: {
    responses: {
      paused: { summary: "The same task during a pause. Its attempts and its failure stay as they are", value: detailOfTask(pausedTasks([retried])[0]!) },
      failed: { summary: "A document that nothing but a person tries again", value: detailOfTask(failedDocument) },
      running: { summary: "An investigation that runs", value: detailOfTask(investigated) },
    },
  },
  getRuntimeDiagnostics: {
    responses: {
      paused: { summary: "A pause holds up everything that needs a paid call", value: pausedDiagnostics },
      behind: { summary: "The search index is out of reach", value: { ...diagnostics, index: { lastCommit: 3, projections: [{ projection: "memory.hybrid", status: "not_ready", indexedTo: 0, behind: 3 }] }, schedule: SCHEDULE.map(entry => (entry.kind === "projection" ? { ...entry, heldBy: "unreachable" } : entry)) } },
    },
  },
  triggerWork: {
    failures: {
      conflict: {
        paused: "Paid model calls are paused. Resume them first",
        unconfigured: "The key of the model is missing. Set it first",
        refused: "The provider refuses the model configuration. Correct it first",
        off: "BACKGROUND_WORK is off in this deployment. Whoever runs the server has to change it",
        notRunHere: "This server does no work on its own",
      },
    },
  },
  getRuntimeSettings: {
    responses: { reduced: { summary: "The deployment allows less than what is stored", value: { ...stored(1, slower), backgroundWork: "reduced", effective: reducedValues } } },
  },
  updateRuntimeSettings: { failures: stale },
  resetRuntimeSettings: { failures: stale },
}
export const RUNTIME_FIXTURE = { paused: pausedOverview, pausedDiagnostics }

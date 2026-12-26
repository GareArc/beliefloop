import type { OperationErrorCode, Timestamp } from "../../contracts"
import {
  type Handlers,
  type NextAction,
  type OperationResult,
  type STATUS_OPERATIONS,
  STATUS_REASONS,
  type StatusReason,
  type SystemStatus,
  type WorkCounts,
} from "../../contracts/http"
import { AccessStatus } from "../modules/sources"
import type { BackgroundWork } from "../shared/config"

// Where everything of one kind stands that a Provider reads. `isDue` says that one of the waiting ones can start now.
export type WorkFacts = WorkCounts & {
  isDue: boolean
  // When the first of the waiting ones is tried again.
  nextAttemptAt: Timestamp | null
  // Of the held ones, those whose repository only rests, and when the first of them goes on.
  paused: number
  pausedUntil: Timestamp | null
  // Of the failed ones, those that are worth another try: the newest version of a document, or a pull request of an
  // enabled repository.
  retryable: number
  lastActivityAt: Timestamp | null
}
export type IntakeFacts = { documents: WorkFacts; pullRequests: WorkFacts; documentCount: number; guidanceCount: number }
// One repository that is not archived.
export type RepositoryRecord = {
  enabled: boolean
  access: AccessStatus
  pausedUntil: Timestamp | null
  lastSyncedAt: Timestamp | null
  hasFailed: boolean
  isSyncing: boolean
}
export type BeliefFacts = { active: number; retired: number; lastActivityAt: Timestamp | null }
export type InvestigationFacts = {
  counts: SystemStatus["investigation"]["counts"]
  // Whether a pending task failed because the model configuration is wrong.
  isRejected: boolean
  isDue: boolean
  nextAttemptAt: Timestamp | null
  // Whether commits wait to be looked at, which takes one poll.
  hasNews: boolean
  // When Beliefs go on that wait for the next hour, if the allowance keeps every waiting one back.
  heldUntil: Timestamp | null
  lastFinishedAt: Timestamp | null
  lastFailedAt: Timestamp | null
}
export type ModelCallFacts = { at: Timestamp; failureCode: OperationErrorCode | null }

// Small reads of what is recorded. None of them may see a private candidate, a review or a model call of a review, and none
// goes through all of Trace.
export interface OperationalRecords {
  intake(now: Date): Promise<IntakeFacts>
  repositories(now: Date): Promise<RepositoryRecord[]>
  conclusions(now: Date): Promise<WorkFacts>
  beliefs(): Promise<BeliefFacts>
  investigation(now: Date): Promise<InvestigationFacts>
  lastModelCall(): Promise<ModelCallFacts | null>
  lastPublication(): Promise<Timestamp | null>
}

// What only this process knows. `backgroundWork` is null if it does no work on its own, as in a replay.
export type ProcessFacts = {
  startedAt: Date
  backgroundWork: BackgroundWork | null
  // Names of the variables without which the model cannot be called.
  missingSettings: string[]
  // The present settings, which every process shares.
  hasGitHubToken(): Promise<boolean>
  // Whether the provider refused the configuration to the readers of sources, and of conclusions. They stop until a restart.
  areSourcesHalted(): boolean
  areConclusionsHalted(): boolean
}

export type StatusPorts = {
  records: OperationalRecords
  // The probes behind /readyz.
  probe(): Promise<{ core: { ready: boolean }; memory: { ready: boolean; database: "reachable" | "unreachable" } }>
  process: ProcessFacts
  now(): Date
}

const BUSY_POLL_SECONDS = 3
const QUIET_POLL_SECONDS = 15

const act = (code: NextAction["code"], by: NextAction["by"], operation: NextAction["operation"] = null): NextAction => ({ code, by, operation })
export const ACTIONS = {
  setModelKey: act("set_model_key", "operator"),
  correctModel: act("correct_model_configuration", "operator"),
  turnOnBackgroundWork: act("turn_on_background_work", "operator"),
  restoreMemory: act("restore_memory_database", "operator"),
  setGitHubToken: act("set_github_token", "admin", "updateGitHubSettings"),
  addDocument: act("add_document", "admin", "addDocument"),
  markGuidance: act("mark_guidance", "admin", "setDocument"),
  addRepository: act("add_repository", "admin", "addRepository"),
  enableRepository: act("enable_repository", "admin", "setRepository"),
  checkRepository: act("check_repository", "admin", "checkRepository"),
  backfill: act("collect_earlier_pull_requests", "admin", "backfillRepository"),
  retryDocuments: act("retry_documents", "admin", "retryDocumentVersion"),
  retryPullRequests: act("retry_pull_requests", "admin", "retryPullRequest"),
  retryConclusions: act("retry_conclusions", "member", "retryResolution"),
  wait: act("wait", "nobody"),
} satisfies Record<string, NextAction>

// What helps with a reason, whichever part has it. What depends on the part stands there.
const ACTION_FOR: Partial<Record<StatusReason, NextAction>> = {
  unreachable: ACTIONS.restoreMemory,
  not_prepared: ACTIONS.restoreMemory,
  model_key_missing: ACTIONS.setModelKey,
  model_rejected: ACTIONS.correctModel,
  last_call_failed: ACTIONS.wait,
  background_off: ACTIONS.turnOnBackgroundWork,
  repositories_disabled: ACTIONS.enableRepository,
  access_refused: ACTIONS.checkRepository,
  sync_failed: ACTIONS.wait,
  rate_limited: ACTIONS.wait,
  retry_scheduled: ACTIONS.wait,
  repository_paused: ACTIONS.wait,
  allowance_used: ACTIONS.wait,
}
const part = <const R extends StatusReason>(reason: R, action: NextAction | null = ACTION_FOR[reason] ?? null) => ({ state: STATUS_REASONS[reason], reason, action })

export type RepositoryFacts = SystemStatus["github"]["repositories"]
type Model = { isMissing: boolean; isHalted: boolean }
type WorkActions = { add: NextAction | null; retry: NextAction }

const pauseOf = ({ pausedUntil }: RepositoryRecord, now: Date) => (pausedUntil !== null && pausedUntil > now.toISOString() ? pausedUntil : null)

export function repositoryFacts(all: RepositoryRecord[], now: Date): RepositoryFacts {
  const enabled = all.filter(repository => repository.enabled)
  const count = (matches: (repository: RepositoryRecord) => boolean) => enabled.filter(matches).length
  return {
    total: all.length,
    enabled: enabled.length,
    connected: count(({ access }) => access === AccessStatus.Authorized),
    refused: count(({ access }) => access === AccessStatus.Denied || access === AccessStatus.NotFound),
    paused: count(repository => pauseOf(repository, now) !== null),
    syncing: count(({ isSyncing }) => isSyncing),
  }
}

export const countsOf = ({ waiting, retrying, held, running, admitted, empty, failed }: WorkFacts): WorkCounts => ({ waiting, retrying, held, running, admitted, empty, failed })

function workReason(facts: WorkFacts, { isMissing, isHalted }: Model, isServing: boolean) {
  const { waiting, held, running, admitted, empty, failed, paused, retryable, isDue } = facts
  if (running > 0) return "working"
  if (waiting > 0) {
    if (!isServing) return "not_run_here"
    if (isMissing) return "model_key_missing"
    if (isHalted) return "model_rejected"
    return isDue ? "queued" : "retry_scheduled"
  }
  if (paused > 0) return "repository_paused"
  if (retryable > 0) return "some_failed"
  if (held > 0) return "repositories_disabled"
  return admitted + empty + failed === 0 ? "nothing_added" : "nothing_left"
}

function workStatus(facts: WorkFacts, model: Model, isServing: boolean, { add, retry }: WorkActions) {
  const reason = workReason(facts, model, isServing)
  const until = { retry_scheduled: facts.nextAttemptAt, repository_paused: facts.pausedUntil }[reason as string] ?? null
  const own = { nothing_added: add, some_failed: retry }[reason as string]
  return { ...part(reason, own), until, lastActivityAt: facts.lastActivityAt, counts: countsOf(facts) }
}

function githubStatus(all: RepositoryRecord[], hasToken: boolean, now: Date, isServing: boolean): SystemStatus["github"] {
  const enabled = all.filter(repository => repository.enabled)
  const repositories = repositoryFacts(all, now)
  // A refused repository rests as well, but there it is the refusal that somebody can end.
  const pauses = enabled.flatMap(repository => pauseOf(repository, now) ?? []).toSorted()
  const reason = (() => {
    if (repositories.total === 0) return "nothing_added"
    if (repositories.enabled === 0) return "repositories_disabled"
    if (repositories.syncing > 0) return "working"
    if (repositories.refused > 0) return "access_refused"
    if (repositories.paused > 0) return "rate_limited"
    if (enabled.some(({ hasFailed }) => hasFailed)) return "sync_failed"
    return isServing && enabled.some(({ lastSyncedAt }) => lastSyncedAt === null) ? "sync_due" : "nothing_left"
  })()
  return {
    ...part(reason, reason === "nothing_added" ? ACTIONS.addRepository : undefined),
    until: reason === "rate_limited" || reason === "access_refused" ? (pauses[0] ?? null) : null,
    lastActivityAt: enabled.flatMap(({ lastSyncedAt }) => lastSyncedAt ?? []).toSorted().at(-1) ?? null,
    hasToken,
    repositories,
  }
}

function modelStatus(lastCall: ModelCallFacts | null, { missingSettings, startedAt }: ProcessFacts): SystemStatus["model"] {
  const reason = (() => {
    if (missingSettings.length > 0) return "model_key_missing"
    if (!lastCall) return "never_called"
    if (lastCall.failureCode === null) return "last_call_succeeded"
    if (lastCall.failureCode !== "misconfigured") return "last_call_failed"
    // An operator corrects the configuration with a restart, so an earlier refusal says nothing about the present one.
    return lastCall.at < startedAt.toISOString() ? "not_called_since_restart" : "model_rejected"
  })()
  return {
    ...part(reason),
    isConfigured: missingSettings.length === 0,
    missingSettings,
    lastCall: lastCall && { at: lastCall.at, succeeded: lastCall.failureCode === null, failureCode: lastCall.failureCode },
  }
}

function investigationStatus(facts: InvestigationFacts, model: SystemStatus["model"], mode: BackgroundWork | null): SystemStatus["investigation"] {
  const { counts, isRejected, isDue, nextAttemptAt, hasNews, heldUntil, lastFinishedAt, lastFailedAt } = facts
  const reason = (() => {
    // Also if another process does it, such as a command.
    if (counts.running > 0) return "working"
    if (mode === "off") return "background_off"
    if (mode === null && counts.waiting + counts.waitingBeliefs > 0) return "not_run_here"
    if (!model.isConfigured) return "model_key_missing"
    // A task keeps its failure until its next attempt, also after a restart that corrected the configuration.
    if (isRejected && model.reason === "model_rejected") return "model_rejected"
    if (isDue || (hasNews && mode !== null) || (counts.waitingBeliefs > 0 && heldUntil === null)) return "queued"
    if (counts.waiting > 0) return "retry_scheduled"
    if (counts.waitingBeliefs > 0) return "allowance_used"
    return lastFailedAt !== null && (lastFinishedAt === null || lastFailedAt > lastFinishedAt) ? "last_task_failed" : "nothing_left"
  })()
  const until = { retry_scheduled: nextAttemptAt, allowance_used: heldUntil }[reason as string] ?? null
  return { ...part(reason), until, lastFinishedAt, counts }
}

// Nothing here may depend on a candidate, so this takes only what the settings say and what was published.
function reviewStatus(lastPublishedAt: Timestamp | null, isMissing: boolean, mode: BackgroundWork | null): SystemStatus["review"] {
  const reason = mode === "off" ? "background_off" : isMissing ? "model_key_missing" : "withheld"
  return { ...part(reason), lastPublishedAt }
}

const BACKGROUND_REASONS = { full: "switched_on", reduced: "switched_on", off: "background_off", unknown: "not_run_here" } as const

// What the system does, from what is recorded and from what this process knows about itself. It reads only, starts nothing
// and asks neither a model nor GitHub. Every member gets the same answer.
export function createStatusHandlers({ records, probe, process, now }: StatusPorts): Handlers<typeof STATUS_OPERATIONS> {
  async function read(): Promise<SystemStatus> {
    const at = now()
    const [ready, repositories, intake, conclusions, beliefs, investigated, lastCall, lastPublishedAt, hasGitHubToken] = await Promise.all([
      probe(),
      records.repositories(at),
      records.intake(at),
      records.conclusions(at),
      records.beliefs(),
      records.investigation(at),
      records.lastModelCall(),
      records.lastPublication(),
      process.hasGitHubToken(),
    ])
    const mode = process.backgroundWork
    const isServing = mode !== null
    const isMissing = process.missingSettings.length > 0
    const sourceModel = { isMissing, isHalted: process.areSourcesHalted() }
    const github = githubStatus(repositories, hasGitHubToken, at, isServing)
    const documents = workStatus(intake.documents, sourceModel, isServing, { add: ACTIONS.addDocument, retry: ACTIONS.retryDocuments })
    const pullRequests = workStatus(intake.pullRequests, sourceModel, isServing, { add: null, retry: ACTIONS.retryPullRequests })
    const concluded = workStatus(conclusions, { isMissing, isHalted: process.areConclusionsHalted() }, isServing, { add: null, retry: ACTIONS.retryConclusions })
    const model = modelStatus(lastCall, process)
    const investigation = investigationStatus(investigated, model, mode)
    const isBusy = [github, documents, pullRequests, concluded, investigation].some(({ reason }) => reason === "working" || reason === "queued" || reason === "sync_due")
    const backgroundMode = mode ?? "unknown"
    const { memory } = ready
    return {
      pollSeconds: isBusy ? BUSY_POLL_SECONDS : QUIET_POLL_SECONDS,
      database: {
        core: part(ready.core.ready ? "ready" : "unreachable", null),
        memory: part(memory.ready ? "ready" : memory.database === "unreachable" ? "unreachable" : "not_prepared"),
      },
      model,
      backgroundWork: { ...part(BACKGROUND_REASONS[backgroundMode]), mode: backgroundMode },
      github,
      documents: documents as SystemStatus["documents"],
      pullRequests: pullRequests as SystemStatus["pullRequests"],
      conclusions: concluded as SystemStatus["conclusions"],
      beliefs,
      investigation,
      review: reviewStatus(lastPublishedAt, isMissing, mode),
    }
  }

  // Requests of the same moment share one read, because every open screen polls this.
  let reading: Promise<OperationResult<(typeof STATUS_OPERATIONS)["getStatus"]>> | null = null
  return {
    getStatus: () =>
      (reading ??= read().finally(() => {
        reading = null
      })),
  }
}

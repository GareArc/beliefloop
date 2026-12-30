import type { OperationFailure, Timestamp } from "@beliefloop/contracts"
import {
  Access,
  BackfillState,
  DocumentAction,
  isAllowed,
  PaidCallState,
  type Principal,
  PROCESSING_REASONS,
  ProcessingAction,
  type ProcessingReason,
  type ProcessingStatus,
  REPOSITORY_REASONS,
  RepositoryAction,
  type RepositoryReason,
  type RepositoryStatus,
  type RepositoryView,
  WAITING_FOR_START,
} from "@beliefloop/contracts/http"
import { AccessRefused, AccessStatus, type CollectedPullRequest, DeliveryState, type Processing, type Repository, type Sources } from "../modules/sources"

// What a repository, a pull request or a document version does now, and what a person can do with it. The views and the
// handlers ask the same functions, so an offered action is not refused for a reason that was known.

// What is the same for every record of one answer.
export type Moment = {
  now: Timestamp
  // False if the model key is missing, or if a wrong model configuration ended the deliveries of this process.
  isModelReady: boolean
  // What holds back everything that a model would have to read.
  paidCalls: PaidCallState
}

export type MomentPorts = {
  sources: Pick<Sources, "isHalted">
  // Whether the model that reads pull requests and documents has its key at this moment. True unless it is known to be missing.
  hasModelKey?: boolean | (() => Promise<boolean>)
  // The pause of all paid calls. Without it nothing holds them.
  paidCalls?: () => Promise<{ isPaused: boolean; reason: string | null }>
  now(): Date
}

// The rows of one list share a read.
export function createMoment({ sources, hasModelKey = true, paidCalls = async () => ({ isPaused: false, reason: null }), now }: MomentPorts): () => Promise<Moment> {
  let asking: Promise<Omit<Moment, "now">> | null = null
  async function ask() {
    const [isReady, { isPaused, reason }] = await Promise.all([typeof hasModelKey === "boolean" ? hasModelKey : hasModelKey(), paidCalls()])
    return { isModelReady: isReady && !sources.isHalted(), paidCalls: !isPaused ? PaidCallState.Allowed : reason === WAITING_FOR_START ? PaidCallState.AwaitingStart : PaidCallState.Paused }
  }
  return async () => {
    asking ??= ask().finally(() => {
      asking = null
    })
    return { now: now().toISOString(), ...(await asking) }
  }
}

// Where a pull request comes from. One that a person asked for alone is processed although its repository is disabled, unless it
// was disabled after that.
export type Origin = { repository: Repository; runsWhileDisabled: boolean }
export const originOf = ({ runsWhileDisabled }: Pick<CollectedPullRequest, "runsWhileDisabled">, repository: Repository): Origin => ({ repository, runsWhileDisabled })
export const isHeldBack = ({ repository, runsWhileDisabled }: Origin) => repository.archivedAt !== null || (!repository.enabled && !runsWhileDisabled)

const HELD_BY_PAUSE = { [PaidCallState.Paused]: "paid_calls_paused", [PaidCallState.AwaitingStart]: "awaiting_start" } as const
// What keeps the model from reading anything, or null. A pause comes first, because it also stops a model that is ready.
const holdOf = ({ paidCalls, isModelReady }: Moment) => (paidCalls !== PaidCallState.Allowed ? HELD_BY_PAUSE[paidCalls] : isModelReady ? null : "model_unconfigured")

// Whether its listing is still read: again and again, or until an import of a period is done.
export const isRead = ({ continuousSync, backfill }: Repository) => continuousSync || (backfill !== null && backfill.finishedAt === null)

// A pause that is over stays recorded until the next collection.
export const pauseOf = ({ pausedUntil }: Repository, now: Timestamp) => (pausedUntil !== null && pausedUntil > now ? pausedUntil : null)

export function nextSyncOf(repository: Repository, now: Timestamp): Timestamp | null {
  const { enabled, isCollecting, nextSyncAt } = repository
  const pause = pauseOf(repository, now)
  if (!enabled || isCollecting || !isRead(repository)) return null
  return pause !== null && pause > nextSyncAt ? pause : nextSyncAt
}

const refusalOf = ({ access: { status } }: Repository) =>
  status === AccessStatus.Denied || status === AccessStatus.NotFound ? new AccessRefused(status).toFailure() : null

export const isRefused = (repository: Repository) => refusalOf(repository) !== null

// How the last reading of the listing ended says nothing once nobody reads the listing any more, except while it rests.
const lastFailureOf = (repository: Repository, now: Timestamp) => (isRead(repository) || pauseOf(repository, now) !== null ? repository.failure : null)

// An access check that is refused leaves no failure of its own behind.
export const failureOf = (repository: Repository, now: Timestamp): OperationFailure | null => lastFailureOf(repository, now) ?? refusalOf(repository)

// The listing is read page by page, and what it finds is processed one after another.
export function backfillOf({ backfill, isCollecting }: Repository): RepositoryView["backfill"] {
  if (!backfill) return null
  const { finishedAt, pullRequests } = backfill
  const state = finishedAt === null ? (isCollecting ? BackfillState.Reading : BackfillState.Waiting) : pullRequests.pending > 0 ? BackfillState.Processing : BackfillState.Finished
  return { ...backfill, state }
}

export function repositoryStatus(repository: Repository, moment: Moment): RepositoryStatus {
  const { now } = moment
  const { archivedAt, enabled, isCollecting, pullRequests, runningPullRequests } = repository
  const next = nextSyncOf(repository, now)
  const pause = pauseOf(repository, now)
  const isDue = next !== null && next <= now
  const is = (reason: RepositoryReason, until: Timestamp | null = null) => ({ state: REPOSITORY_REASONS[reason], reason, until })
  if (archivedAt !== null) return is("archived")
  if (!enabled) return is("disabled")
  if (isCollecting) return is("syncing")
  if (refusalOf(repository)) return is("access_refused", isDue ? null : next)
  if (pause) return is("rate_limited", pause)
  if (lastFailureOf(repository, now) && !isDue) return is("sync_failed", next)
  if (runningPullRequests > 0) return is("processing")
  if (pullRequests.pending > 0) return is(holdOf(moment) ?? "processing_queued")
  if (isDue) return is("sync_due")
  if (pullRequests.failed > 0) return is("pull_requests_failed", next)
  if (!isRead(repository)) return is("sync_off")
  return is(pullRequests.admitted + pullRequests.empty > 0 ? "up_to_date" : "nothing_collected", next)
}

// A process that died leaves its claim behind. Once the lease of that claim is over, nobody works on it any more.
const isWorkedOn = ({ isRunning, leaseEnd }: Processing, now: Timestamp) => isRunning && (leaseEnd === undefined || leaseEnd > now)

// `origin` is null for a document version.
export function processingStatus(processing: Processing, origin: Origin | null, moment: Moment): ProcessingStatus {
  const { now } = moment
  const repository = origin?.repository
  const { state, nextAttemptAt } = processing
  const is = (reason: ProcessingReason, until: Timestamp | null = null) => ({ state: PROCESSING_REASONS[reason], reason, until })
  if (state !== DeliveryState.Pending) return is(state)
  if (isWorkedOn(processing, now)) return is("processing")
  if (repository?.archivedAt) return is("archived")
  if (origin && isHeldBack(origin)) return is("disabled")
  const hold = holdOf(moment)
  if (hold) return is(hold)
  const pause = repository && pauseOf(repository, now)
  if (pause) return is(refusalOf(repository) ? "access_refused" : "rate_limited", pause)
  return nextAttemptAt !== null && nextAttemptAt > now ? is("retry_scheduled", nextAttemptAt) : is("queued")
}

const closed = ({ archivedAt }: Repository) => (archivedAt ? "This repository is archived. Restore it first." : null)
const SYNC_IS_OFF = "The continuous sync of this repository is off"
const off = (repository: Repository) => closed(repository) ?? (repository.enabled ? null : "The collection of this repository is disabled")

// Why each action is refused in this state, or null if it is not.
const REFUSALS: Readonly<Record<RepositoryAction, (repository: Repository, moment: Pick<Moment, "now">) => string | null>> = {
  enable: repository => closed(repository) ?? (repository.enabled ? "The collection of this repository is enabled already" : null),
  disable: off,
  enable_sync: repository => closed(repository) ?? (repository.continuousSync ? "The continuous sync of this repository is on already" : null),
  disable_sync: repository => closed(repository) ?? (repository.continuousSync ? null : SYNC_IS_OFF),
  check_access: closed,
  sync(repository, { now }) {
    const pause = pauseOf(repository, now)
    return off(repository) ?? (repository.continuousSync ? null : SYNC_IS_OFF) ?? (pause ? `Nothing of this repository is read before ${pause}. ${failureOf(repository, now)?.message ?? ""}`.trim() : null)
  },
  backfill: off,
  archive: closed,
  restore: ({ archivedAt }) => (archivedAt ? null : "This repository is not archived"),
}
export const repositoryRefusal = (action: RepositoryAction, repository: Repository, moment: Pick<Moment, "now">) => REFUSALS[action](repository, moment)

// One that waits after a failure can be tried at once. One that waits for its first attempt, or runs, needs nothing.
export function retryRefusal(processing: Processing, origin: Origin | null, { now, isModelReady }: Pick<Moment, "now" | "isModelReady">): string | null {
  const { state, failure } = processing
  const refusal = origin && (isHeldBack(origin) ? off(origin.repository) : closed(origin.repository))
  if (refusal) return refusal
  if (!isModelReady) return "Nothing is processed until the model configuration is corrected. It then goes on by itself"
  const canRetry = state === DeliveryState.Failed || (state === DeliveryState.Pending && failure !== null && !isWorkedOn(processing, now))
  return canRetry ? null : "There is nothing to retry"
}

// Every action here changes what is collected, so it takes an Admin.
type Role = Pick<Principal, "role">
export const canManage = (principal: Role) => isAllowed(principal, Access.Admin)
export const repositoryActions = (principal: Role, repository: Repository, moment: Moment): RepositoryAction[] =>
  canManage(principal) ? Object.values(RepositoryAction).filter(action => repositoryRefusal(action, repository, moment) === null) : []
export const retryActions = (principal: Role, processing: Processing, origin: Origin | null, moment: Moment): ProcessingAction[] =>
  canManage(principal) && retryRefusal(processing, origin, moment) === null ? [ProcessingAction.Retry] : []
export const documentActions = (principal: Role): DocumentAction[] => (canManage(principal) ? Object.values(DocumentAction) : [])

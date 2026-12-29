import type { OperationFailure, Timestamp } from "@beliefloop/contracts"
import {
  Access,
  BackfillState,
  DocumentAction,
  isAllowed,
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
} from "@beliefloop/contracts/http"
import { AccessRefused, AccessStatus, DeliveryState, type Processing, type Repository } from "../modules/sources"

// What a repository, a pull request or a document version does now, and what a person can do with it. The views and the
// handlers ask the same functions, so an offered action is not refused for a reason that was known.

// What is the same for every record of one answer.
export type Moment = {
  now: Timestamp
  // False if the model key is missing, or if a wrong model configuration ended the deliveries of this process.
  isModelReady: boolean
}

// A pause that is over stays recorded until the next collection.
export const pauseOf = ({ pausedUntil }: Repository, now: Timestamp) => (pausedUntil !== null && pausedUntil > now ? pausedUntil : null)

export function nextSyncOf(repository: Repository, now: Timestamp): Timestamp | null {
  const { enabled, isCollecting, nextSyncAt } = repository
  const pause = pauseOf(repository, now)
  if (!enabled || isCollecting) return null
  return pause !== null && pause > nextSyncAt ? pause : nextSyncAt
}

const refusalOf = ({ access: { status } }: Repository) =>
  status === AccessStatus.Denied || status === AccessStatus.NotFound ? new AccessRefused(status).toFailure() : null

export const isRefused = (repository: Repository) => refusalOf(repository) !== null

// An access check that is refused leaves no failure of its own behind.
export const failureOf = (repository: Repository): OperationFailure | null => repository.failure ?? refusalOf(repository)

// The listing is read page by page, and what it finds is processed one after another.
export function backfillOf({ backfill, isCollecting }: Repository): RepositoryView["backfill"] {
  if (!backfill) return null
  const { finishedAt, pullRequests } = backfill
  const state = finishedAt === null ? (isCollecting ? BackfillState.Reading : BackfillState.Waiting) : pullRequests.pending > 0 ? BackfillState.Processing : BackfillState.Finished
  return { ...backfill, state }
}

export function repositoryStatus(repository: Repository, { now, isModelReady }: Moment): RepositoryStatus {
  const { archivedAt, enabled, isCollecting, failure, pullRequests, runningPullRequests } = repository
  const next = nextSyncOf(repository, now)
  const pause = pauseOf(repository, now)
  const isDue = next !== null && next <= now
  const is = (reason: RepositoryReason, until: Timestamp | null = null) => ({ state: REPOSITORY_REASONS[reason], reason, until })
  if (archivedAt !== null) return is("archived")
  if (!enabled) return is("disabled")
  if (isCollecting) return is("syncing")
  if (refusalOf(repository)) return is("access_refused", isDue ? null : next)
  if (pause) return is("rate_limited", pause)
  if (failure && !isDue) return is("sync_failed", next)
  if (runningPullRequests > 0) return is("processing")
  if (pullRequests.pending > 0) return is(isModelReady ? "processing_queued" : "model_unconfigured")
  if (isDue) return is("sync_due")
  if (pullRequests.failed > 0) return is("pull_requests_failed", next)
  return is(pullRequests.admitted + pullRequests.empty > 0 ? "up_to_date" : "nothing_collected", next)
}

// A process that died leaves its claim behind. Once the lease of that claim is over, nobody works on it any more.
const isWorkedOn = ({ isRunning, leaseEnd }: Processing, now: Timestamp) => isRunning && (leaseEnd === undefined || leaseEnd > now)

// `repository` is where a pull request comes from, and null for a document version.
export function processingStatus(processing: Processing, repository: Repository | null, { now, isModelReady }: Moment): ProcessingStatus {
  const { state, nextAttemptAt } = processing
  const is = (reason: ProcessingReason, until: Timestamp | null = null) => ({ state: PROCESSING_REASONS[reason], reason, until })
  if (state !== DeliveryState.Pending) return is(state)
  if (isWorkedOn(processing, now)) return is("processing")
  if (repository?.archivedAt) return is("archived")
  if (repository && !repository.enabled) return is("disabled")
  if (!isModelReady) return is("model_unconfigured")
  const pause = repository && pauseOf(repository, now)
  if (pause) return is(refusalOf(repository) ? "access_refused" : "rate_limited", pause)
  return nextAttemptAt !== null && nextAttemptAt > now ? is("retry_scheduled", nextAttemptAt) : is("queued")
}

const closed = ({ archivedAt }: Repository) => (archivedAt ? "This repository is archived. Restore it first." : null)
const off = (repository: Repository) => closed(repository) ?? (repository.enabled ? null : "The collection of this repository is disabled")

// Why each action is refused in this state, or null if it is not.
const REFUSALS: Readonly<Record<RepositoryAction, (repository: Repository, moment: Moment) => string | null>> = {
  enable: repository => closed(repository) ?? (repository.enabled ? "The collection of this repository is enabled already" : null),
  disable: off,
  check_access: closed,
  sync(repository, { now }) {
    const pause = pauseOf(repository, now)
    return off(repository) ?? (pause ? `Nothing of this repository is read before ${pause}. ${failureOf(repository)?.message ?? ""}`.trim() : null)
  },
  backfill: off,
  archive: closed,
  restore: ({ archivedAt }) => (archivedAt ? null : "This repository is not archived"),
}
export const repositoryRefusal = (action: RepositoryAction, repository: Repository, moment: Moment) => REFUSALS[action](repository, moment)

// One that waits after a failure can be tried at once. One that waits for its first attempt, or runs, needs nothing.
export function retryRefusal(processing: Processing, repository: Repository | null, { now, isModelReady }: Moment): string | null {
  const { state, failure } = processing
  const refusal = repository && off(repository)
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
export const retryActions = (principal: Role, processing: Processing, repository: Repository | null, moment: Moment): ProcessingAction[] =>
  canManage(principal) && retryRefusal(processing, repository, moment) === null ? [ProcessingAction.Retry] : []
export const documentActions = (principal: Role): DocumentAction[] => (canManage(principal) ? Object.values(DocumentAction) : [])

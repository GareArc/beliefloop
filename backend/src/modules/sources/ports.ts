import {
  type BeliefRef,
  type Id,
  OperationError,
  OperationErrorCode,
  type OperationFailure,
  type Timestamp,
  type ValueOf,
} from "@beliefloop/contracts"
import type { RankedQuery, RankedRows } from "../../shared/ranked"

// The only branch that is collected.
export const COLLECTED_BRANCH = "main"

// What the last access check of a repository said. It is no switch: `enabled` is what a person chose.
// `not_found` also covers a private repository that the token may not see, because GitHub does not tell them apart.
export const AccessStatus = {
  Unknown: "unknown",
  Authorized: "authorized",
  Denied: "denied",
  NotFound: "not_found",
} as const
export type AccessStatus = ValueOf<typeof AccessStatus>

export type ListedPullRequest = {
  number: number
  title: string
  baseBranch: string
  headRevision: string
  // Null if it was not merged.
  mergedAt: Timestamp | null
  updatedAt: Timestamp
}

// One pull request as GitHub describes it now, in any state.
export type RemotePullRequest = Omit<ListedPullRequest, "updatedAt"> & {
  // In small letters. Another one than was asked for if the repository was renamed or moved.
  repository: string
  state: "open" | "closed" | "merged"
  isDraft: boolean
  // How many files the pull request changes, whatever the diff shows of them.
  changedFiles: number
}
export type PullRequestContent = RemotePullRequest & { diff: string }

// Reads GitHub. Every call rejects with RateLimited or AccessRefused where they apply, and otherwise with an
// OperationError whose message holds neither a credential nor an answer of GitHub.
export interface GitHubReader {
  // Resolves if the pull requests of the repository can be read.
  checkAccess(repository: string, signal?: AbortSignal): Promise<void>
  // One page of all pull requests in any state, the last updated first. The first page is 1. A pull request that is
  // updated meanwhile moves to the front, so a later page can repeat one but never skips one that did not change.
  listPullRequests(repository: string, page: number, signal?: AbortSignal): Promise<{ pullRequests: ListedPullRequest[]; hasNext: boolean }>
  // What GitHub says about one pull request, without its diff.
  describePullRequest(repository: string, number: number, signal?: AbortSignal): Promise<RemotePullRequest>
  // The diff is the one of the revision that is named with it. `unavailable` if the pull request changes with every look.
  readPullRequest(repository: string, number: number, signal?: AbortSignal): Promise<PullRequestContent>
  // Resolves if GitHub knows this token, whichever one the other calls use. It costs nothing of the rate limit.
  checkToken(token: string, signal?: AbortSignal): Promise<TokenLimit>
  // Whom the token belongs to. Rejects with TokenRefused if GitHub does not accept it.
  readAccount(signal?: AbortSignal): Promise<GitHubAccount>
  // One page of what the token was given access to, by name. The first page is 1.
  listRepositories(query: { page: number; limit: number }, signal?: AbortSignal): Promise<RemoteRepositories>
  // What GitHub says about one repository. A public one needs no token.
  readRepository(repository: string, signal?: AbortSignal): Promise<RemoteRepository>
}

// What the scopes of a token open. GitHub names them for a classic token only.
export const TokenReach = { PublicOnly: "public_only", PublicAndPrivate: "public_and_private", Unknown: "unknown" } as const
export type TokenReach = ValueOf<typeof TokenReach>
export type GitHubAccount = { login: string; kind: "user" | "organization" | "bot" | "other"; reach: TokenReach }
// `repository` is in small letters, like every name here.
export type RemoteRepository = { repository: string; defaultBranch: string; visibility: "public" | "private" | "internal"; isArchivedOnGitHub: boolean }
export type RemoteRepositories = { repositories: RemoteRepository[]; hasNext: boolean; reach: TokenReach }

// How many calls an hour the token allows, and how many are left.
export type TokenLimit = { limit: number; remaining: number; resetsAt: Timestamp }

export class RateLimited extends OperationError {
  override name = "RateLimited"

  constructor(readonly resumeAt: Date) {
    super(OperationErrorCode.Unavailable, `The rate limit of GitHub is used up until ${resumeAt.toISOString()}`)
  }
}

export class AccessRefused extends OperationError {
  override name = "AccessRefused"

  constructor(readonly status: typeof AccessStatus.Denied | typeof AccessStatus.NotFound) {
    super(
      OperationErrorCode.Misconfigured,
      status === AccessStatus.Denied
        ? "GitHub denied access. Check the token and its permissions."
        : "GitHub does not know this repository, or the token may not see it.",
    )
  }
}

// GitHub does not accept the token itself, whatever was asked for.
export class TokenRefused extends AccessRefused {
  constructor() {
    super(AccessStatus.Denied)
  }
}

// The present state of the record does not allow what was asked. The message says what to do instead.
export class StateConflict extends OperationError {
  override name = "StateConflict"

  constructor(message: string) {
    super(OperationErrorCode.InvalidInput, message)
  }
}

export class NameTaken extends StateConflict {
  override name = "NameTaken"

  constructor() {
    super("A document with this name and other content exists. Add a version to it instead.")
  }
}

export const DeliveryState = { Pending: "pending", Admitted: "admitted", Empty: "empty", Failed: "failed" } as const
export type DeliveryState = ValueOf<typeof DeliveryState>

// What became of one merged pull request or one document version.
export type Processing = {
  state: DeliveryState
  // Since it was found, added or last retried by a person, with one that runs now.
  attempts: number
  // The operation of the last attempt that asked the Provider, which Trace knows. It names a commit only if `admitted`.
  operationId: Id | null
  // How the last attempt failed. A pending one that failed before is tried again.
  failure: OperationFailure | null
  settledAt: Timestamp | null
  // When a pending one may be tried. Null once it is over and while an attempt has it.
  nextAttemptAt: Timestamp | null
  // Whether an attempt has it now. It stays set, past `leaseEnd`, if the process of that attempt died.
  isRunning: boolean
  // When the lease of that attempt runs out. Only while one has it.
  leaseEnd?: Timestamp
}

// Every filter narrows the history of one repository, and one that is left out does nothing.
export type PullRequestQuery = { state?: DeliveryState; number?: number; limit?: number; offset?: number }

export type PullRequestSubject = { type: "pull_request"; repository: string; number: number; headRevision: string }
export type DocumentSubject = {
  type: "document"
  document: string
  version: number
  mediaType: string
  coverage: string
  text: string
}

export type ClaimedDelivery = {
  id: Id
  claim: Id
  attempts: number
  operationId: Id | null
  failure: OperationFailure | null
  subject: PullRequestSubject | DocumentSubject
}

export type Settlement =
  | { state: typeof DeliveryState.Admitted | typeof DeliveryState.Empty }
  | { state: typeof DeliveryState.Failed; failure: OperationFailure }
  | { state: typeof DeliveryState.Pending; claimableAt: Date; failure: OperationFailure | null; countsAttempt: boolean }

// Walks the listing back to `since`, or to its end if that is null, and takes what was merged in the period. It goes on at
// `nextPage`.
export type Backfill = {
  since: Timestamp | null
  // Only what was merged up to then. Without it, up to the present.
  until?: Timestamp | null
  startedAt: Timestamp
  nextPage: number | null
  // Every pull request that was last updated after this time has been looked at.
  reachedBackTo: Timestamp | null
  finishedAt: Timestamp | null
}

export type ClaimedCollection = {
  repository: string
  claim: Id
  // Without it only the backfill is read, and the end of the last sync stays where it is.
  continuousSync: boolean
  // Only what was merged from this time on is collected.
  collectFrom: Timestamp
  // The listing was read completely back from this time of the last update.
  syncedTo: Timestamp
  backfill: Backfill | null
}

export type CollectionEnd = {
  at: Date
  // Whether everything that was due was read.
  completed: boolean
  nextSyncAt: Date
  access?: AccessStatus
  // Nothing of the repository is read before.
  pausedUntil: Date | null
  failure: OperationFailure | null
}

// One reading of the listing: what changed since the last one, or a backfill, which follows it. It is stored when it begins,
// as cut off, and only the last page that had to be read makes a success of it. So a process that dies leaves no success.
export type SyncRecord = {
  id: number
  repository: string
  kind: "sync" | "backfill"
  startedAt: Timestamp
  // When it was over, or last known to be at work.
  endedAt: Timestamp
  // How many merged pull requests were new.
  found: number
  // Null if it came to its end.
  failure: OperationFailure | null
  // The last merged ones that it found, not all of them.
  pullRequests: number[]
}
// The failure of a reading that nobody ended.
export const CUT_OFF = new OperationError(OperationErrorCode.Cancelled, "It was cut off before its end").toFailure()

export type PullRequestCounts = Record<DeliveryState, number>

export type Repository = {
  repository: string
  branch: typeof COLLECTED_BRANCH
  enabled: boolean
  // Whether it is read again and again for what is merged from now on.
  continuousSync: boolean
  // Null while it is shown. An archived one is disabled, and everything that it brought in stays.
  archivedAt: Timestamp | null
  access: { status: AccessStatus; checkedAt: Timestamp | null }
  collectFrom: Timestamp
  lastSyncedAt: Timestamp | null
  // Whether a collection has it now. Like `isRunning`, it outlasts a process that died until the lease runs out.
  isCollecting: boolean
  // While it is collected, when the lease of that collection runs out.
  nextSyncAt: Timestamp
  pausedUntil: Timestamp | null
  // Why the last collection ended early.
  failure: OperationFailure | null
  pullRequests: PullRequestCounts
  // How many of the pending ones an attempt has now.
  runningPullRequests: number
  // The counts are the known pull requests that were merged in the period that the backfill covers.
  backfill: (Omit<Backfill, "nextPage" | "until"> & { until: Timestamp | null; pullRequests: PullRequestCounts }) | null
}

export type CollectedPullRequest = {
  repository: string
  number: number
  title: string
  headRevision: string
  mergedAt: Timestamp
  foundAt: Timestamp
  // When a person asked for this one alone, for the first time.
  requestedAt: Timestamp | null
  // Whether somebody asked for it since its repository was last disabled or archived. A disabled one does not hold it then.
  runsWhileDisabled: boolean
  processing: Processing
}

// The present result of one delivery that is over. Trying it again takes it back until it settles anew under the same ID.
export type SettledDelivery = {
  id: Id
  settledAt: Timestamp
  state: Exclude<DeliveryState, typeof DeliveryState.Pending>
  operationId: Id | null
  subject: { repository: string; number: number; title: string } | VersionKey
}

export const DocumentFormat = { Markdown: "markdown", Text: "text" } as const
export type DocumentFormat = ValueOf<typeof DocumentFormat>

// What a version captures. It never changes.
export type DocumentContent = {
  format: DocumentFormat
  mediaType: string
  text: string
  contentHash: string
  lines: number
  bytes: number
  // Says what the text leaves out, in the words that its Source carries.
  coverage: string
}

type Fingerprint = Pick<DocumentContent, "contentHash" | "format">
export const isSameContent = (a: Fingerprint, b: Fingerprint) => a.contentHash === b.contentHash && a.format === b.format

export type DocumentVersion = Omit<DocumentContent, "text"> & {
  document: string
  version: number
  addedAt: Timestamp
  processing: Processing
  // When the future Dream acknowledged its maintenance.
  maintainedAt: Timestamp | null
}

export type Document = {
  // Its identity in the one shared Space.
  name: string
  // Team guidance. A setting of the document, never of a Belief.
  guidance: boolean
  addedAt: Timestamp
  // The newest first.
  versions: DocumentVersion[]
}

export type AddedVersion = { document: string; version: number; created: boolean }
export type VersionKey = { document: string; version: number }

// What was merged in a period. Null has no limit.
export type Period = { since: Timestamp | null; until: Timestamp | null }

// Durable state of the module. Everything that a claim guards does nothing once the claim is lost.
export interface IntakeStore {
  // Everything that a person asked for is stored in one step and begins at one moment: all of it or nothing. One that is there
  // keeps what it has and gets the scope in addition, as `setContinuousSync` and `requestBackfill` say. False if it is
  // archived, or disabled and asked for a period.
  addRepository(repository: string, scope: { continuousSync: boolean; history: Period | null }, now: Date): Promise<{ isNew: boolean } | "busy" | false>
  // Disabling ends a running collection, and holds what is not claimed yet, also what a person asked for before. These four are false for an unknown repository, and the state can refuse them:
  // an archived one cannot be enabled, a disabled one is not synced or backfilled, and one without a continuous sync is not
  // synced.
  setEnabled(repository: string, enabled: boolean, now: Date): Promise<boolean>
  // Archiving also disables, with the same effect. Restoring leaves it disabled. The time of the first archiving stays.
  setArchived(repository: string, archived: boolean, now: Date): Promise<boolean>
  // Switched on, it starts anew: what was merged before is left to a backfill. Again, it changes nothing. Switched off, it
  // ends a running collection, and an unfinished backfill goes on up to the time at which it was asked for.
  setContinuousSync(repository: string, continuous: boolean, now: Date): Promise<boolean>
  // Lets the next poll collect. Neither passes a pause.
  requestSync(repository: string, now: Date): Promise<boolean>
  // Ends a running collection so that it starts again, and lets a continuous sync reach back over a period that ends now. An
  // unfinished backfill becomes one over both periods, so that none of either is left out. If the two do not touch, this
  // would take in what nobody asked for: then it changes nothing and answers `busy`.
  requestBackfill(repository: string, period: Period, now: Date): Promise<boolean | "busy">
  // How often each repository has been disabled or archived so far, 0 for one that is not known. Whoever imports reads it before
  // anything else, and hands it over with the import. If it differs by then, the repository was held in between, whatever its
  // state is now. That is the later decision, so the import gives no permission to run.
  timesHeld(): Promise<(repository: string) => number>
  // Stores one pull request that a person asked for, with its repository if that is not there, which then has no continuous
  // sync. Neither a cursor nor anything else of a known repository changes. A known pull request keeps its state. It is
  // processed also while its repository is disabled, until somebody disables it again. False if the repository is
  // archived.
  importPullRequest(repository: string, pullRequest: Pick<ListedPullRequest, "number" | "title" | "headRevision"> & { mergedAt: Timestamp }, timesHeld: number, now: Date): Promise<{ isNew: boolean } | false>
  // The same for a known one. False if there is none or its repository is archived.
  requestPullRequest(repository: string, number: number, timesHeld: number, now: Date): Promise<boolean>
  // Records an access check that gave an answer, and ends a pause if access is authorized.
  recordAccess(repository: string, status: AccessStatus, now: Date): Promise<void>
  // GitHub showed a pull request. That ends a refusal of a repository whose listing nobody reads, because no collection does.
  recordRead(repository: string, now: Date): Promise<void>
  // Another token applies. Forgets every refusal and pause, because they may say nothing about it, ends the collections
  // that began with the earlier one, and makes the enabled repositories due.
  forgetRefusals(now: Date): Promise<void>
  pause(repository: string, pause: { until: Date; access?: AccessStatus; failure: OperationFailure; now: Date }): Promise<void>
  repositories(): Promise<Repository[]>
  pullRequests(repository: string, query?: PullRequestQuery): Promise<CollectedPullRequest[]>

  // Lets no enabled repository wait longer than until `latest` for its next sync, unless GitHub made it rest.
  hastenSync(latest: Date): Promise<void>
  // Claims one enabled repository whose collection is due.
  claimCollection(times: { now: Date; leaseEnd: Date }): Promise<ClaimedCollection | null>
  // Stores what one page showed together with how far the collection came, and extends the lease. A known pull request
  // stays as it is. Returns how many are new, or null if the claim is lost.
  recordPage(
    owner: Pick<ClaimedCollection, "repository" | "claim">,
    page: {
      merged: { number: number; title: string; headRevision: string; mergedAt: Timestamp }[]
      syncedTo?: Timestamp
      backfill?: Backfill
      now: Date
      leaseEnd: Date
    },
  ): Promise<number | null>
  // Without a failure and not completed, it was stopped.
  endCollection(owner: Pick<ClaimedCollection, "repository" | "claim">, end: CollectionEnd): Promise<boolean>

  // The readings of a repository that are still kept, the last begun first.
  syncs(repository: string, page: { limit: number; offset: number }): Promise<{ items: SyncRecord[]; total: number }>
  // The reading that found this pull request. Null if it is no longer kept.
  syncThatFound(repository: string, number: number): Promise<Omit<SyncRecord, "pullRequests"> | null>

  // Claims one pending delivery, documents first. Pull requests of a paused repository wait, and those of a disabled one
  // unless a person asked for them alone.
  claimDelivery(times: { now: Date; leaseEnd: Date }): Promise<ClaimedDelivery | null>
  // Names the operation before the Provider is asked, so that a later attempt can find its commit.
  beginDelivery(owner: Pick<ClaimedDelivery, "id" | "claim">, operationId: Id): Promise<boolean>
  renewDelivery(owner: Pick<ClaimedDelivery, "id" | "claim">, leaseEnd: Date): Promise<boolean>
  // Records a failure for good in the same transaction, so that a retry cannot erase that it happened.
  settleDelivery(owner: Pick<ClaimedDelivery, "id" | "claim">, settlement: Settlement, now: Date): Promise<boolean>
  // Tries a failed or waiting delivery again now, with a new set of attempts. False if there is nothing to retry.
  retryDelivery(id: Id, now: Date): Promise<boolean>
  countPending(): Promise<number>
  // The last settled first. Those of the same moment stand in descending order of their ID.
  settled(limit: number): Promise<SettledDelivery[]>
  countSettled(): Promise<number>

  // Null if the name is taken.
  createDocument(name: string, guidance: boolean, content: DocumentContent, now: Date): Promise<AddedVersion | null>
  // The newest version, if it has the same content. Null if there is no such document.
  addVersion(name: string, content: DocumentContent, now: Date): Promise<AddedVersion | null>
  setGuidance(name: string, guidance: boolean): Promise<boolean>
  documents(name?: string): Promise<Document[]>
  searchDocuments(query: DocumentSearch): Promise<RankedRows>
  linesOf(documents: string[], words: string[]): Promise<Map<string, string>>
  versionText(key: VersionKey): Promise<string | null>
  // Admitted versions of present guidance documents that nobody acknowledged, the oldest first.
  unmaintained(): Promise<(VersionKey & { operationId: Id })[]>
  // Does not ask for the present guidance setting, because the check may have run before a person changed it. False if
  // there is no such admitted version or it was acknowledged before.
  acknowledge(key: VersionKey, now: Date): Promise<boolean>
}

// For a list that mixes documents with other records. The title is the name, and the newest version is searched too. The
// time is when the document was added.
export type DocumentSearch = RankedQuery & { from?: Timestamp; to?: Timestamp }

// The published findings whose evidence cites any of these Beliefs, as Ticket IDs. M6 answers this.
export interface FindingLookup {
  citing(evidence: { beliefs: BeliefRef[] }): Promise<Id[]>
}

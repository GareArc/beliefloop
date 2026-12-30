import { z } from "zod"
import { OperationErrorCode } from "../failure"
import { Id, Text, Timestamp, type ValueOf } from "../primitives"
import { Access } from "./access"
import { ApiErrorCode, HttpMethod, operation, pageOf, pageQuery, queryNumber } from "./operation"
import { SecretState } from "./settings"

// What an Admin can find out about GitHub before and after a repository is added. Owner: M2. Three of these operations ask
// GitHub while the caller waits, in bounded time, and change nothing. The credential is never part of an answer.

const Count = z.int().nonnegative()
const Repository = Text.describe("<owner>/<name> in small letters, as this server keeps it")

// - available: GitHub answered.
// - credential_missing: no token is stored. GitHub was not asked.
// - credential_unreadable: the stored token cannot be read with the present encryption key. GitHub was not asked.
// - credential_refused: GitHub does not accept the token.
// - insufficient_permission: GitHub knows the token and does not allow it this.
// - not_found: GitHub does not know the repository, or the token may not see it. GitHub does not tell which.
// - rate_limited: until `retryAt`.
// - no_answer: GitHub was not reached or answered otherwise.
export const GitHubAnswerReason = {
  Available: "available",
  CredentialMissing: "credential_missing",
  CredentialUnreadable: "credential_unreadable",
  CredentialRefused: "credential_refused",
  InsufficientPermission: "insufficient_permission",
  NotFound: "not_found",
  RateLimited: "rate_limited",
  NoAnswer: "no_answer",
} as const
export type GitHubAnswerReason = ValueOf<typeof GitHubAnswerReason>
export const GITHUB_ANSWER_MEANINGS: Record<GitHubAnswerReason, string> = {
  available: "GitHub answered. Whether the pull requests of a repository can be read says its own access check.",
  credential_missing: "No token is stored, so there is no account whose repositories could be listed. A public repository can be added by its name.",
  credential_unreadable: "The stored token cannot be read with the present SETTINGS_ENCRYPTION_KEY. Replace it.",
  credential_refused: "GitHub does not accept the token. It can be wrong, revoked or over. Replace it.",
  insufficient_permission: "GitHub knows the token and does not allow it this. Check its permissions. A repository can still be added by its name.",
  not_found: "GitHub does not know this repository, or the token may not see it.",
  rate_limited: "The rate limit of GitHub is used up until the given time.",
  no_answer: "GitHub gave no usable answer in time. Try again later.",
}

const answered = {
  askedAt: Timestamp,
  reason: z.enum(GitHubAnswerReason).describe("Whether GitHub answered, and otherwise why there is nothing to show"),
  meaning: Text.describe("The reason in the words of this server. Never those of GitHub"),
  retryAt: Timestamp.nullable().describe("When it is worth asking again. Only for `rate_limited`"),
}

// GitHub names the scopes of a classic token only.
export const GitHubReach = { PublicOnly: "public_only", PublicAndPrivate: "public_and_private", Unknown: "unknown" } as const
export type GitHubReach = ValueOf<typeof GitHubReach>
const Reach = z.enum(GitHubReach).nullable().describe("What kind of repositories the token can open by its scopes. `unknown`: GitHub does not say it for this kind of token. Null unless GitHub answered")

export const GitHubConnection = z.strictObject({
  ...answered,
  credential: SecretState,
  account: z
    .strictObject({ login: Text, kind: z.enum(["user", "organization", "bot", "other"]), url: Text })
    .nullable()
    .describe("The account that the token belongs to. Null unless GitHub answered"),
  reach: Reach,
})
export type GitHubConnection = z.infer<typeof GitHubConnection>

const visibility = z.enum(["public", "private", "internal"])
const Subscription = z
  .strictObject({ enabled: z.boolean(), continuousSync: z.boolean(), archivedAt: Timestamp.nullable() })
  .nullable()
export const VisibleRepositoryView = z.strictObject({
  repository: Repository,
  url: Text,
  defaultBranch: Text,
  visibility,
  isArchivedOnGitHub: z.boolean(),
  subscription: Subscription.describe("How it stands here. Null if it was not added. An archived one has to be restored, not added"),
})
export type VisibleRepositoryView = z.infer<typeof VisibleRepositoryView>

export const VisibleRepositories = z.strictObject({
  ...answered,
  reach: Reach,
  items: z.array(VisibleRepositoryView).describe("Empty unless `reason` is `available`"),
  page: z.int().positive(),
  limit: z.int().positive(),
  hasNext: z.boolean().describe("Whether there is another page. GitHub does not say how many there are in all"),
})
export type VisibleRepositories = z.infer<typeof VisibleRepositories>

export const RepositoryInspection = z.strictObject({
  ...answered,
  repository: Repository,
  collectedBranch: Text.describe("Only pull requests into this branch are collected"),
  remote: z.strictObject({ defaultBranch: Text, visibility, isArchivedOnGitHub: z.boolean() }).nullable().describe("What GitHub says about it now. Null unless it answered"),
  subscription: Subscription.describe("How it stands here. Null if it was not added"),
  collectsDefaultBranch: z.boolean().nullable().describe("False if the default branch has another name than the collected one, which often explains why nothing is found. Null unless GitHub answered"),
})
export type RepositoryInspection = z.infer<typeof RepositoryInspection>

export const SyncKind = { Sync: "sync", Backfill: "backfill" } as const
export type SyncKind = ValueOf<typeof SyncKind>
export const SyncOutcome = { Running: "running", Completed: "completed", Failed: "failed", Interrupted: "interrupted" } as const
export type SyncOutcome = ValueOf<typeof SyncOutcome>

// Of each kind and repository the last readings are kept, and each names its last pull requests.
export const SYNC_HISTORY = { keptSyncs: 100, shownPullRequests: 20 } as const
const SyncNumber = z.int().positive()
export const SyncReference = z.strictObject({ id: SyncNumber, repository: Repository, kind: z.enum(SyncKind), startedAt: Timestamp })
export type SyncReference = z.infer<typeof SyncReference>

export const SyncAttempt = z.strictObject({
  id: SyncNumber,
  kind: z.enum(SyncKind).describe("`sync`: what changed since the last one. `backfill`: what an Admin asked for. It follows a sync and goes on where the last one stopped"),
  outcome: z
    .enum(SyncOutcome)
    .describe("`completed` only if the listing was read to where it had to be read. `interrupted`: a restart, a crash or a change of the repository or the token cut it off. The next one reads what is missing"),
  startedAt: Timestamp,
  endedAt: Timestamp.nullable().describe("Null while it runs. Of an interrupted one, when it was last known to be at work"),
  durationMs: Count.nullable(),
  found: Count.describe("How many merged pull requests were new. What it found before it failed stays"),
  failure: z.strictObject({ code: z.enum(OperationErrorCode), message: Text, retryable: z.boolean() }).nullable().describe("Only of a failed one. Never what GitHub answered"),
  pullRequests: z
    .array(z.strictObject({ number: z.int().positive(), taskId: Id.describe("For `getTask`, which only an Admin can ask") }))
    .max(SYNC_HISTORY.shownPullRequests)
    .describe(`The last merged ones among those that it found, at most ${SYNC_HISTORY.shownPullRequests}`),
})
export type SyncAttempt = z.infer<typeof SyncAttempt>

// What GitHub shows to the stored token is administration, like the token itself. The history says no more than a member sees
// of the repository anyway.
const SETTINGS = "/api/settings/github"
const repositoryPath = { owner: z.string().regex(/^[\w.-]+$/), name: z.string().regex(/^[\w.-]+$/) }

export const GITHUB_DIAGNOSTICS_OPERATIONS = {
  getGitHubConnection: operation({ method: HttpMethod.Get, path: `${SETTINGS}/connection`, access: Access.Admin, summary: "Asks GitHub now whose token is stored and what it reaches. A refusal is an answer, in `reason`", response: GitHubConnection }),
  discoverRepositories: operation({
    method: HttpMethod.Get,
    path: `${SETTINGS}/repositories`,
    access: Access.Admin,
    summary: "Asks GitHub now for the repositories of the stored token, page by page, and says which ones were added already. If they cannot be listed, `reason` says why. It adds nothing",
    query: { page: queryNumber(z.int().min(1).max(10_000)).default(1), limit: queryNumber(z.int().min(1).max(100)).default(50) },
    response: VisibleRepositories,
  }),
  inspectRepository: operation({
    method: HttpMethod.Get,
    path: `${SETTINGS}/repositories/:owner/:name`,
    access: Access.Admin,
    errors: [ApiErrorCode.Conflict],
    summary: "Asks GitHub now for the default branch and the visibility of a repository, and whether its pull requests can be read, also before it is added. Public ones need no token. It changes nothing, and `checkRepository` is what records the access. `conflict` if it is archived here",
    params: repositoryPath,
    response: RepositoryInspection,
  }),
  listRepositorySyncs: operation({
    method: HttpMethod.Get,
    path: "/api/integrations/github/repositories/:owner/:name/syncs",
    access: Access.Member,
    summary: `The last readings of the listing of one repository, the last first, with what each found or why it failed. At most ${SYNC_HISTORY.keptSyncs} of each kind are kept. Disabling, archiving and retries leave them as they are. When the next one is due says \`getRepository\``,
    params: repositoryPath,
    query: pageQuery,
    response: pageOf(SyncAttempt),
  }),
}

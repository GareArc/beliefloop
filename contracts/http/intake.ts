import { z } from "zod"
import { BeliefRef } from "../cognition/belief"
import { SourceRef } from "../cognition/source"
import { OperationFailure } from "../failure"
import { ContentHash, Id, Text, Timestamp, type ValueOf } from "../primitives"
import { Access } from "./access"
import { ApiErrorCode, HttpMethod, operation, pageOf, pageQuery, queryFlag, queryNumber } from "./operation"
import { SecretState } from "./settings"
import { OperationalState } from "./status"

// Built-in data sources: merged pull requests of GitHub and documents. Owner: M2 behind the intake service. The texts of
// `describe` are part of the OpenAPI document.
//
// What is collected
// - Only pull requests that were merged into `main`. Open ones, drafts, other branches and plain commits are never taken in.
// - A person says what: a period that is over, once (`backfill`), what is merged from now on (`continuousSync`), both, or one
//   pull request by its address. None of them starts another one, and nothing outside of what was asked for is taken in.
// - A pull request is delivered once, whatever is added, synced, backfilled, disabled or archived again.
// - A repository is a subscription under its GitHub name, in lower case. There is no operation that points it at another
//   one: add the other repository and disable or archive this one, whose history stays under its own name.
// - Nothing is ever deleted. Archiving hides a repository, and every record of it opens at its direct address.

const Count = z.int().nonnegative()
const Repository = z.string().regex(/^[\w.-]+\/[\w.-]+$/, "must be <owner>/<name>")

// Why an integration can or cannot be used now. The first that applies.
export const INTEGRATION_REASONS = {
  credential_unreadable: OperationalState.Unconfigured,
  access_refused: OperationalState.Degraded,
  nothing_added: OperationalState.Idle,
  available: OperationalState.Idle,
} as const satisfies Record<string, OperationalState>
export type IntegrationReason = keyof typeof INTEGRATION_REASONS

export const IntegrationId = { GitHub: "github", Documents: "documents" } as const
export type IntegrationId = ValueOf<typeof IntegrationId>
export const IntegrationView = z.strictObject({
  id: z.enum(IntegrationId),
  isConfigured: z.boolean().describe("Whether at least one repository that is not archived, or one document, was added"),
  credential: SecretState.nullable().describe("Null if the integration needs none. It does not say that the credential works"),
  worksWithoutCredential: z.boolean().describe("Whether it does something useful without one. `note` says what is missing then"),
  state: z.enum(OperationalState),
  reason: z
    .enum(Object.keys(INTEGRATION_REASONS) as [IntegrationReason, ...IntegrationReason[]])
    .describe("`credential_unreadable`: it was stored under another encryption key and has to be replaced. `access_refused`: at least one enabled repository is refused. `available` does not say that the model is configured, which is what `GET /api/status` says"),
  note: Text.nullable().describe("What does not work now and what helps, in the words of this server. Null if there is nothing to say"),
})
export type IntegrationView = z.infer<typeof IntegrationView>

// What this build does. A screen offers a control only if it is supported here.
export const IntakeCapabilities = z.strictObject({
  github: z.strictObject({
    branch: Text,
    mergedPullRequests: z.boolean(),
    scheduledSync: z.boolean(),
    manualSync: z.boolean(),
    backfill: z.boolean(),
    retry: z.boolean(),
    singlePullRequests: z.boolean().describe("Whether one pull request can be imported by its address, without collecting its repository"),
    openPullRequests: z.boolean(),
    draftPullRequests: z.boolean(),
    otherBranches: z.boolean(),
    relevanceFilter: z.boolean(),
    webhooks: z.boolean(),
    syncEverySeconds: Count,
    // Whether the server has a token for private repositories. The token itself never leaves it.
    hasToken: z.boolean(),
  }),
  documents: z.strictObject({
    formats: z.array(z.strictObject({ format: z.enum(["markdown", "text"]), mediaType: Text, extensions: z.array(Text) })),
    encoding: Text,
    maxBytes: Count,
    maxBeliefsPerVersion: Count,
    locators: z.literal("lines"),
  }),
  integrations: z.array(IntegrationView).describe("Every built-in integration, with whether it is set up and what it lacks"),
})
export type IntakeCapabilities = z.infer<typeof IntakeCapabilities>

// What the server does with a record: the shared vocabulary, and the one reason behind it. Each reason belongs to exactly
// one state, so a screen that knows only the state is right too.
const statusOf = <const R extends string>(reasons: Readonly<Record<R, OperationalState>>, meaning: string) =>
  z
    .strictObject({
      state: z.enum(OperationalState),
      reason: z.enum(Object.keys(reasons) as [R, ...R[]]),
      until: Timestamp.nullable().describe("When the server goes on by itself. Null if it works now, if it waits for its turn, if nothing is left to do or if a person has to act first"),
    })
    .describe(meaning)

// In the order in which one hides the next.
export const REPOSITORY_REASONS = {
  archived: OperationalState.Disabled,
  disabled: OperationalState.Disabled,
  syncing: OperationalState.Running,
  access_refused: OperationalState.Unconfigured,
  rate_limited: OperationalState.Waiting,
  sync_failed: OperationalState.Failed,
  processing: OperationalState.Running,
  paid_calls_paused: OperationalState.Paused,
  awaiting_start: OperationalState.Paused,
  model_unconfigured: OperationalState.Unconfigured,
  processing_queued: OperationalState.Waiting,
  sync_due: OperationalState.Waiting,
  pull_requests_failed: OperationalState.Degraded,
  sync_off: OperationalState.Idle,
  nothing_collected: OperationalState.Idle,
  up_to_date: OperationalState.Idle,
} as const satisfies Record<string, OperationalState>
export type RepositoryReason = keyof typeof REPOSITORY_REASONS
export const RepositoryStatus = statusOf(
  REPOSITORY_REASONS,
  [
    "What happens with the repository now. The first of these reasons that applies:",
    "`archived` or `disabled` by a person;",
    "`syncing`: GitHub is being read;",
    "`access_refused`: GitHub does not know the repository or denies access, see `failure`. The server tries again `until`, and an access check ends the wait;",
    "`rate_limited` by GitHub `until`;",
    "`sync_failed`: the last sync failed otherwise and is repeated `until`;",
    "`processing`: a found pull request is being read;",
    "`paid_calls_paused`: pull requests wait until an Admin resumes paid model calls;",
    "`awaiting_start`: pull requests wait because no Admin has started paid model calls since the first model was set up;",
    "`model_unconfigured`: pull requests wait until an operator corrects the model configuration;",
    "`processing_queued`: pull requests wait for their turn or for a retry;",
    "`sync_due`: the next sync starts within seconds;",
    "`pull_requests_failed`, the state `degraded`: the repository is read as usual and the next sync is `until`, but some pull requests failed. `pullRequests.failed` counts them, and `GET …/pull-requests?state=failed` lists them. Each one can be retried;",
    "`sync_off`: everything that was asked for is processed, and nothing more is collected, because `continuousSync` is off;",
    "`nothing_collected`: nothing was merged since `collectFrom`. Earlier ones need a backfill;",
    "`up_to_date`: everything that was found is processed. The next sync is `until`.",
  ].join(" "),
)
export type RepositoryStatus = z.infer<typeof RepositoryStatus>

export const PROCESSING_REASONS = {
  admitted: OperationalState.Idle,
  empty: OperationalState.Idle,
  failed: OperationalState.Failed,
  processing: OperationalState.Running,
  archived: OperationalState.Disabled,
  disabled: OperationalState.Disabled,
  paid_calls_paused: OperationalState.Paused,
  awaiting_start: OperationalState.Paused,
  model_unconfigured: OperationalState.Unconfigured,
  access_refused: OperationalState.Unconfigured,
  rate_limited: OperationalState.Waiting,
  retry_scheduled: OperationalState.Waiting,
  queued: OperationalState.Waiting,
} as const satisfies Record<string, OperationalState>
export type ProcessingReason = keyof typeof PROCESSING_REASONS
export const ProcessingStatus = statusOf(
  PROCESSING_REASONS,
  [
    "What happens with the pull request or version now.",
    "It is over: `admitted` with Beliefs, `empty` because it was read and holds none, or `failed` until a person retries.",
    "`processing`: it is being read now.",
    "Everything else waits: its repository is `archived` or `disabled`, an Admin paused paid model calls (`paid_calls_paused`) or has not started them since the first model was set up (`awaiting_start`), the model is not usable (`model_unconfigured`), GitHub refuses access or limits the rate (`access_refused`, `rate_limited`), an attempt failed and is repeated `until` (`retry_scheduled`), or it waits for its turn (`queued`).",
  ].join(" "),
)
export type ProcessingStatus = z.infer<typeof ProcessingStatus>

export const RepositoryAction = {
  Enable: "enable",
  Disable: "disable",
  CheckAccess: "check_access",
  Sync: "sync",
  Backfill: "backfill",
  EnableSync: "enable_sync",
  DisableSync: "disable_sync",
  Archive: "archive",
  Restore: "restore",
} as const
export type RepositoryAction = ValueOf<typeof RepositoryAction>
export const DocumentAction = { AddVersion: "add_version", SetGuidance: "set_guidance" } as const
export type DocumentAction = ValueOf<typeof DocumentAction>
export const ProcessingAction = { Retry: "retry" } as const
export type ProcessingAction = ValueOf<typeof ProcessingAction>
const actionsOf = <T extends Record<string, string>>(actions: T) =>
  z.array(z.enum(actions)).describe("What the caller can do now, by role and state. Offer nothing else. Empty for a member. Whether the caller can add a repository or a document says the permission `manage_sources`")

export const IntakeState = { Pending: "pending", Admitted: "admitted", Empty: "empty", Failed: "failed" } as const
export type IntakeState = ValueOf<typeof IntakeState>
const StateCounts = z.strictObject({ pending: Count, admitted: Count, empty: Count, failed: Count })

export const IntakeProcessing = z.strictObject({
  state: z.enum(IntakeState),
  attempts: Count,
  failure: OperationFailure.nullable().describe("How the last attempt failed. `retryable` says whether trying again can help without a change elsewhere"),
  settledAt: Timestamp.nullable(),
  canRetry: z.boolean().describe("The same as `retry` in `allowedActions`"),
})
export type IntakeProcessing = z.infer<typeof IntakeProcessing>

export const BackfillState = { Waiting: "waiting", Reading: "reading", Processing: "processing", Finished: "finished" } as const
export type BackfillState = ValueOf<typeof BackfillState>

export const RepositoryView = z.strictObject({
  repository: Repository.describe("Its identity: the GitHub name in lower case. It never changes. Another repository is another subscription"),
  url: z.url(),
  status: RepositoryStatus,
  allowedActions: actionsOf(RepositoryAction),
  branch: Text.describe("The only branch that is collected. Merged into it does not mean deployed"),
  enabled: z.boolean().describe("What a person chose. While it is false nothing of the repository is read, except a pull request that somebody asked for by its address. Whether the server may read the repository says `access`"),
  continuousSync: z.boolean().describe("Whether it is read again and again for what is merged from now on. If it is false, only the period of a `backfill` and single pull requests are taken in, and nothing follows them. Meaningless while `enabled` is false"),
  archivedAt: Timestamp.nullable().describe("Null while it is shown in the list. An archived repository is disabled, and everything that it brought in stays and can be read"),
  access: z
    .strictObject({ status: z.enum(["unknown", "authorized", "denied", "not_found"]), checkedAt: Timestamp.nullable() })
    .describe("What GitHub said last. `not_found` also covers a private repository that the token of the server may not see, because GitHub does not tell them apart"),
  collectFrom: Timestamp.describe("With `continuousSync`, every pull request merged since then is collected: the moment in which that began, or the earliest start of a backfill up to the present"),
  lastSyncedAt: Timestamp.nullable().describe("When GitHub was last read completely"),
  isSyncing: z.boolean().describe("Whether GitHub is being read for it now"),
  syncEverySeconds: Count,
  nextSyncAt: Timestamp.nullable().describe("Null while it is disabled or being synced, and if nothing is left to read because `continuousSync` is off"),
  pausedUntil: Timestamp.nullable().describe("Nothing of it is read before, because GitHub limits the rate or refused access"),
  failure: OperationFailure.nullable().describe("Why the last sync or access check failed. A failed pull request has its own"),
  pullRequests: StateCounts.describe("Every pull request that was found, by its state"),
  runningPullRequests: Count.describe("How many of the pending ones are being read now"),
  backfill: z
    .strictObject({
      since: Timestamp.nullable().describe("Null for everything. A backfill that is asked for while another one is unfinished continues it over both periods"),
      until: Timestamp.nullable().describe("Only what was merged up to then. Null for everything up to `startedAt`"),
      startedAt: Timestamp,
      reachedBackTo: Timestamp.nullable().describe("How far the listing was read, by the last update of a pull request"),
      finishedAt: Timestamp.nullable().describe("When the listing was read. The pull requests can still wait to be processed"),
      state: z
        .enum(BackfillState)
        .describe("`waiting` for its turn, or for whatever `status` of the repository names, `reading` the listing of GitHub, `processing` what it found, or `finished`. Some of what it found can have failed all the same, see `pullRequests`"),
      pullRequests: StateCounts.describe("Those merged in its period, from `since` to `until` or `startedAt`. Before `finishedAt` more can be found, so until then their sum is no total"),
    })
    .nullable()
    .describe("The last one that a person asked for"),
})
export type RepositoryView = z.infer<typeof RepositoryView>

export const PullRequestView = z.strictObject({
  repository: Repository,
  number: z.int().positive(),
  title: Text,
  url: z.url(),
  headRevision: Text,
  // Merged into the branch. That says nothing about a deployment.
  mergedAt: Timestamp,
  foundAt: Timestamp,
  requestedAt: Timestamp.nullable().describe("When a person asked for this one by its address. Null if only the collection of its repository found it. It is history: `status` says whether it goes on"),
  status: ProcessingStatus,
  allowedActions: actionsOf(ProcessingAction),
  processing: IntakeProcessing,
  // How many Beliefs its admission created, whatever became of them. Zero while nothing was admitted.
  beliefCount: Count,
})
export type PullRequestView = z.infer<typeof PullRequestView>

// What an admitted pull request or version brought in. All of it is empty while nothing was admitted.
export const AdmittedView = z.strictObject({
  operationId: Id.nullable(),
  sources: z.array(SourceRef),
  // `isActive` is about now. A Belief that was retired since stays here.
  beliefs: z.array(z.strictObject({ ref: BeliefRef, claim: Text, kind: Text, locators: z.array(Text), isActive: z.boolean() })),
  // Published findings that cite these Beliefs, open or not. A link does not say that there is a conflict now.
  linkedFindings: z.array(z.strictObject({ ticketId: Id, displayId: Text, question: Text, isResolved: z.boolean() })),
})
export type AdmittedView = z.infer<typeof AdmittedView>

export const DocumentVersionView = z.strictObject({
  document: Text,
  version: z.int().positive(),
  format: z.enum(["markdown", "text"]),
  contentHash: ContentHash,
  lines: Count,
  bytes: Count,
  // What the captured text leaves out, in the words that its Source carries.
  coverage: Text,
  addedAt: Timestamp,
  status: ProcessingStatus,
  allowedActions: actionsOf(ProcessingAction),
  processing: IntakeProcessing,
  // How many Beliefs its admission created, whatever became of them. Zero while nothing was admitted.
  beliefCount: Count,
  // For a guidance document: whether Dream has checked older Beliefs against this version. Null if none was asked for.
  maintenance: z.enum(["pending", "done"]).nullable(),
})
export type DocumentVersionView = z.infer<typeof DocumentVersionView>

export const DocumentView = z.strictObject({
  // The identity of the document. Upload a new version under the same name.
  name: Text,
  // Team guidance, which a person sets. A new version of it asks Dream for one check of older Beliefs.
  guidance: z.boolean(),
  addedAt: Timestamp,
  allowedActions: actionsOf(DocumentAction),
  versions: z.array(DocumentVersionView).min(1).describe("The newest first. No version ever changes, and its evidence cites its own text. The state of the document is that of the first one"),
})
export type DocumentView = z.infer<typeof DocumentView>

// How the text of one version differs from that of another, line by line. It follows from the two texts alone, so the same
// question always has the same answer. Lines are those that evidence names.
const ComparedVersion = DocumentVersionView.pick({ version: true, format: true, contentHash: true, lines: true, bytes: true, addedAt: true }).extend({
  endsWithLineFeed: z.boolean().describe("Two texts can have the same lines and differ only in this"),
})
export const LineChange = { Same: "same", Added: "added", Removed: "removed" } as const
export type LineChange = ValueOf<typeof LineChange>
export const DocumentComparison = z.strictObject({
  document: Text,
  from: ComparedVersion,
  to: ComparedVersion,
  isIdentical: z.boolean().describe("Whether both hold the same bytes"),
  added: Count.describe("Lines that only `to` has. It counts all of them, also if `hunks` is cut"),
  removed: Count.describe("Lines that only `from` has. It counts all of them, also if `hunks` is cut"),
  hunks: z
    .array(
      z.strictObject({
        lines: z.array(
          z.strictObject({
            change: z.enum(LineChange),
            from: z.int().positive().nullable().describe("The number of the line in `from`. Null for an added one"),
            to: z.int().positive().nullable().describe("The number of the line in `to`. Null for a removed one"),
            text: z.string().describe("The exact line without its line feed"),
          }),
        ),
      }),
    )
    .describe("The changes in order, each with the lines around it. Changes that stand close together share one"),
  isMinimal: z.boolean().describe("False if the versions differ so much that one large block replaces another. It is correct, and a smaller comparison may exist"),
  isComplete: z.boolean().describe("False if the limit cut hunks off. The text of each version is whole"),
})
export type DocumentComparison = z.infer<typeof DocumentComparison>

const DocumentName = Text.max(200)
// Pasted text, or the exact bytes of an uploaded file, so that the server can tell whether they are UTF-8.
const DocumentContent = {
  format: z.enum(["markdown", "text"]).optional(),
  content: z.union([z.strictObject({ text: Text }), z.strictObject({ base64: z.base64() })]),
}

export const DocumentPreviewView = z.strictObject({
  name: Text,
  format: z.enum(["markdown", "text"]),
  text: Text,
  contentHash: ContentHash,
  lines: Count,
  bytes: Count,
  coverage: Text,
  omissions: z.array(Text),
})
export type DocumentPreviewView = z.infer<typeof DocumentPreviewView>

const repositoryPath = { owner: z.string().regex(/^[\w.-]+$/), name: z.string().regex(/^[\w.-]+$/) }
const pullRequestPath = { ...repositoryPath, number: z.coerce.number().pipe(z.int().positive()) }
const documentPath = { document: DocumentName }
const versionPath = { ...documentPath, version: z.coerce.number().pipe(z.int().positive()) }
const empty = z.strictObject({})
// What was merged from `since` on, up to `until` or the present.
const period = { since: Timestamp, until: Timestamp.optional() }
export const PullRequestUrl = z.string().trim().min(1).max(500).describe("The address of one pull request as a browser shows it, `https://github.com/<owner>/<name>/pull/<number>`. The server takes the names and the number from it and never opens it")
const REPOSITORY = "/api/integrations/github/repositories/:owner/:name"

export const INTAKE_OPERATIONS = {
  getIntakeCapabilities: operation({ method: HttpMethod.Get, path: "/api/integrations/capabilities", summary: "What collection and documents support, and whether each integration is set up", response: IntakeCapabilities }),
  listRepositories: operation({ method: HttpMethod.Get, path: "/api/integrations/github/repositories", summary: "Configured repositories with their progress. Archived ones are left out, and `archived=true` lists only those", query: { archived: queryFlag.optional() }, response: z.strictObject({ repositories: z.array(RepositoryView) }) }),
  addRepository: operation({ method: HttpMethod.Post, access: Access.Admin, errors: [ApiErrorCode.Conflict], path: "/api/integrations/github/repositories", summary: "Connects one, checks access and collects what was asked for: with `continuousSync` what is merged into `main` from now on, and with `history` what was merged in that period, once. `invalid_input` without either. One that is there, in any letter case, keeps everything and gets what is asked for in addition, all of it or nothing; it never loses its sync here. An open period and the sync begin at one moment, so nothing falls between them. `conflict` if it is archived: restore it. One that GitHub does not know or refuses is added too, and `access` says so. Every pull request that is found is read by a paid model call, as far as those are allowed", body: z.strictObject({ repository: Repository, continuousSync: z.boolean().default(true), history: z.strictObject(period).optional() }), response: RepositoryView }),
  getRepository: operation({ method: HttpMethod.Get, path: REPOSITORY, summary: "One repository", params: repositoryPath, response: RepositoryView }),
  setRepository: operation({ method: HttpMethod.Patch, access: Access.Admin, errors: [ApiErrorCode.Conflict], path: REPOSITORY, summary: "With `enabled` it enables or disables everything of the repository. Disabling pauses the sync, an unfinished backfill and every pull request that waits, also one that was imported alone before, and doing so again pauses what was imported since; an attempt that runs goes on to its end. What was admitted stays, and enabling goes on with the rest and also collects what was merged meanwhile. With `continuousSync` it switches only the repeated reading: on, it collects what is merged from now on; off, what was found and an unfinished backfill still go on. `conflict` if an archived one is to be switched on", params: repositoryPath, body: z.union([z.strictObject({ enabled: z.boolean() }), z.strictObject({ continuousSync: z.boolean() })]), response: RepositoryView }),
  archiveRepository: operation({ method: HttpMethod.Post, access: Access.Admin, path: `${REPOSITORY}/archive`, summary: "Hides it from the list and disables it, with the same effect. Every record that it brought in can still be read. Again, it changes nothing", params: repositoryPath, body: empty, response: RepositoryView }),
  restoreRepository: operation({ method: HttpMethod.Post, access: Access.Admin, path: `${REPOSITORY}/restore`, summary: "Shows an archived one again. It stays disabled, and what waited stays paused, until somebody enables it", params: repositoryPath, body: empty, response: RepositoryView }),
  checkRepository: operation({ method: HttpMethod.Post, access: Access.Admin, errors: [ApiErrorCode.Conflict], path: `${REPOSITORY}/access`, summary: "Asks GitHub now whether the repository can be read, also for a disabled one. A refusal is an answer, in `access`. `unavailable` if GitHub does not answer or limits the rate, with the time. `conflict` if it is archived", params: repositoryPath, body: empty, response: RepositoryView }),
  syncRepository: operation({ method: HttpMethod.Post, access: Access.Admin, errors: [ApiErrorCode.Conflict], path: `${REPOSITORY}/sync`, summary: "Collects at once. `conflict` if it is disabled, archived or paused until a time, or if `continuousSync` is off", params: repositoryPath, body: empty, response: RepositoryView }),
  backfillRepository: operation({ method: HttpMethod.Post, access: Access.Admin, errors: [ApiErrorCode.Conflict], path: `${REPOSITORY}/backfill`, summary: "Collects what was merged in a period, once. It does not switch `continuousSync`. What is known already is not read again. `conflict` if it is disabled or archived, or if an unfinished one covers another period that does not touch this one", params: repositoryPath, body: z.strictObject(period), response: RepositoryView }),
  listPullRequests: operation({ method: HttpMethod.Get, path: `${REPOSITORY}/pull-requests`, summary: "The collection history, the last merged first", params: repositoryPath, query: { state: z.enum(IntakeState).optional(), ...pageQuery }, response: pageOf(PullRequestView) }),
  getPullRequest: operation({ method: HttpMethod.Get, path: `${REPOSITORY}/pull-requests/:number`, summary: "One pull request and what it brought in", params: pullRequestPath, response: z.strictObject({ pullRequest: PullRequestView, admitted: AdmittedView }) }),
  retryPullRequest: operation({ method: HttpMethod.Post, access: Access.Admin, errors: [ApiErrorCode.Conflict], path: `${REPOSITORY}/pull-requests/:number/retry`, summary: "Tries one that failed, or that waits after a failure, again now. `conflict` if there is nothing to retry, or if its repository is disabled and nobody imported it by its address since", params: pullRequestPath, body: empty, response: PullRequestView }),
  importPullRequest: operation({
    method: HttpMethod.Post,
    access: Access.Admin,
    errors: [ApiErrorCode.Conflict, ApiErrorCode.NotFound],
    path: "/api/integrations/github/pull-requests",
    summary:
      "Takes in exactly one merged pull request by its address, and nothing else of its repository: no sync begins, no cursor moves, and the repository is listed with `continuousSync` off if it was not there. It waits for its turn and for paid model calls like any other. It is processed also while its repository is disabled, until somebody disables that again: the last decision counts. One that is known stays as it is, also if it failed: retry that one. `conflict` if it was not merged into `main`, if its head is not `headRevision` any more, or if its repository is archived. `not_found` if GitHub does not know it or the token may not see it. To read it first, without taking it in, use `readMaterial`",
    body: z.strictObject({ url: PullRequestUrl, headRevision: Text.optional().describe("What the caller has read. Then only this state is taken in") }),
    response: z.strictObject({ pullRequest: PullRequestView, isNew: z.boolean().describe("False if it was known before, by whatever way") }),
  }),

  listDocuments: operation({ method: HttpMethod.Get, path: "/api/documents", summary: "Documents by name, each with all its versions", response: z.strictObject({ documents: z.array(DocumentView) }) }),
  previewDocument: operation({ method: HttpMethod.Post, access: Access.Admin, errors: [ApiErrorCode.Unsupported], path: "/api/documents/preview", summary: "Exactly what would be captured. Writes nothing. `invalid_input` if it is too large or holds no text, `unsupported` for another format or encoding", body: z.strictObject({ name: DocumentName, ...DocumentContent }), response: DocumentPreviewView }),
  addDocument: operation({ method: HttpMethod.Post, access: Access.Admin, errors: [ApiErrorCode.Conflict, ApiErrorCode.Unsupported], path: "/api/documents", summary: "Adds a document. `conflict` if the name is taken with other content", body: z.strictObject({ name: DocumentName, guidance: z.boolean().default(false), ...DocumentContent }), response: DocumentView }),
  getDocument: operation({ method: HttpMethod.Get, path: "/api/documents/:document", summary: "One document", params: documentPath, response: DocumentView }),
  setDocument: operation({ method: HttpMethod.Patch, access: Access.Admin, path: "/api/documents/:document", summary: "Marks it as team guidance or not", params: documentPath, body: z.strictObject({ guidance: z.boolean() }), response: DocumentView }),
  addDocumentVersion: operation({ method: HttpMethod.Post, access: Access.Admin, errors: [ApiErrorCode.Unsupported], path: "/api/documents/:document/versions", summary: "Adds a version. The content of the newest one again adds none", params: documentPath, body: z.strictObject(DocumentContent), response: DocumentView }),
  getDocumentVersion: operation({
    method: HttpMethod.Get,
    path: "/api/documents/:document/versions/:version",
    summary: "One version with its exact text and what it brought in",
    params: versionPath,
    response: z.strictObject({ version: DocumentVersionView, text: Text, admitted: AdmittedView }),
  }),
  compareDocumentVersions: operation({
    method: HttpMethod.Get,
    path: "/api/documents/:document/comparison",
    summary: "What changed between two versions of one document, line by line. Exact and without a model. Any two versions, in either direction",
    params: documentPath,
    query: { from: queryNumber(z.int().positive()), to: queryNumber(z.int().positive()), context: queryNumber(z.int().min(0).max(50)).default(3) },
    response: DocumentComparison,
  }),
  retryDocumentVersion: operation({ method: HttpMethod.Post, access: Access.Admin, errors: [ApiErrorCode.Conflict], path: "/api/documents/:document/versions/:version/retry", summary: "Tries one that failed, or that waits after a failure, again now. `conflict` if there is nothing to retry", params: versionPath, body: empty, response: DocumentVersionView }),
}

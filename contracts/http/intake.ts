import { z } from "zod"
import { BeliefRef } from "../cognition/belief"
import { SourceRef } from "../cognition/source"
import { OperationFailure } from "../failure"
import { ContentHash, Id, Text, Timestamp, type ValueOf } from "../primitives"
import { Access } from "./access"
import { ApiErrorCode, HttpMethod, operation, pageOf, pageQuery } from "./operation"

// Built-in data sources: merged pull requests of GitHub and documents. Owner: M2 behind the intake service.

const Count = z.int().nonnegative()
const Repository = z.string().regex(/^[\w.-]+\/[\w.-]+$/, "must be <owner>/<name>")

// What this build does. A screen offers a control only if it is supported here.
export const IntakeCapabilities = z.strictObject({
  github: z.strictObject({
    branch: Text,
    mergedPullRequests: z.boolean(),
    scheduledSync: z.boolean(),
    manualSync: z.boolean(),
    backfill: z.boolean(),
    retry: z.boolean(),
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
})
export type IntakeCapabilities = z.infer<typeof IntakeCapabilities>

export const IntakeState = { Pending: "pending", Admitted: "admitted", Empty: "empty", Failed: "failed" } as const
export type IntakeState = ValueOf<typeof IntakeState>
const StateCounts = z.strictObject({ pending: Count, admitted: Count, empty: Count, failed: Count })

export const IntakeProcessing = z.strictObject({
  state: z.enum(IntakeState),
  attempts: Count,
  failure: OperationFailure.nullable(),
  settledAt: Timestamp.nullable(),
  canRetry: z.boolean(),
})
export type IntakeProcessing = z.infer<typeof IntakeProcessing>

export const RepositoryView = z.strictObject({
  repository: Repository,
  branch: Text,
  // What a person chose. Whether the server may read the repository is `access`.
  enabled: z.boolean(),
  access: z.strictObject({ status: z.enum(["unknown", "authorized", "denied", "not_found"]), checkedAt: Timestamp.nullable() }),
  collectFrom: Timestamp,
  lastSyncedAt: Timestamp.nullable(),
  // Whether GitHub is being read for it right now.
  isSyncing: z.boolean(),
  // Null while it is disabled or being synced.
  nextSyncAt: Timestamp.nullable(),
  // Nothing is read before, for example because a rate limit is used up.
  pausedUntil: Timestamp.nullable(),
  failure: OperationFailure.nullable(),
  pullRequests: StateCounts,
  backfill: z
    .strictObject({
      since: Timestamp.nullable(),
      startedAt: Timestamp,
      reachedBackTo: Timestamp.nullable(),
      finishedAt: Timestamp.nullable(),
      pullRequests: StateCounts,
    })
    .nullable(),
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
  // The newest first. No version ever changes.
  versions: z.array(DocumentVersionView).min(1),
})
export type DocumentView = z.infer<typeof DocumentView>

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
const REPOSITORY = "/api/integrations/github/repositories/:owner/:name"

export const INTAKE_OPERATIONS = {
  getIntakeCapabilities: operation({ method: HttpMethod.Get, path: "/api/integrations/capabilities", summary: "What collection and documents support", response: IntakeCapabilities }),
  listRepositories: operation({ method: HttpMethod.Get, path: "/api/integrations/github/repositories", summary: "Configured repositories with their progress", response: z.strictObject({ repositories: z.array(RepositoryView) }) }),
  addRepository: operation({ method: HttpMethod.Post, access: Access.Admin, path: "/api/integrations/github/repositories", summary: "Adds one, checks access and collects what is merged from now on", body: z.strictObject({ repository: Repository }), response: RepositoryView }),
  getRepository: operation({ method: HttpMethod.Get, path: REPOSITORY, summary: "One repository", params: repositoryPath, response: RepositoryView }),
  setRepository: operation({ method: HttpMethod.Patch, access: Access.Admin, path: REPOSITORY, summary: "Enables or disables collection. What was admitted stays", params: repositoryPath, body: z.strictObject({ enabled: z.boolean() }), response: RepositoryView }),
  checkRepository: operation({ method: HttpMethod.Post, access: Access.Admin, path: `${REPOSITORY}/access`, summary: "Asks GitHub now whether the repository can be read", params: repositoryPath, body: empty, response: RepositoryView }),
  syncRepository: operation({ method: HttpMethod.Post, access: Access.Admin, errors: [ApiErrorCode.Conflict], path: `${REPOSITORY}/sync`, summary: "Collects as soon as possible", params: repositoryPath, body: empty, response: RepositoryView }),
  backfillRepository: operation({ method: HttpMethod.Post, access: Access.Admin, errors: [ApiErrorCode.Conflict], path: `${REPOSITORY}/backfill`, summary: "Collects what was merged since a date", params: repositoryPath, body: z.strictObject({ since: Timestamp }), response: RepositoryView }),
  listPullRequests: operation({ method: HttpMethod.Get, path: `${REPOSITORY}/pull-requests`, summary: "The collection history, the last merged first", params: repositoryPath, query: { state: z.enum(IntakeState).optional(), ...pageQuery }, response: pageOf(PullRequestView) }),
  getPullRequest: operation({ method: HttpMethod.Get, path: `${REPOSITORY}/pull-requests/:number`, summary: "One pull request and what it brought in", params: pullRequestPath, response: z.strictObject({ pullRequest: PullRequestView, admitted: AdmittedView }) }),
  retryPullRequest: operation({ method: HttpMethod.Post, access: Access.Admin, errors: [ApiErrorCode.Conflict], path: `${REPOSITORY}/pull-requests/:number/retry`, summary: "Tries a failed or waiting one again now. `conflict` if there is nothing to retry", params: pullRequestPath, body: empty, response: PullRequestView }),

  listDocuments: operation({ method: HttpMethod.Get, path: "/api/documents", summary: "Documents by name, each with all its versions", response: z.strictObject({ documents: z.array(DocumentView) }) }),
  previewDocument: operation({ method: HttpMethod.Post, access: Access.Admin, errors: [ApiErrorCode.Unsupported], path: "/api/documents/preview", summary: "Exactly what would be captured. Writes nothing", body: z.strictObject({ name: DocumentName, ...DocumentContent }), response: DocumentPreviewView }),
  addDocument: operation({ method: HttpMethod.Post, access: Access.Admin, errors: [ApiErrorCode.Conflict, ApiErrorCode.Unsupported], path: "/api/documents", summary: "Adds a document. `conflict` if the name is taken with other content", body: z.strictObject({ name: DocumentName, guidance: z.boolean().default(false), ...DocumentContent }), response: DocumentView }),
  getDocument: operation({ method: HttpMethod.Get, path: "/api/documents/:document", summary: "One document", params: documentPath, response: DocumentView }),
  setDocument: operation({ method: HttpMethod.Patch, access: Access.Admin, path: "/api/documents/:document", summary: "Marks it as team guidance or not", params: documentPath, body: z.strictObject({ guidance: z.boolean() }), response: DocumentView }),
  addDocumentVersion: operation({ method: HttpMethod.Post, access: Access.Admin, errors: [ApiErrorCode.Unsupported], path: "/api/documents/:document/versions", summary: "Adds a version. The same content again adds none", params: documentPath, body: z.strictObject(DocumentContent), response: DocumentView }),
  getDocumentVersion: operation({
    method: HttpMethod.Get,
    path: "/api/documents/:document/versions/:version",
    summary: "One version with its exact text and what it brought in",
    params: versionPath,
    response: z.strictObject({ version: DocumentVersionView, text: Text, admitted: AdmittedView }),
  }),
  retryDocumentVersion: operation({ method: HttpMethod.Post, access: Access.Admin, errors: [ApiErrorCode.Conflict], path: "/api/documents/:document/versions/:version/retry", summary: "Tries a failed or waiting one again now", params: versionPath, body: empty, response: DocumentVersionView }),
}

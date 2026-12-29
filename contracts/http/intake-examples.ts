import { type Belief, refOf } from "../cognition/belief"
import type { Source } from "../cognition/source"
import type { Examples, NamedExamples } from "./examples"
import {
  type AdmittedView,
  type DocumentComparison,
  type DocumentVersionView,
  type DocumentView,
  type INTAKE_OPERATIONS,
  type IntakeProcessing,
  type IntegrationView,
  PROCESSING_REASONS,
  type ProcessingReason,
  type PullRequestView,
  REPOSITORY_REASONS,
  type RepositoryAction,
  type RepositoryReason,
  type RepositoryView,
} from "./intake"

type Names = keyof typeof INTAKE_OPERATIONS
// The records of the one story that the data sources refer to.
export type Story = {
  at(minute: number): string
  hash(digit: string): string
  rule: Belief
  observed: Belief
  ruleSource: Source
  pullSource: Source
  finding: { id: string; displayId: string; question: string }
  text: string
}

type Outcome = Pick<PullRequestView, "status" | "allowedActions" | "processing" | "beliefCount">
type RepositorySwitch = Pick<RepositoryView, "enabled" | "archivedAt" | "isSyncing" | "nextSyncAt" | "status" | "allowedActions">
type VersionAnswer = { version: DocumentVersionView; text: string; admitted: AdmittedView }
// The records of the fixture server, and what a switch changes in a repository or a retry in its record.
export type IntakeFixture = {
  repositories: RepositoryView[]
  switched: Record<"collecting" | "disabled" | "archived", RepositorySwitch>
  pullRequests: PullRequestView[]
  admitted: { pullRequest: AdmittedView; none: AdmittedView }
  queued: Outcome
  documents: DocumentView[]
  versions: VersionAnswer[]
}

const COLLECTING: RepositoryAction[] = ["disable", "check_access", "sync", "backfill", "disable_sync", "archive"]
const repositoryStatus = (reason: RepositoryReason, until: string | null = null) => ({ state: REPOSITORY_REASONS[reason], reason, until })
const processingStatus = (reason: ProcessingReason, until: string | null = null) => ({ state: PROCESSING_REASONS[reason], reason, until })

export function intakeExamples({ at, hash, rule, observed, ruleSource, pullSource, finding, text }: Story) {
  const nothing = { pending: 0, admitted: 0, empty: 0, failed: 0 }
  const page = <T>(items: T[]) => ({ items, total: items.length, limit: 50, offset: 0 })

  const switched = {
    collecting: { enabled: true, archivedAt: null, isSyncing: false, nextSyncAt: at(33), status: repositoryStatus("up_to_date", at(33)), allowedActions: COLLECTING },
    disabled: { enabled: false, archivedAt: null, isSyncing: false, nextSyncAt: null, status: repositoryStatus("disabled"), allowedActions: ["enable", "check_access", "disable_sync", "archive"] },
    archived: { enabled: false, archivedAt: at(20), isSyncing: false, nextSyncAt: null, status: repositoryStatus("archived"), allowedActions: ["restore"] },
  } satisfies Record<string, RepositorySwitch>
  const syncing: RepositorySwitch = { ...switched.collecting, isSyncing: true, nextSyncAt: null, status: repositoryStatus("syncing") }

  const repositoryNamed = (name: string, fields: Partial<RepositoryView> = {}): RepositoryView => ({
    repository: `acme/${name}`,
    url: `https://github.com/acme/${name}`,
    ...switched.collecting,
    continuousSync: true,
    branch: "main",
    access: { status: "authorized", checkedAt: at(28) },
    collectFrom: at(0),
    lastSyncedAt: at(28),
    syncEverySeconds: 300,
    pausedUntil: null,
    failure: null,
    pullRequests: nothing,
    runningPullRequests: 0,
    backfill: null,
    ...fields,
  })
  const repository = repositoryNamed("gateway", { pullRequests: { ...nothing, admitted: 1 } })
  const added = { ...repository, pullRequests: nothing, collectFrom: at(28), lastSyncedAt: null, nextSyncAt: at(28), status: repositoryStatus("sync_due") }
  const limited = { failure: { code: "unavailable" as const, message: `The rate limit of GitHub is used up until ${at(50)}`, retryable: true }, pausedUntil: at(50), nextSyncAt: at(50), status: repositoryStatus("rate_limited", at(50)), allowedActions: COLLECTING.filter(action => action !== "sync") }
  const refused = {
    access: { status: "not_found" as const, checkedAt: at(28) },
    failure: { code: "misconfigured" as const, message: "GitHub does not know this repository, or the token may not see it.", retryable: false },
    lastSyncedAt: null,
    pausedUntil: at(33),
    status: repositoryStatus("access_refused", at(33)),
    allowedActions: limited.allowedActions,
  }
  const counts = { ...nothing, pending: 3 }
  const read = { ...nothing, empty: 1, failed: 1 }
  const mobile = repositoryNamed("mobile", {
    ...syncing,
    collectFrom: "2026-11-01T00:00:00.000Z",
    pullRequests: counts,
    runningPullRequests: 1,
    backfill: { since: "2026-11-01T00:00:00.000Z", until: null, startedAt: at(27), reachedBackTo: "2026-12-03T10:00:00.000Z", finishedAt: null, state: "reading", pullRequests: counts },
  })
  const legacy = repositoryNamed("legacy", switched.archived)
  // Only one pull request of it was asked for.
  const toolkit = repositoryNamed("toolkit", { continuousSync: false, collectFrom: at(12), lastSyncedAt: null, nextSyncAt: null, pullRequests: { ...nothing, empty: 1 }, status: repositoryStatus("sync_off"), allowedActions: ["disable", "check_access", "backfill", "enable_sync", "archive"] })
  const repositories = [
    repositoryNamed("billing", {
      collectFrom: "2026-12-01T00:00:00.000Z",
      pullRequests: read,
      status: repositoryStatus("pull_requests_failed", at(33)),
      backfill: { since: "2026-12-01T00:00:00.000Z", until: null, startedAt: at(9), reachedBackTo: "2026-11-30T10:00:00.000Z", finishedAt: at(10), state: "finished", pullRequests: read },
    }),
    repositoryNamed("docs", switched.disabled),
    repository,
    mobile,
    repositoryNamed("payments", refused),
    repositoryNamed("scanner", limited),
    toolkit,
    repositoryNamed("website", { status: repositoryStatus("nothing_collected", at(33)) }),
  ]

  const processed: IntakeProcessing = { state: "admitted", attempts: 1, failure: null, settledAt: at(11), canRetry: false }
  const waiting: IntakeProcessing = { state: "pending", attempts: 0, failure: null, settledAt: null, canRetry: false }
  const unreachable = { code: "unavailable" as const, message: "GitHub could not be reached or did not answer in time", retryable: true }
  const admitted = { status: processingStatus("admitted"), allowedActions: [], processing: processed, beliefCount: 1 }
  const queued = { status: processingStatus("queued"), allowedActions: [], processing: waiting, beliefCount: 0 }
  const emptied = { status: processingStatus("empty"), allowedActions: [], processing: { ...processed, state: "empty" as const }, beliefCount: 0 }
  const failedWith = (failure: IntakeProcessing["failure"]) => ({ status: processingStatus("failed"), allowedActions: ["retry" as const], processing: { ...processed, state: "failed" as const, failure, canRetry: true }, beliefCount: 0 })

  const pullRequestOf = (name: string, number: number, title: string, fields: Outcome): PullRequestView => ({
    repository: `acme/${name}`,
    number,
    title,
    url: `https://github.com/acme/${name}/pull/${number}`,
    headRevision: "9f1c2d3",
    mergedAt: at(8),
    foundAt: at(10),
    requestedAt: null,
    ...fields,
  })
  const pullRequest = pullRequestOf("gateway", 412, "Set a request limit in the gateway", admitted)
  const failedPull = pullRequestOf("billing", 7, "Import the old invoices", failedWith({ code: "unsupported_capability", message: "The diff is larger than GitHub returns", retryable: false }))
  const retrying = pullRequestOf("mobile", 29, "Raise the upload limit", {
    status: processingStatus("retry_scheduled", at(31)),
    allowedActions: ["retry"],
    processing: { ...waiting, attempts: 1, failure: unreachable, canRetry: true },
    beliefCount: 0,
  })
  const mobilePulls = [
    pullRequestOf("mobile", 31, "Show the limit before an upload", { ...queued, status: processingStatus("processing"), processing: { ...waiting, attempts: 1 } }),
    pullRequestOf("mobile", 30, "Remove the old upload form", queued),
    retrying,
  ]
  const importedPull: PullRequestView = { ...pullRequestOf("toolkit", 57, "Rename a helper", emptied), foundAt: at(12), requestedAt: at(12) }
  const pullRequests = [pullRequest, failedPull, pullRequestOf("billing", 6, "Fix a typo", emptied), ...mobilePulls, importedPull]

  const linkedFindings = [{ ticketId: finding.id, displayId: finding.displayId, question: finding.question, isResolved: false }]
  const broughtIn: AdmittedView = { operationId: "pull-acme-gateway-412", sources: [{ source_id: pullSource.id }], beliefs: [{ ref: refOf(observed), claim: observed.claim, kind: "observed", locators: ["L8-L9"], isActive: true }], linkedFindings }
  const none: AdmittedView = { operationId: null, sources: [], beliefs: [], linkedFindings: [] }
  const content = { format: "markdown" as const, contentHash: ruleSource.content_hash, lines: 3, bytes: 61, coverage: ruleSource.coverage }
  const version = { ...content, document: "upload-rules.md", version: 1, addedAt: at(0), ...admitted, processing: { ...processed, settledAt: at(1) }, maintenance: null }
  const allowedActions = ["add_version" as const, "set_guidance" as const]
  const document = { name: "upload-rules.md", guidance: false, addedAt: at(0), allowedActions, versions: [version] }
  const versionAnswer = { version, text, admitted: { operationId: "document-upload-rules-1", sources: [{ source_id: ruleSource.id }], beliefs: [{ ref: refOf(rule), claim: rule.claim, kind: "asserted", locators: ["L3"], isActive: true }], linkedFindings } }

  // Two short documents for the states that the story does not have.
  const short = (name: string, body: string, digit: string, fields: Outcome, version = 1) => ({
    version: { document: name, version, format: "text" as const, contentHash: hash(digit), lines: 1, bytes: body.length, coverage: ruleSource.coverage, addedAt: at(12), ...fields, maintenance: null },
    text: body,
    admitted: none,
  })
  const firstGreeting = short("greeting.txt", "Welcome!\n", "9", emptied)
  const greeting = short("greeting.txt", "Welcome to the team!\n", "e", emptied, 2)
  const faq = short("faq.txt", "Uploads may take a while.\n", "f", failedWith({ code: "malformed_output", message: "The model gave no usable answer, also after a repair", retryable: true }))
  const shortDocuments = [[faq], [greeting, firstGreeting]].map(answers => {
    const versions = answers.map(({ version }) => version)
    return { name: versions[0]!.document, guidance: false, addedAt: at(12), allowedActions, versions }
  })

  // Two versions that a fixture server holds, so that the documented request finds them.
  const comparedOf = ({ version: { version, format, contentHash, lines, bytes, addedAt }, text }: typeof greeting) => ({ version, format, contentHash, lines, bytes, addedAt, endsWithLineFeed: text.endsWith("\n") })
  const comparison: DocumentComparison = {
    document: "greeting.txt",
    from: comparedOf(firstGreeting),
    to: comparedOf(greeting),
    isIdentical: false,
    added: 1,
    removed: 1,
    hunks: [
      {
        lines: [
          { change: "removed", from: 1, to: null, text: "Welcome!" },
          { change: "added", from: null, to: 1, text: "Welcome to the team!" },
        ],
      },
    ],
    isMinimal: true,
    isComplete: true,
  }

  const publicOnly = "Without a token only public repositories are read, with a small rate limit."
  const gitHub: IntegrationView = { id: "github", isConfigured: true, credential: { isSet: false, isReadable: true }, worksWithoutCredential: true, state: "idle", reason: "available", note: publicOnly }
  const uploads: IntegrationView = { id: "documents", isConfigured: true, credential: null, worksWithoutCredential: true, state: "idle", reason: "available", note: null }

  const path = { owner: "acme", name: "gateway" }
  const examples: Pick<Examples, Names> = {
    getIntakeCapabilities: {
      response: {
        github: { branch: "main", mergedPullRequests: true, scheduledSync: true, manualSync: true, backfill: true, retry: true, singlePullRequests: true, openPullRequests: false, draftPullRequests: false, otherBranches: false, relevanceFilter: false, webhooks: false, syncEverySeconds: 300, hasToken: false },
        documents: {
          formats: [
            { format: "markdown", mediaType: "text/markdown", extensions: [".md", ".markdown"] },
            { format: "text", mediaType: "text/plain", extensions: [".txt"] },
          ],
          encoding: "UTF-8",
          maxBytes: 262144,
          maxBeliefsPerVersion: 40,
          locators: "lines",
        },
        integrations: [gitHub, uploads],
      },
    },
    listRepositories: { query: {}, response: { repositories: [repository] } },
    addRepository: { body: { repository: "Acme/Gateway", continuousSync: true }, response: added },
    getRepository: { params: path, response: repository },
    setRepository: { params: path, body: { enabled: false }, response: { ...repository, ...switched.disabled } },
    archiveRepository: { params: path, body: {}, response: { ...repository, ...switched.archived } },
    restoreRepository: { params: path, body: {}, response: { ...repository, ...switched.disabled } },
    checkRepository: { params: path, body: {}, response: repository },
    syncRepository: { params: path, body: {}, response: { ...repository, nextSyncAt: at(29), status: repositoryStatus("sync_due") } },
    backfillRepository: {
      params: path,
      body: { since: "2026-12-01T00:00:00.000Z" },
      response: { ...repository, collectFrom: "2026-12-01T00:00:00.000Z", nextSyncAt: at(29), status: repositoryStatus("sync_due"), backfill: { since: "2026-12-01T00:00:00.000Z", until: null, startedAt: at(29), reachedBackTo: null, finishedAt: null, state: "waiting", pullRequests: repository.pullRequests } },
    },
    listPullRequests: { params: path, query: {}, response: page([pullRequest]) },
    getPullRequest: {
      params: { ...path, number: 412 },
      response: { pullRequest, admitted: broughtIn },
    },
    retryPullRequest: { params: { ...path, number: 412 }, body: {}, response: { ...pullRequest, ...queued } },
    importPullRequest: { body: { url: "https://github.com/acme/toolkit/pull/57", headRevision: "9f1c2d3" }, response: { pullRequest: { ...importedPull, ...queued }, isNew: true } },

    listDocuments: { response: { documents: [document] } },
    previewDocument: { body: { name: "upload-rules.md", content: { text } }, response: { name: "upload-rules.md", ...content, text, omissions: [] } },
    addDocument: { body: { name: "upload-rules.md", content: { text } }, response: { ...document, versions: [{ ...version, ...queued }] } },
    getDocument: { params: { document: "upload-rules.md" }, response: document },
    setDocument: { params: { document: "upload-rules.md" }, body: { guidance: true }, response: { ...document, guidance: true, versions: [{ ...version, maintenance: "pending" }] } },
    addDocumentVersion: {
      params: { document: "upload-rules.md" },
      body: { content: { text: text.replace("50", "100") } },
      response: { ...document, versions: [{ ...version, ...queued, version: 2, contentHash: hash("d"), bytes: 62, addedAt: at(40) }, version] },
    },
    getDocumentVersion: { params: { document: "upload-rules.md", version: 1 }, response: versionAnswer },
    compareDocumentVersions: { params: { document: "greeting.txt" }, query: { from: 1, to: 2 }, response: comparison },
    retryDocumentVersion: { params: { document: "upload-rules.md", version: 1 }, body: {}, response: { ...version, ...queued } },
  }

  const awaited = (since: string, until: string | null) => ({ since, until, startedAt: at(28), reachedBackTo: null, finishedAt: null, state: "waiting" as const, pullRequests: nothing })
  const toolkitReading: RepositoryAction[] = toolkit.allowedActions
  const isArchived = "This repository is archived. Restore it first."
  const isDisabled = "The collection of this repository is disabled"
  const nothingToRetry = { conflict: { nothingToRetry: "There is nothing to retry", noModel: "Nothing is processed until the model configuration is corrected. It then goes on by itself" } }
  const unreadable = {
    invalid_input: { tooLarge: "The document has 300000 bytes. The limit is 262144.", noText: "The document holds no text" },
    unsupported: { otherFormat: "Only these files can be read: .md, .markdown, .txt", notUtf8: "The file is not UTF-8 text" },
  }
  const capabilities = examples.getIntakeCapabilities.response
  const nothingAdded = { isConfigured: false, reason: "nothing_added" as const }
  const named: NamedExamples = {
    getIntakeCapabilities: {
      responses: {
        nothingAdded: { summary: "A new workspace", value: { ...capabilities, integrations: [{ ...gitHub, ...nothingAdded }, { ...uploads, ...nothingAdded }] } },
        tokenUnreadable: {
          summary: "The token was stored under another encryption key",
          value: {
            ...capabilities,
            integrations: [{ ...gitHub, credential: { isSet: false, isReadable: false }, state: "unconfigured", reason: "credential_unreadable", note: `The stored token cannot be read with the present SETTINGS_ENCRYPTION_KEY. Replace it. ${publicOnly}` }, uploads],
          },
        },
        accessRefused: {
          summary: "There is a token, and GitHub refuses a repository",
          value: {
            ...capabilities,
            github: { ...capabilities.github, hasToken: true },
            integrations: [{ ...gitHub, credential: { isSet: true, isReadable: true }, state: "degraded", reason: "access_refused", note: "GitHub refuses at least one repository. Test the token and check its permissions." }, uploads],
          },
        },
      },
    },
    importPullRequest: {
      responses: { alreadyKnown: { summary: "It was read before. Nothing is repeated", value: { pullRequest: importedPull, isNew: false } } },
      failures: {
        invalid_input: { noAddress: "This is no address of a pull request. It looks like https://github.com/<owner>/<name>/pull/<number>" },
        not_found: { unknown: "GitHub does not know pull request 57 of this repository, or the token may not see it" },
        conflict: {
          notMerged: "This pull request is not merged. Only what was merged into main can be taken in",
          otherBranch: "This pull request was merged into release. Only what was merged into main can be taken in",
          changed: "This pull request has changed since it was read. Read it again",
          archived: "The repository acme/legacy is archived. Restore it first.",
        },
        unavailable: { rateLimited: limited.failure.message, noAnswer: "GitHub did not answer in time" },
      },
    },
    listRepositories: {
      responses: {
        noSources: { summary: "Nothing is configured, or everything is archived", value: { repositories: [] } },
        everyState: { summary: "Failed pull requests, disabled, up to date, syncing with a backfill, access refused, rate limited, without a sync and nothing collected", value: { repositories } },
        archived: { summary: "With `archived=true`", value: { repositories: [legacy] } },
      },
    },
    addRepository: {
      responses: {
        alreadyThere: { summary: "It was added before. Its progress stays", value: repository },
        accessRefused: { summary: "GitHub does not know it, or the token may not see it", value: { ...added, ...refused, status: repositoryStatus("access_refused"), pausedUntil: null, nextSyncAt: added.nextSyncAt, allowedActions: COLLECTING } },
        withHistory: { summary: "With `history`: the period is read once, and the sync goes on after it", value: { ...added, collectFrom: "2026-12-01T00:00:00.000Z", backfill: awaited("2026-12-01T00:00:00.000Z", null) } },
        onlyHistory: { summary: "With `history` and `continuousSync` off: nothing is read after the period", value: { ...added, continuousSync: false, backfill: awaited("2026-12-01T00:00:00.000Z", at(28)), allowedActions: toolkitReading } },
        rateLimited: { summary: "GitHub limits the rate until a time", value: { ...added, ...limited, access: { status: "unknown", checkedAt: null } } },
      },
      failures: { invalid_input: { nothingAsked: "Choose a period, or what is merged from now on. Otherwise nothing would be collected" }, conflict: { archived: "The repository acme/legacy is archived. Restore it instead of adding it again. What it brought in is still there." } },
    },
    getRepository: { responses: { archived: { summary: "An archived one still opens", value: legacy }, backfilling: { summary: "A backfill reads GitHub, and found pull requests wait", value: mobile } } },
    setRepository: { failures: { conflict: { archived: isArchived } } },
    checkRepository: {
      responses: { accessRefused: { summary: "A refusal is an answer", value: repositoryNamed("payments", refused) } },
      failures: { conflict: { archived: isArchived }, unavailable: { rateLimited: limited.failure.message, noAnswer: "GitHub did not answer in time" } },
    },
    syncRepository: { failures: { conflict: { syncOff: "The continuous sync of this repository is off", disabled: isDisabled, archived: isArchived, rateLimited: `Nothing of this repository is read before ${at(50)}. ${limited.failure.message}` } } },
    backfillRepository: {
      failures: {
        conflict: { disabled: isDisabled, archived: isArchived, otherPeriod: "Another period of acme/gateway is still being read, and it does not touch this one. Ask again once that is over." },
        invalid_input: { future: "Nothing was merged since a date in the future", reversed: "The period ends before it begins" },
      },
    },
    listPullRequests: { responses: { noPullRequests: { summary: "Nothing was found", value: page([]) }, waiting: { summary: "One is being read, one waits for its turn and one for its retry", value: page(mobilePulls) } } },
    getPullRequest: {
      responses: {
        failed: { summary: "It failed for good. A retry is offered to an Admin", value: { pullRequest: failedPull, admitted: none } },
        paused: { summary: "It waits until an Admin resumes paid model calls", value: { pullRequest: { ...mobilePulls[1]!, status: processingStatus("paid_calls_paused") }, admitted: none } },
        awaitingStart: { summary: "It waits because nobody started paid model calls since the first model was set up", value: { pullRequest: { ...mobilePulls[1]!, status: processingStatus("awaiting_start") }, admitted: none } },
        retryScheduled: { summary: "An attempt failed, and the server repeats it by itself", value: { pullRequest: retrying, admitted: none } },
      },
    },
    retryPullRequest: { failures: nothingToRetry },
    listDocuments: { responses: { noDocuments: { summary: "Nothing was added", value: { documents: [] } }, everyState: { summary: "Failed, read and empty, and admitted", value: { documents: [...shortDocuments, document] } } } },
    previewDocument: { failures: unreadable },
    addDocument: { failures: { ...unreadable, conflict: { nameTaken: "A document with this name and other content exists. Add a version to it instead." } } },
    addDocumentVersion: { failures: unreadable },
    getDocumentVersion: { responses: { empty: { summary: "It was read and holds no Belief", value: greeting }, failed: { summary: "It failed. A retry is offered to an Admin", value: faq } } },
    compareDocumentVersions: {
      responses: { identical: { summary: "Both hold the same bytes", value: { ...comparison, to: comparison.from, isIdentical: true, added: 0, removed: 0, hunks: [] } } },
    },
    retryDocumentVersion: { failures: nothingToRetry },
  }

  const fixture: IntakeFixture = {
    repositories: [...repositories, legacy],
    switched,
    pullRequests,
    admitted: { pullRequest: broughtIn, none },
    queued,
    documents: [...shortDocuments, document],
    versions: [versionAnswer, greeting, firstGreeting, faq],
  }
  return { examples, named, fixture }
}

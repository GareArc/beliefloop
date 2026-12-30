import { BeliefState, type Id, OperationError, ReadStatus, refOf, type TicketReader, type Timestamp } from "@beliefloop/contracts"
import {
  type ActivityEvent,
  ActivityType,
  type AdmittedView,
  ApiError,
  ApiErrorCode,
  displayId,
  DisplayKind,
  type DocumentVersionView,
  type DocumentView,
  type Handlers,
  HttpMethod,
  INTAKE_OPERATIONS,
  type IntakeProcessing,
  INTEGRATION_REASONS,
  IntegrationId,
  type IntegrationReason,
  type IntegrationView,
  type Principal,
  type PullRequestView,
  RepositoryAction,
  type RepositoryView,
  type SecretState,
} from "@beliefloop/contracts/http"
import { PROVIDER_ACTORS } from "../modules/ingestion"
import {
  type CollectedPullRequest,
  type DeliveryKey,
  DeliveryState,
  NoMaterial,
  parsePullRequestUrl,
  type Document,
  type DocumentInput,
  type DocumentVersion,
  type Processing,
  type Repository,
  type Sources,
  StateConflict,
} from "../modules/sources"
import { shownFailure } from "./failures"
import {
  canManage,
  documentActions,
  backfillOf,
  failureOf,
  createMoment,
  isRefused,
  type MomentPorts,
  nextSyncOf,
  type Origin,
  originOf,
  pauseOf,
  processingStatus,
  repositoryActions,
  repositoryRefusal,
  repositoryStatus,
  retryActions,
  retryRefusal,
} from "./intake-state"

export type IntakePorts = {
  sources: Sources
  tickets: Pick<TicketReader, "get">
  // What can be told about the token for GitHub now. Never the token.
  tokenState(): Promise<SecretState>
} & MomentPorts

type Path = { owner: string; name: string }
type Content = { format?: DocumentInput["format"]; content: { text: string } | { base64: string } }

const notFound = (message: string) => new ApiError(ApiErrorCode.NotFound, message)
const conflict = (message: string) => new ApiError(ApiErrorCode.Conflict, message)

const datesOf = ({ since, until }: { since: Timestamp; until?: Timestamp }) => ({ since: new Date(since), until: until === undefined ? undefined : new Date(until) })

const inputOf = (name: string, { format, content }: Content): DocumentInput => ({
  name,
  format,
  content: "text" in content ? content.text : new Uint8Array(Buffer.from(content.base64, "base64")),
})

// Checks the role of every write a second time, because a write changes what everybody sees, and turns a state that does
// not allow it into `conflict`.
function guarded(handlers: Handlers<typeof INTAKE_OPERATIONS>): Handlers<typeof INTAKE_OPERATIONS> {
  type Handler = (input: { principal: Principal }) => Promise<unknown>
  const guard = (name: keyof typeof INTAKE_OPERATIONS): Handler => async input => {
    const isWrite = INTAKE_OPERATIONS[name].method !== HttpMethod.Get
    if (isWrite && !canManage(input.principal)) throw new ApiError(ApiErrorCode.Forbidden, "Only an Admin may do this")
    try {
      return await (handlers[name] as unknown as Handler)(input)
    } catch (error) {
      if (error instanceof StateConflict) throw conflict(error.message)
      throw error instanceof NoMaterial ? notFound(error.message) : error
    }
  }
  return Object.fromEntries(Object.keys(handlers).map(name => [name, guard(name as keyof typeof INTAKE_OPERATIONS)])) as unknown as typeof handlers
}

export type IntakeService = {
  handlers: Handlers<typeof INTAKE_OPERATIONS>
  // One pull request as this member sees it. Null if it is not known.
  recordOf(principal: Principal, key: { repository: string; number: number }): Promise<PullRequestView | null>
}

// Data sources over HTTP. No operation waits for a collection or a model. Only an access check waits for GitHub, and
// `sources` bounds it.
export function createIntakeService({ sources, tickets, tokenState, hasModelKey, paidCalls, now }: IntakePorts): IntakeService {
  const present = createMoment({ sources, hasModelKey, paidCalls, now })

  async function repositoryAt({ owner, name }: Path): Promise<Repository> {
    const found = await sources.repository(`${owner}/${name}`)
    if (!found) throw notFound("This repository is not configured")
    return found
  }

  async function repositoryFor(action: RepositoryAction, path: Path): Promise<Repository> {
    const found = await repositoryAt(path)
    const refusal = repositoryRefusal(action, found, await present())
    if (refusal) throw conflict(refusal)
    return found
  }

  async function pullRequestAt(repository: Repository, number: number): Promise<CollectedPullRequest> {
    const [found] = await sources.pullRequests(repository.repository, { number })
    if (!found) throw notFound("This pull request was not collected")
    return found
  }

  async function documentAt(name: string): Promise<Document> {
    const [found] = await sources.documents(name)
    if (!found) throw notFound("There is no document with this name")
    return found
  }

  async function versionAt(name: string, number: number): Promise<{ document: Document; version: DocumentVersion }> {
    const document = await documentAt(name)
    const version = document.versions.find(({ version }) => version === number)
    if (!version) throw notFound("The document has no such version")
    return { document, version }
  }

  async function retry(key: DeliveryKey, processing: Processing, origin: Origin | null): Promise<void> {
    const refusal = retryRefusal(processing, origin, await present())
    if (refusal) throw conflict(refusal)
    if (!(await sources.retry(key))) throw conflict("There is nothing to retry")
  }

  // What a pull request and a version have in common.
  async function toProcessing(principal: Principal, processing: Processing, origin: Origin | null) {
    const { state, attempts, failure, settledAt } = processing
    const moment = await present()
    const allowedActions = retryActions(principal, processing, origin, moment)
    const view: IntakeProcessing = { state, attempts, failure: shownFailure(failure), settledAt, canRetry: allowedActions.length > 0 }
    return { status: processingStatus(processing, origin, moment), allowedActions, processing: view }
  }
  const countOf = async ({ state, operationId }: Processing) =>
    state === DeliveryState.Admitted ? (await sources.admittedBy(operationId!)).length : 0

  async function toRepository(principal: Principal, repository: Repository): Promise<RepositoryView> {
    const { isCollecting, ...rest } = repository
    const moment = await present()
    return {
      ...rest,
      url: `https://github.com/${repository.repository}`,
      status: repositoryStatus(repository, moment),
      allowedActions: repositoryActions(principal, repository, moment),
      isSyncing: isCollecting,
      syncEverySeconds: syncEverySeconds(),
      pausedUntil: pauseOf(repository, moment.now),
      nextSyncAt: nextSyncOf(repository, moment.now),
      failure: failureOf(repository, moment.now),
      backfill: backfillOf(repository),
    }
  }
  const syncEverySeconds = () => Math.ceil(sources.supported().syncEveryMs / 1_000)

  async function toPullRequest(principal: Principal, pullRequest: CollectedPullRequest, from: Repository): Promise<PullRequestView> {
    const { repository, number, processing, runsWhileDisabled: _, ...rest } = pullRequest
    return {
      ...rest,
      repository,
      number,
      url: `https://github.com/${repository}/pull/${number}`,
      ...(await toProcessing(principal, processing, originOf(pullRequest, from))),
      beliefCount: await countOf(processing),
    }
  }

  async function toVersion(principal: Principal, { guidance }: Document, version: DocumentVersion): Promise<DocumentVersionView> {
    const { mediaType: _, maintainedAt, processing, ...rest } = version
    const isAsked = guidance && processing.state === DeliveryState.Admitted
    return {
      ...rest,
      ...(await toProcessing(principal, processing, null)),
      beliefCount: await countOf(processing),
      maintenance: maintainedAt !== null ? "done" : isAsked ? "pending" : null,
    }
  }

  const toDocument = async (principal: Principal, document: Document): Promise<DocumentView> => ({
    ...document,
    allowedActions: documentActions(principal),
    versions: await Promise.all(document.versions.map(version => toVersion(principal, document, version))),
  })

  async function toLinkedFinding(ticketId: Id): Promise<AdmittedView["linkedFindings"][number]> {
    const found = await tickets.get(ticketId)
    if (found.status !== ReadStatus.Ok) throw new Error("A published Ticket is missing")
    const { ticket, resolution } = found.value
    return { ticketId, displayId: displayId(DisplayKind.Finding, ticketId), question: ticket.question, isResolved: resolution !== null }
  }

  async function admittedIn(key: DeliveryKey): Promise<AdmittedView> {
    const cognition = await sources.cognitionOf(key)
    if (!cognition) return { operationId: null, sources: [], beliefs: [], linkedFindings: [] }
    const { operationId, beliefs, findings } = cognition
    if (findings === null) throw new Error("Nothing looks up the findings")
    const cited = beliefs.flatMap(({ basis }) => basis.source_refs)
    return {
      operationId,
      sources: [...new Set(cited.map(({ source_id }) => source_id))].map(source_id => ({ source_id })),
      beliefs: beliefs.map(belief => ({
        ref: refOf(belief),
        claim: belief.claim,
        kind: belief.kind,
        locators: belief.basis.source_refs.flatMap(({ locator }) => locator ?? []),
        isActive: belief.state === BeliefState.Active,
      })),
      linkedFindings: await Promise.all(findings.map(toLinkedFinding)),
    }
  }

  const integration = (id: IntegrationId, reason: IntegrationReason, about: Pick<IntegrationView, "isConfigured" | "credential" | "note">): IntegrationView => ({
    id,
    ...about,
    worksWithoutCredential: true,
    state: INTEGRATION_REASONS[reason],
    reason,
  })

  function gitHubIntegration(credential: SecretState, all: Repository[]): IntegrationView {
    const shown = all.filter(({ archivedAt }) => archivedAt === null)
    const isConfigured = shown.length > 0
    const reason = (() => {
      if (!credential.isReadable) return "credential_unreadable"
      if (shown.some(repository => repository.enabled && isRefused(repository))) return "access_refused"
      return isConfigured ? "available" : "nothing_added"
    })()
    const publicOnly = "Without a token only public repositories are read, with a small rate limit."
    const note = {
      credential_unreadable: `The stored token cannot be read with the present SETTINGS_ENCRYPTION_KEY. Replace it. ${publicOnly}`,
      access_refused: credential.isSet ? "GitHub refuses at least one repository. Test the token and check its permissions." : `GitHub refuses at least one repository. ${publicOnly}`,
    }[reason as string]
    return integration(IntegrationId.GitHub, reason, { isConfigured, credential, note: note ?? (credential.isSet ? null : publicOnly) })
  }

  const handlers = guarded({
    async getIntakeCapabilities() {
      const { collection, documents } = sources.supported()
      const [credential, repositories, added] = await Promise.all([tokenState(), sources.repositories(), sources.documents()])
      const hasDocuments = added.length > 0
      return {
        github: { ...collection, syncEverySeconds: syncEverySeconds(), hasToken: credential.isSet },
        documents: { ...documents, formats: documents.formats.map(({ extensions, ...format }) => ({ ...format, extensions: [...extensions] })) },
        integrations: [
          gitHubIntegration(credential, repositories),
          integration(IntegrationId.Documents, hasDocuments ? "available" : "nothing_added", { isConfigured: hasDocuments, credential: null, note: null }),
        ],
      }
    },

    async listRepositories({ query: { archived = false }, principal }) {
      const listed = (await sources.repositories()).filter(({ archivedAt }) => (archivedAt !== null) === archived)
      return { repositories: await Promise.all(listed.map(repository => toRepository(principal, repository))) }
    },
    async addRepository({ body: { repository, continuousSync, history }, principal }) {
      const added = await sources.addRepository(repository, { continuousSync, history: history && datesOf(history) })
      try {
        return await toRepository(principal, await sources.checkAccess(added.repository))
      } catch (error) {
        if (!(error instanceof OperationError)) throw error
        // GitHub gave no answer about it. It was added all the same, and the answer shows what is known.
        return toRepository(principal, (await sources.repository(added.repository))!)
      }
    },
    getRepository: async ({ params, principal }) => toRepository(principal, await repositoryAt(params)),
    // Asking for the state that it has is no conflict and changes nothing, with one exception: disabling again also holds what was
    // imported since. The same goes for archiving and restoring.
    async setRepository({ params, body, principal }) {
      const known = await repositoryAt(params)
      if ("continuousSync" in body) {
        const { continuousSync } = body
        if (known.continuousSync === continuousSync) return toRepository(principal, known)
        const { repository } = await repositoryFor(continuousSync ? RepositoryAction.EnableSync : RepositoryAction.DisableSync, params)
        return toRepository(principal, await sources.setContinuousSync(repository, continuousSync))
      }
      const { enabled } = body
      if (enabled && known.enabled) return toRepository(principal, known)
      if (!enabled && !known.enabled) return toRepository(principal, await sources.setEnabled(known.repository, false))
      const { repository } = await repositoryFor(enabled ? RepositoryAction.Enable : RepositoryAction.Disable, params)
      return toRepository(principal, await sources.setEnabled(repository, enabled))
    },
    async archiveRepository({ params, principal }) {
      const { repository } = await repositoryAt(params)
      return toRepository(principal, await sources.setArchived(repository, true))
    },
    async restoreRepository({ params, principal }) {
      const { repository } = await repositoryAt(params)
      return toRepository(principal, await sources.setArchived(repository, false))
    },
    async checkRepository({ params, principal }) {
      const { repository } = await repositoryFor(RepositoryAction.CheckAccess, params)
      return toRepository(principal, await sources.checkAccess(repository))
    },
    async syncRepository({ params, principal }) {
      const { repository } = await repositoryFor(RepositoryAction.Sync, params)
      return toRepository(principal, await sources.sync(repository))
    },
    async backfillRepository({ params, body, principal }) {
      const { repository } = await repositoryFor(RepositoryAction.Backfill, params)
      return toRepository(principal, await sources.backfill(repository, datesOf(body)))
    },
    async listPullRequests({ params, query: { state, limit, offset }, principal }) {
      const repository = await repositoryAt(params)
      const found = await sources.pullRequests(repository.repository, { state, limit, offset })
      const { pending, admitted, empty, failed } = repository.pullRequests
      return {
        items: await Promise.all(found.map(pullRequest => toPullRequest(principal, pullRequest, repository))),
        total: state ? repository.pullRequests[state] : pending + admitted + empty + failed,
        limit,
        offset,
      }
    },
    async getPullRequest({ params, principal }) {
      const repository = await repositoryAt(params)
      const pullRequest = await pullRequestAt(repository, params.number)
      return { pullRequest: await toPullRequest(principal, pullRequest, repository), admitted: await admittedIn(pullRequest) }
    },
    async retryPullRequest({ params, principal }) {
      const repository = await repositoryAt(params)
      const pullRequest = await pullRequestAt(repository, params.number)
      await retry(pullRequest, pullRequest.processing, originOf(pullRequest, repository))
      return toPullRequest(principal, await pullRequestAt(repository, params.number), repository)
    },
    async importPullRequest({ body: { url, headRevision }, principal }) {
      const { pullRequest, repository, isNew } = await sources.importPullRequest(parsePullRequestUrl(url), { headRevision })
      return { pullRequest: await toPullRequest(principal, pullRequest, repository), isNew }
    },

    async listDocuments({ principal }) {
      const documents = await sources.documents()
      return { documents: await Promise.all(documents.map(document => toDocument(principal, document))) }
    },
    async previewDocument({ body: { name, ...content } }) {
      const { mediaType: _, ...preview } = await sources.preview(inputOf(name, content))
      return preview
    },
    async addDocument({ body: { name, guidance, ...content }, principal }) {
      await sources.addDocument({ ...inputOf(name, content), guidance })
      return toDocument(principal, await documentAt(name))
    },
    getDocument: async ({ params, principal }) => toDocument(principal, await documentAt(params.document)),
    async setDocument({ params: { document }, body: { guidance }, principal }) {
      const { name } = await documentAt(document)
      return toDocument(principal, await sources.setGuidance(name, guidance))
    },
    async addDocumentVersion({ params: { document }, body, principal }) {
      const { name } = await documentAt(document)
      await sources.addVersion(inputOf(name, body))
      return toDocument(principal, await documentAt(name))
    },
    async getDocumentVersion({ params, principal }) {
      const { document, version } = await versionAt(params.document, params.version)
      const key = { document: document.name, version: version.version }
      return { version: await toVersion(principal, document, version), text: await sources.versionText(key), admitted: await admittedIn(key) }
    },
    async compareDocumentVersions({ params, query }) {
      const [{ document, version: from }, { version: to }] = await Promise.all([versionAt(params.document, query.from), versionAt(params.document, query.to)])
      const { endsWithLineFeed, ...comparison } = await sources.compare(document.name, { from: from.version, to: to.version, context: query.context })
      const toCompared = ({ version, format, contentHash, lines, bytes, addedAt }: DocumentVersion, endsWithLineFeed: boolean) => ({ version, format, contentHash, lines, bytes, addedAt, endsWithLineFeed })
      return { document: document.name, from: toCompared(from, endsWithLineFeed.from), to: toCompared(to, endsWithLineFeed.to), ...comparison }
    },
    async retryDocumentVersion({ params, principal }) {
      const { version } = await versionAt(params.document, params.version)
      await retry({ document: version.document, version: version.version }, version.processing, null)
      const retried = await versionAt(params.document, params.version)
      return toVersion(principal, retried.document, retried.version)
    },
  })
  return {
    handlers,
    async recordOf(principal, key) {
      const repository = await sources.repository(key.repository)
      const [found] = repository ? await sources.pullRequests(repository.repository, { number: key.number }) : []
      return found ? toPullRequest(principal, found, repository!) : null
    },
  }
}

// What the activity reads of this module: one event per pull request and document version that is over.
export function createIntakeActivity(sources: Pick<Sources, "history" | "historyCount">) {
  return {
    type: ActivityType.Intake,
    count: () => sources.historyCount(),
    async latest(limit: number): Promise<ActivityEvent[]> {
      const events = await sources.history(limit)
      return events.map(({ id, settledAt, state, subject, beliefs }) => {
        const isPullRequest = "repository" in subject
        return {
          id: `intake:${id}`,
          type: ActivityType.Intake,
          at: settledAt,
          actor: isPullRequest ? PROVIDER_ACTORS.pullRequest : PROVIDER_ACTORS.text,
          headline: isPullRequest ? subject.title : subject.document,
          outcome: state,
          judgmentId: null,
          ticketIds: [],
          beliefs,
          intake: isPullRequest ? { repository: subject.repository, number: subject.number } : subject,
        }
      })
    },
  }
}

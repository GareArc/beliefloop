import { type Id, isCurrent, OperationError, ReadStatus, type TicketReader } from "../../contracts"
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
  type INTAKE_OPERATIONS,
  type PullRequestView,
  type RepositoryView,
} from "../../contracts/http"
import { PROVIDER_ACTORS } from "../modules/ingestion"
import {
  type CollectedPullRequest,
  type DeliveryKey,
  DeliveryState,
  type Document,
  type DocumentInput,
  type DocumentVersion,
  NameTaken,
  type Processing,
  type Repository,
  type Sources,
} from "../modules/sources"

export type IntakePorts = {
  sources: Sources
  tickets: Pick<TicketReader, "get">
  // Whether the server has a token for GitHub, and nothing else about it.
  hasToken: boolean
  now(): Date
}

type Path = { owner: string; name: string }
type Content = { format?: DocumentInput["format"]; content: { text: string } | { base64: string } }

const notFound = (message: string) => new ApiError(ApiErrorCode.NotFound, message)
const conflict = (message: string) => new ApiError(ApiErrorCode.Conflict, message)

const inputOf = (name: string, { format, content }: Content): DocumentInput => ({
  name,
  format,
  content: "text" in content ? content.text : new Uint8Array(Buffer.from(content.base64, "base64")),
})

// Data sources over HTTP. No operation waits for a collection or a model. Only an access check waits for GitHub, and
// `sources` bounds it.
export function createIntakeService({ sources, tickets, hasToken, now }: IntakePorts): Handlers<typeof INTAKE_OPERATIONS> {
  async function repositoryAt({ owner, name }: Path): Promise<Repository> {
    const found = await sources.repository(`${owner}/${name}`)
    if (!found) throw notFound("This repository is not configured")
    return found
  }

  async function enabledRepository(path: Path): Promise<Repository> {
    const found = await repositoryAt(path)
    if (!found.enabled) throw conflict("The collection of this repository is disabled")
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

  // One that waits after a failure can be tried at once. One that waits for its first attempt, or runs, needs nothing.
  const canRetry = ({ state, failure, isRunning }: Processing) =>
    !sources.isHalted() && (state === DeliveryState.Failed || (state === DeliveryState.Pending && failure !== null && !isRunning))

  async function retry(key: DeliveryKey, processing: Processing): Promise<void> {
    if (sources.isHalted()) throw conflict("Nothing is processed until the model configuration is corrected and the server restarts")
    if (!canRetry(processing) || !(await sources.retry(key))) throw conflict("There is nothing to retry")
  }

  const toProcessing = (processing: Processing, isHeld = false) => {
    const { state, attempts, failure, settledAt } = processing
    return { state, attempts, failure, settledAt, canRetry: !isHeld && canRetry(processing) }
  }
  const countOf = async ({ state, operationId }: Processing) =>
    state === DeliveryState.Admitted ? (await sources.admittedBy(operationId!)).length : 0

  function toRepository(repository: Repository): RepositoryView {
    const { isCollecting, nextSyncAt, pausedUntil: pause, ...rest } = repository
    // A pause that is over stays recorded until the next collection.
    const pausedUntil = pause !== null && pause > now().toISOString() ? pause : null
    const due = pausedUntil !== null && pausedUntil > nextSyncAt ? pausedUntil : nextSyncAt
    return { ...rest, isSyncing: isCollecting, pausedUntil, nextSyncAt: rest.enabled && !isCollecting ? due : null }
  }

  async function toPullRequest(pullRequest: CollectedPullRequest, { enabled }: Repository): Promise<PullRequestView> {
    const { repository, number, processing, ...rest } = pullRequest
    return {
      ...rest,
      repository,
      number,
      url: `https://github.com/${repository}/pull/${number}`,
      processing: toProcessing(processing, !enabled),
      beliefCount: await countOf(processing),
    }
  }

  async function toVersion({ guidance }: Document, version: DocumentVersion): Promise<DocumentVersionView> {
    const { mediaType: _, maintainedAt, processing, ...rest } = version
    const isAsked = guidance && processing.state === DeliveryState.Admitted
    return {
      ...rest,
      processing: toProcessing(processing),
      beliefCount: await countOf(processing),
      maintenance: maintainedAt !== null ? "done" : isAsked ? "pending" : null,
    }
  }

  const toDocument = async (document: Document): Promise<DocumentView> => ({
    ...document,
    versions: await Promise.all(document.versions.map(version => toVersion(document, version))),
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
    const cited = beliefs.flatMap(({ belief }) => belief.basis.source_refs)
    return {
      operationId,
      sources: [...new Set(cited.map(({ source_id }) => source_id))].map(source_id => ({ source_id })),
      beliefs: beliefs.map(read => ({
        ref: { belief_id: read.belief.id, revision: read.belief.revision },
        claim: read.belief.claim,
        kind: read.belief.kind,
        locators: read.belief.basis.source_refs.flatMap(({ locator }) => locator ?? []),
        isActive: isCurrent(read),
      })),
      linkedFindings: await Promise.all(findings.map(toLinkedFinding)),
    }
  }

  return {
    async getIntakeCapabilities() {
      const { collection, documents, syncEveryMs } = sources.supported()
      return {
        github: { ...collection, syncEverySeconds: Math.ceil(syncEveryMs / 1_000), hasToken },
        documents: { ...documents, formats: documents.formats.map(({ extensions, ...format }) => ({ ...format, extensions: [...extensions] })) },
      }
    },

    listRepositories: async () => ({ repositories: (await sources.repositories()).map(toRepository) }),
    async addRepository({ body: { repository } }) {
      const added = await sources.addRepository(repository)
      try {
        return toRepository(await sources.checkAccess(added.repository))
      } catch (error) {
        if (!(error instanceof OperationError)) throw error
        // GitHub gave no answer about it. It was added all the same, and the answer shows what is known.
        return toRepository((await sources.repository(added.repository))!)
      }
    },
    getRepository: async ({ params }) => toRepository(await repositoryAt(params)),
    async setRepository({ params, body: { enabled } }) {
      const { repository } = await repositoryAt(params)
      return toRepository(await sources.setEnabled(repository, enabled))
    },
    async checkRepository({ params }) {
      const { repository } = await repositoryAt(params)
      return toRepository(await sources.checkAccess(repository))
    },
    async syncRepository({ params }) {
      const { repository } = await enabledRepository(params)
      return toRepository(await sources.sync(repository))
    },
    async backfillRepository({ params, body: { since } }) {
      const { repository } = await enabledRepository(params)
      if (since > now().toISOString()) throw new ApiError(ApiErrorCode.InvalidInput, "Nothing was merged since a date in the future")
      return toRepository(await sources.backfill(repository, { since: new Date(since) }))
    },
    async listPullRequests({ params, query: { state, limit, offset } }) {
      const repository = await repositoryAt(params)
      const found = await sources.pullRequests(repository.repository, { state, limit, offset })
      const { pending, admitted, empty, failed } = repository.pullRequests
      return {
        items: await Promise.all(found.map(pullRequest => toPullRequest(pullRequest, repository))),
        total: state ? repository.pullRequests[state] : pending + admitted + empty + failed,
        limit,
        offset,
      }
    },
    async getPullRequest({ params }) {
      const repository = await repositoryAt(params)
      const pullRequest = await pullRequestAt(repository, params.number)
      return { pullRequest: await toPullRequest(pullRequest, repository), admitted: await admittedIn(pullRequest) }
    },
    async retryPullRequest({ params }) {
      const repository = await enabledRepository(params)
      const pullRequest = await pullRequestAt(repository, params.number)
      await retry(pullRequest, pullRequest.processing)
      return toPullRequest(await pullRequestAt(repository, params.number), repository)
    },

    listDocuments: async () => ({ documents: await Promise.all((await sources.documents()).map(toDocument)) }),
    async previewDocument({ body: { name, ...content } }) {
      const { mediaType: _, ...preview } = await sources.preview(inputOf(name, content))
      return preview
    },
    async addDocument({ body: { name, guidance, ...content } }) {
      try {
        await sources.addDocument({ ...inputOf(name, content), guidance })
      } catch (error) {
        if (error instanceof NameTaken) throw conflict(error.message)
        throw error
      }
      return toDocument(await documentAt(name))
    },
    getDocument: async ({ params }) => toDocument(await documentAt(params.document)),
    async setDocument({ params: { document }, body: { guidance } }) {
      const { name } = await documentAt(document)
      return toDocument(await sources.setGuidance(name, guidance))
    },
    async addDocumentVersion({ params: { document }, body }) {
      const { name } = await documentAt(document)
      await sources.addVersion(inputOf(name, body))
      return toDocument(await documentAt(name))
    },
    async getDocumentVersion({ params }) {
      const { document, version } = await versionAt(params.document, params.version)
      const key = { document: document.name, version: version.version }
      return { version: await toVersion(document, version), text: await sources.versionText(key), admitted: await admittedIn(key) }
    },
    async retryDocumentVersion({ params }) {
      const { version } = await versionAt(params.document, params.version)
      await retry({ document: version.document, version: version.version }, version.processing)
      const retried = await versionAt(params.document, params.version)
      return toVersion(retried.document, retried.version)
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

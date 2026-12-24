import {
  type BeliefRead,
  type BeliefRef,
  type CanonicalReader,
  type Commit,
  type Id,
  type LifecycleManager,
  OperationError,
  OperationErrorCode,
  ReadStatus,
  Timestamp,
} from "../../../contracts"
import type { Clock } from "../../shared/clock"
import type { Log } from "../../shared/log"
import type { Ingestion } from "../ingestion"
import { createCollector } from "./collector"
import { type DocumentInput, type DocumentPreview, previewDocument, SUPPORTED_DOCUMENTS } from "./documents"
import {
  AccessRefused,
  AccessStatus,
  type AddedVersion,
  COLLECTED_BRANCH,
  type CollectedPullRequest,
  DeliveryState,
  type Document,
  type FindingLookup,
  type GitHubReader,
  type IntakeStore,
  isSameContent,
  RateLimited,
  type Repository,
  type VersionKey,
} from "./ports"
import { createWorker } from "./worker"

// What GitHub collection does and does not do, so that no surface offers a switch without an effect.
export const SUPPORTED_COLLECTION = {
  branch: COLLECTED_BRANCH,
  mergedPullRequests: true,
  scheduledSync: true,
  manualSync: true,
  backfill: true,
  retry: true,
  openPullRequests: false,
  draftPullRequests: false,
  otherBranches: false,
  relevanceFilter: false,
  webhooks: false,
} as const

export type SourcesPolicy = {
  syncEveryMs: number
  overlapMs: number
  attempts: number
  retryDelayMs: number
  leaseMs: number
  concurrentDeliveries: number
}

// Starting values. A lease outlasts any single call to GitHub or the database.
export const DEFAULT_SOURCES_POLICY: SourcesPolicy = {
  syncEveryMs: 5 * 60_000,
  overlapMs: 60 * 60_000,
  attempts: 3,
  retryDelayMs: 60_000,
  leaseMs: 120_000,
  concurrentDeliveries: 2,
}

export type SourcesPorts = {
  store: IntakeStore
  github: GitHubReader
  ingestion: Pick<Ingestion, "pullRequest" | "text">
  canonical: Pick<LifecycleManager, "findCommit"> & Pick<CanonicalReader, "get">
  clock: Clock
  log: Log
  policy?: Partial<SourcesPolicy>
  // Without it, findings are unknown.
  findings?: FindingLookup
}

export type DeliveryKey = { repository: string; number: number } | VersionKey

// What one pull request or one document version brought in. Each evidence locator is a line range of its own Source.
export type AdmittedCognition = {
  operationId: Id
  beliefs: BeliefRead[]
  // Tickets that cite these Beliefs. Null while nothing can look them up, which does not mean that there are none.
  findings: Id[] | null
}

// One admitted version of a guidance document. Its new Beliefs are the targets of one maintenance task.
export type Maintenance = VersionKey & { operationId: Id; beliefs: BeliefRef[] }

export type Drained = Record<Exclude<DeliveryState, "pending">, number> & { pending: number; halted: boolean }

export type Sources = {
  supported(): { collection: typeof SUPPORTED_COLLECTION; documents: typeof SUPPORTED_DOCUMENTS }

  // Starts enabled and collects what is merged from now on. Earlier pull requests need a backfill.
  addRepository(repository: string): Promise<Repository>
  // Disabling stops the collection and holds the pull requests whose diff was not read yet. What was admitted stays.
  // Enabling again also collects what was merged meanwhile.
  setEnabled(repository: string, enabled: boolean): Promise<Repository>
  // Asks GitHub now. Works for a disabled repository too, and switches nothing.
  checkAccess(repository: string): Promise<Repository>
  // Both let the next poll of any process collect at once.
  sync(repository: string): Promise<Repository>
  backfill(repository: string, options?: { since?: Date }): Promise<Repository>
  repositories(): Promise<Repository[]>
  // Every pull request that was found, the last merged first.
  pullRequests(repository: string): Promise<CollectedPullRequest[]>

  preview(input: DocumentInput): Promise<DocumentPreview>
  // The same name with the same content gives the version that is there. With other content it is refused, because a new
  // version has to be asked for.
  addDocument(input: DocumentInput & { guidance?: boolean }): Promise<AddedVersion>
  // The content of the newest version again is no new version.
  addVersion(input: DocumentInput): Promise<AddedVersion>
  setGuidance(document: string, guidance: boolean): Promise<Document>
  documents(): Promise<Document[]>
  // The exact text whose lines the evidence of this version names.
  versionText(key: VersionKey): Promise<string>

  // Null unless it was admitted.
  cognitionOf(key: DeliveryKey): Promise<AdmittedCognition | null>
  // Tries a failed or waiting one again now, with a new set of attempts. False if there is nothing to retry.
  retry(key: DeliveryKey): Promise<boolean>

  // The handoff to Dream: admitted versions of documents that are guidance now, until each is acknowledged, the oldest
  // first. Nothing else ever appears here.
  pendingMaintenance(): Promise<Maintenance[]>
  // False if it is not pending.
  acknowledge(key: VersionKey): Promise<boolean>

  // Collects what is due and starts work on what waits, without waiting for that work.
  poll(): Promise<void>
  // Collects and works until nothing is due. What waits for a retry, a pause or an enabled repository stays pending.
  drain(): Promise<Drained>
  // Cancels the work and gives it back.
  stop(): Promise<void>
}

const invalid = (message: string) => new OperationError(OperationErrorCode.InvalidInput, message)

// GitHub ignores case in these names, and one repository must not become two.
function toRepository(text: string): string {
  const [owner, name, ...rest] = text.split("/")
  const isName = (part = "") => /^[\w.-]+$/.test(part) && !/^\.+$/.test(part)
  if (!isName(owner) || !isName(name) || rest.length > 0) throw invalid("A repository is named <owner>/<name>")
  return text.toLowerCase()
}

export const pullRequestDeliveryId = (repository: string, number: number): Id => `pull-request/${repository}/${number}`
// An ID holds no space, and a document name can.
export const documentDeliveryId = ({ document, version }: VersionKey): Id => `document/${encodeURIComponent(document)}/${version}`

const deliveryIdOf = (key: DeliveryKey) =>
  "repository" in key ? pullRequestDeliveryId(toRepository(key.repository), key.number) : documentDeliveryId(key)

export function createSources(ports: SourcesPorts): Sources {
  const { store, github, ingestion, canonical, clock, log, findings } = ports
  const policy = { ...DEFAULT_SOURCES_POLICY, ...ports.policy }
  const stopping = new AbortController()
  const { signal: stop } = stopping
  const collector = createCollector({ store, github, clock, log, policy, stop })
  const worker = createWorker({
    store,
    github,
    ingestion,
    lifecycle: canonical,
    clock,
    log,
    policy: { ...policy, accessRetryMs: policy.syncEveryMs },
    stop,
  })
  const workers = new Set<Promise<void>>()
  let failing = false

  async function repositoryOf(repository: string, isKnown = true): Promise<Repository> {
    const found = isKnown && (await store.repositories()).find(known => known.repository === repository)
    if (!found) throw invalid(`The repository ${repository} was not added`)
    return found
  }

  async function enabledRepository(text: string): Promise<string> {
    const { repository, enabled } = await repositoryOf(toRepository(text))
    if (!enabled) throw invalid(`The collection of ${repository} is disabled`)
    return repository
  }

  async function add(input: DocumentInput, save: (preview: DocumentPreview) => Promise<AddedVersion | null>, refusal: string) {
    const preview = await previewDocument(input)
    const added = await save(preview)
    if (!added) throw invalid(refusal)
    return added
  }

  async function commitOf(operationId: Id): Promise<Commit> {
    const found = await canonical.findCommit(operationId)
    if (found.status === ReadStatus.Ok) return found.value
    throw new Error(`The admitted operation ${operationId} has no commit`)
  }
  const createdBy = ({ changes }: Commit) => changes.map(({ after }) => after)

  async function findOperation(key: DeliveryKey): Promise<Id | null> {
    const processing =
      "repository" in key
        ? (await store.pullRequests(toRepository(key.repository))).find(({ number }) => number === key.number)?.processing
        : (await store.documents(key.document))[0]?.versions.find(({ version }) => version === key.version)?.processing
    if (!processing) throw invalid("There is no such pull request or document version")
    return processing.state === DeliveryState.Admitted ? processing.operationId : null
  }

  // One line when the storage starts to fail and one when it works again.
  async function watchStorage(run: () => Promise<void>): Promise<void> {
    try {
      await run()
      if (failing) log("sources_resumed")
      failing = false
    } catch (error) {
      if (!failing) log("sources_interrupted", { code: error instanceof OperationError ? error.code : "defect" })
      failing = true
    }
  }

  function hire(): void {
    while (workers.size < policy.concurrentDeliveries && !stop.aborted && !worker.isHalted()) {
      const working = watchStorage(() => worker.work()).finally(() => workers.delete(working))
      workers.add(working)
    }
  }

  return {
    supported: () => ({ collection: SUPPORTED_COLLECTION, documents: SUPPORTED_DOCUMENTS }),

    async addRepository(text) {
      const repository = toRepository(text)
      await store.addRepository(repository, clock.now())
      return repositoryOf(repository)
    },
    async setEnabled(text, enabled) {
      const repository = toRepository(text)
      return repositoryOf(repository, await store.setEnabled(repository, enabled, clock.now()))
    },
    async checkAccess(text) {
      const { repository } = await repositoryOf(toRepository(text))
      try {
        await github.checkAccess(repository, stop)
        await store.recordAccess(repository, AccessStatus.Authorized, clock.now())
      } catch (error) {
        if (error instanceof AccessRefused) await store.recordAccess(repository, error.status, clock.now())
        else if (error instanceof RateLimited) {
          await store.pause(repository, { until: error.resumeAt, failure: error.toFailure(), now: clock.now() })
          throw error
        } else throw error
      }
      return repositoryOf(repository)
    },
    async sync(text) {
      const repository = await enabledRepository(text)
      return repositoryOf(repository, await store.requestSync(repository, clock.now()))
    },
    async backfill(text, { since } = {}) {
      const repository = await enabledRepository(text)
      const from = since ? Timestamp.parse(since.toISOString()) : null
      return repositoryOf(repository, await store.requestBackfill(repository, from, clock.now()))
    },
    repositories: () => store.repositories(),
    pullRequests: async repository => store.pullRequests(toRepository(repository)),

    preview: previewDocument,
    addDocument: input =>
      add(
        input,
        async preview => {
          const created = await store.createDocument(preview.name, input.guidance ?? false, preview, clock.now())
          if (created) return created
          const newest = (await store.documents(preview.name))[0]?.versions[0]
          return newest && isSameContent(newest, preview) ? { document: preview.name, version: newest.version, created: false } : null
        },
        "A document with this name and other content exists. Add a version to it instead.",
      ),
    addVersion: input =>
      add(input, preview => store.addVersion(preview.name, preview, clock.now()), "There is no document with this name"),
    async setGuidance(name, guidance) {
      if (!(await store.setGuidance(name, guidance))) throw invalid("There is no document with this name")
      return (await store.documents(name))[0]!
    },
    documents: () => store.documents(),
    async versionText(key) {
      const text = await store.versionText(key)
      if (text === null) throw invalid("There is no such document version")
      return text
    },

    async cognitionOf(key) {
      const operationId = await findOperation(key)
      if (!operationId) return null
      const refs = createdBy(await commitOf(operationId))
      const beliefs = await Promise.all(
        refs.map(async ref => {
          const read = await canonical.get(ref)
          if (read.status === ReadStatus.Ok) return read.value
          throw new Error("A committed Belief is missing")
        }),
      )
      return { operationId, beliefs, findings: findings ? await findings.citing(refs) : null }
    },
    retry: async key => store.retryDelivery(deliveryIdOf(key), clock.now()),

    async pendingMaintenance() {
      const waiting = await store.unmaintained()
      return Promise.all(waiting.map(async entry => ({ ...entry, beliefs: createdBy(await commitOf(entry.operationId)) })))
    },
    acknowledge: key => store.acknowledge(key, clock.now()),

    async poll() {
      hire()
      await watchStorage(() => collector.collectDue())
      hire()
    },
    async drain() {
      const settled = { admitted: 0, empty: 0, failed: 0 }
      await collector.collectDue()
      const count = (state: keyof typeof settled) => void (settled[state] += 1)
      await Promise.all(Array.from({ length: policy.concurrentDeliveries }, () => worker.work(count)))
      return { ...settled, pending: await store.countPending(), halted: worker.isHalted() }
    },
    async stop() {
      stopping.abort(new OperationError(OperationErrorCode.Cancelled, "The application is stopping"))
      await Promise.all(workers)
    },
  }
}

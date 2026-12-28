import {
  type Belief,
  type BeliefRef,
  type CanonicalReader,
  type Commit,
  type Id,
  type LifecycleManager,
  OperationError,
  OperationErrorCode,
  ReadStatus,
  type Source,
  Timestamp,
} from "@beliefloop/contracts"
import { type Clock, within } from "../../shared/clock"
import type { Log } from "../../shared/log"
import type { RankedRows } from "../../shared/ranked"
import { type PaidWork, UNSUPERVISED } from "../../shared/paid-work"
import { type Ingestion, sourceIdOf } from "../ingestion"
import { createCollector } from "./collector"
import { compareTexts, type TextComparison } from "./comparison"
import { type DocumentInput, type DocumentPreview, previewDocument, SUPPORTED_DOCUMENTS } from "./documents"
import {
  AccessRefused,
  AccessStatus,
  type AddedVersion,
  COLLECTED_BRANCH,
  type CollectedPullRequest,
  DeliveryState,
  type Document,
  type DocumentSearch,
  type FindingLookup,
  type GitHubAccount,
  type GitHubReader,
  type IntakeStore,
  isSameContent,
  NameTaken,
  type Processing,
  type PullRequestQuery,
  RateLimited,
  type RemoteRepositories,
  type RemoteRepository,
  type Repository,
  type SettledDelivery,
  StateConflict,
  type SyncRecord,
  type TokenLimit,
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
  // A person waits for it, so it is shorter than any other call and than the idle limit of the HTTP server.
  accessCheckMs: number
}

// Starting values. A lease outlasts any single call to GitHub or the database.
export const DEFAULT_SOURCES_POLICY: SourcesPolicy = {
  syncEveryMs: 5 * 60_000,
  overlapMs: 60 * 60_000,
  attempts: 3,
  retryDelayMs: 60_000,
  leaseMs: 120_000,
  concurrentDeliveries: 2,
  accessCheckMs: 8_000,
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
  paidWork?: PaidWork
  // Changes with every change of the GitHub token. Without it, the token is fixed.
  credentialVersion?: () => Promise<number>
  // How often every enabled repository is read, if somebody can change it. Otherwise the policy says it.
  syncEveryMs?: () => Promise<number>
}

export type DeliveryKey = { repository: string; number: number } | VersionKey

// A whole repository or document, or one pull request or version of it.
export type CaptureSubject = { repository: string; number?: number } | { document: string; version?: number }

// What one pull request or one document version brought in. Each evidence locator is a line range of its own Source.
export type AdmittedCognition = {
  operationId: Id
  // As they are now.
  beliefs: Belief[]
  // Tickets that cite these Beliefs. Null while nothing can look them up, which does not mean that there are none.
  findings: Id[] | null
}

// One admitted version of a guidance document. Its new Beliefs are the targets of one maintenance task.
export type Maintenance = VersionKey & { operationId: Id; beliefs: BeliefRef[] }

export type IntakeEvent = SettledDelivery & { beliefs: BeliefRef[] }

export type Drained = Record<Exclude<DeliveryState, "pending">, number> & {
  pending: number
  halted: boolean
  // Only if an Admin paused paid calls. Then what is pending waits for the release.
  paused?: true
}

export type Sources = {
  // The interval is as it was when the repositories were last read.
  supported(): { collection: typeof SUPPORTED_COLLECTION; documents: typeof SUPPORTED_DOCUMENTS; syncEveryMs: number }

  // Starts enabled and collects what is merged from now on. Earlier pull requests need a backfill. One that was added
  // before, in any letter case, stays as it is. An archived one is refused with `StateConflict`, because adding starts a
  // collection and restoring does not.
  addRepository(repository: string): Promise<Repository>
  // Disabling stops the collection and holds the pull requests whose diff was not read yet. What was admitted stays.
  // Enabling again also collects what was merged meanwhile. An archived one cannot be enabled: `StateConflict`.
  setEnabled(repository: string, enabled: boolean): Promise<Repository>
  // Archiving also disables, and everything that was collected stays. Restoring leaves the repository disabled, so that
  // nobody starts a collection by accident.
  setArchived(repository: string, archived: boolean): Promise<Repository>
  // Asks GitHub now, in bounded time. Works for a disabled repository too, and switches nothing.
  checkAccess(repository: string): Promise<Repository>
  // Asks GitHub in bounded time whether it knows this token. Rejects with `AccessRefused` if it does not.
  checkToken(token: string): Promise<TokenLimit>
  // These three ask GitHub in bounded time with the present token and change nothing, whatever the answer is.
  account(): Promise<GitHubAccount>
  visibleRepositories(query: { page: number; limit: number }): Promise<RemoteRepositories>
  inspect(repository: string): Promise<RemoteRepository>
  // Another token applies from now on. What GitHub refused or limited is read again with the next poll of any process.
  tokenChanged(): Promise<void>
  // Both let the next poll of any process collect at once, and refuse a disabled repository with `StateConflict`.
  sync(repository: string): Promise<Repository>
  backfill(repository: string, options?: { since?: Date }): Promise<Repository>
  repositories(): Promise<Repository[]>
  // Null if it was not added.
  repository(name: string): Promise<Repository | null>
  // Every pull request that was found, the last merged first.
  pullRequests(repository: string, query?: PullRequestQuery): Promise<CollectedPullRequest[]>
  // How the last readings of its listing went, the last begun first, and which of them found a pull request.
  syncs(repository: string, page: { limit: number; offset: number }): Promise<{ items: SyncRecord[]; total: number }>
  syncThatFound(repository: string, number: number): Promise<Omit<SyncRecord, "pullRequests"> | null>

  preview(input: DocumentInput): Promise<DocumentPreview>
  // The same name with the same content gives the version that is there. With other content it is refused, because a new
  // version has to be asked for: `NameTaken`.
  addDocument(input: DocumentInput & { guidance?: boolean }): Promise<AddedVersion>
  // The content of the newest version again is no new version. It keeps the format of that version unless it names one.
  addVersion(input: DocumentInput): Promise<AddedVersion>
  setGuidance(document: string, guidance: boolean): Promise<Document>
  // All of them by name, or the one with this name.
  documents(name?: string): Promise<Document[]>
  searchDocuments(query: DocumentSearch): Promise<RankedRows>
  // Of the newest version of each, a part of the line that holds the most of these words, as it stands there. One without
  // any of them is left out.
  linesOf(documents: string[], words: string[]): Promise<Map<string, string>>
  // The exact text whose lines the evidence of this version names.
  versionText(key: VersionKey): Promise<string>
  // What changed from one version to another, in either direction. Both are exact.
  compare(document: string, versions: { from: number; to: number; context: number }): Promise<TextComparison & { isIdentical: boolean; endsWithLineFeed: { from: boolean; to: boolean } }>

  // Null unless it was admitted.
  cognitionOf(key: DeliveryKey): Promise<AdmittedCognition | null>
  // The Beliefs that one admitted operation created.
  admittedBy(operationId: Id): Promise<BeliefRef[]>
  // The captures behind what was admitted, which evidence cites. Empty if there is none or no such record.
  capturesOf(subject: CaptureSubject): Promise<Id[]>
  // The pull request or document version that this is the capture of. Null for any other Source.
  recordOf(source: Pick<Source, "id" | "origin">): Promise<DeliveryKey | null>
  // Every pull request and document version that is over, whatever came of it, the last settled first. `beliefs` is what
  // was admitted. A disabled repository stays in it.
  history(limit: number): Promise<IntakeEvent[]>
  historyCount(): Promise<number>
  // Tries a failed or waiting one again now, with a new set of attempts. False if there is nothing to retry.
  retry(key: DeliveryKey): Promise<boolean>

  // The handoff to Dream: admitted versions of documents that are guidance now, until each is acknowledged, the oldest
  // first. Nothing else ever appears here.
  pendingMaintenance(): Promise<Maintenance[]>
  // Records that the check is done, also if the document stopped being guidance meanwhile. False if it was not admitted or
  // was acknowledged before.
  acknowledge(key: VersionKey): Promise<boolean>

  // Whether a wrong or missing model configuration holds up the deliveries in this process, until it changes. What waits
  // stays pending.
  isHalted(): boolean
  // Starts to collect what is due and to work on what waits, and waits for neither. A long backfill therefore holds up no
  // document. A pause of paid calls holds up the deliveries, and not the collection, which costs no model call.
  poll(): Promise<void>
  // Collects and works until nothing is due. What waits for a retry, a pause or an enabled repository stays pending.
  drain(): Promise<Drained>
  // Cancels the work and gives it back.
  stop(): Promise<void>
}

const invalid = (message: string) => new OperationError(OperationErrorCode.InvalidInput, message)

// GitHub ignores case in these names, and one repository must not become two.
function isRepository(text: string): boolean {
  const [owner, name, ...rest] = text.split("/")
  const isName = (part = "") => /^[\w.-]+$/.test(part) && !/^\.+$/.test(part)
  return isName(owner) && isName(name) && rest.length === 0
}
function toRepository(text: string): string {
  if (!isRepository(text)) throw invalid("A repository is named <owner>/<name>")
  return text.toLowerCase()
}
// Both a pull request and a version count from 1, in what the store holds as a 32-bit integer.
const isNumber = (number: number) => Number.isInteger(number) && number > 0 && number < 2 ** 31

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
    policy: {
      ...policy,
      get accessRetryMs() {
        return policy.syncEveryMs
      },
    },
    paidWork: ports.paidWork ?? UNSUPERVISED,
    credentialVersion: ports.credentialVersion ?? (async () => 0),
    stop,
  })
  const workers = new Set<Promise<void>>()
  let collecting: Promise<void> | null = null
  let failing = false

  // The interval as it is now, for every decision and view that follows.
  async function refresh(): Promise<void> {
    if (ports.syncEveryMs) policy.syncEveryMs = await ports.syncEveryMs()
  }
  async function collectDue(): Promise<void> {
    await refresh()
    await collector.collectDue()
  }
  async function readRepositories(): Promise<Repository[]> {
    const [found] = await Promise.all([store.repositories(), refresh()])
    return found
  }

  const findRepository = async (repository: string) => (await readRepositories()).find(known => known.repository === repository) ?? null

  async function repositoryOf(repository: string): Promise<Repository> {
    const found = await findRepository(repository)
    if (!found) throw invalid(`The repository ${repository} was not added`)
    return found
  }

  // The store checks the state and changes it in one step. This says why it refused.
  async function changed(repository: string, isDone: boolean): Promise<Repository> {
    const found = await repositoryOf(repository)
    if (isDone) return found
    throw new StateConflict(found.archivedAt ? `The repository ${repository} is archived. Restore it first.` : `The collection of ${repository} is disabled`)
  }

  // Somebody waits for the answer.
  async function askNow<T>(ask: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const limit = new AbortController()
    const late = new OperationError(OperationErrorCode.Timeout, "GitHub did not answer in time")
    const asked = ask(AbortSignal.any([stop, limit.signal]))
    return within(clock, policy.accessCheckMs, asked, late).finally(() => limit.abort(late))
  }

  async function commitOf(operationId: Id): Promise<Commit> {
    const found = await canonical.findCommit(operationId)
    if (found.status === ReadStatus.Ok) return found.value
    throw new Error(`The admitted operation ${operationId} has no commit`)
  }
  const createdBy = ({ changes }: Commit) => changes.map(({ belief }) => belief)
  const admittedBy = async (operationId: Id) => createdBy(await commitOf(operationId))

  // One entry for each pull request or version. Empty if there is no such record.
  async function processingsOf(subject: CaptureSubject): Promise<Processing[]> {
    if ("repository" in subject && subject.number !== undefined && !isNumber(subject.number)) return []
    if ("repository" in subject) return (await store.pullRequests(toRepository(subject.repository), { number: subject.number })).map(({ processing }) => processing)
    const versions = (await store.documents(subject.document))[0]?.versions ?? []
    return versions.filter(({ version }) => subject.version === undefined || version === subject.version).map(({ processing }) => processing)
  }
  const admittedOperation = ({ state, operationId }: Processing) => (state === DeliveryState.Admitted ? operationId : null)

  async function findOperation(key: DeliveryKey): Promise<Id | null> {
    const [processing] = await processingsOf(key)
    if (!processing) throw invalid("There is no such pull request or document version")
    return admittedOperation(processing)
  }

  async function textOf(key: VersionKey): Promise<string> {
    const text = await store.versionText(key)
    if (text === null) throw invalid("There is no such document version")
    return text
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
    while (workers.size < policy.concurrentDeliveries && !stop.aborted) {
      const working = watchStorage(() => worker.work()).finally(() => workers.delete(working))
      workers.add(working)
    }
  }

  return {
    supported: () => ({ collection: SUPPORTED_COLLECTION, documents: SUPPORTED_DOCUMENTS, syncEveryMs: policy.syncEveryMs }),

    async addRepository(text) {
      const repository = toRepository(text)
      await store.addRepository(repository, clock.now())
      const found = await repositoryOf(repository)
      if (found.archivedAt) throw new StateConflict(`The repository ${repository} is archived. Restore it instead of adding it again. What it brought in is still there.`)
      return found
    },
    async setEnabled(text, enabled) {
      const repository = toRepository(text)
      return changed(repository, await store.setEnabled(repository, enabled, clock.now()))
    },
    async setArchived(text, archived) {
      const repository = toRepository(text)
      return changed(repository, await store.setArchived(repository, archived, clock.now()))
    },
    async checkAccess(text) {
      const { repository } = await repositoryOf(toRepository(text))
      try {
        await askNow(signal => github.checkAccess(repository, signal))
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
    checkToken: token => askNow(signal => github.checkToken(token, signal)),
    account: () => askNow(signal => github.readAccount(signal)),
    visibleRepositories: query => askNow(signal => github.listRepositories(query, signal)),
    inspect: async text => askNow(signal => github.readRepository(toRepository(text), signal)),
    tokenChanged: () => store.forgetRefusals(clock.now()),
    async sync(text) {
      const repository = toRepository(text)
      return changed(repository, await store.requestSync(repository, clock.now()))
    },
    async backfill(text, { since } = {}) {
      const repository = toRepository(text)
      const from = since ? Timestamp.parse(since.toISOString()) : null
      return changed(repository, await store.requestBackfill(repository, from, clock.now()))
    },
    repositories: readRepositories,
    repository: async name => findRepository(toRepository(name)),
    pullRequests: async (repository, query) => store.pullRequests(toRepository(repository), query),
    syncs: async (repository, page) => store.syncs(toRepository(repository), page),
    syncThatFound: async (repository, number) => store.syncThatFound(toRepository(repository), number),

    preview: previewDocument,
    async addDocument(input) {
      const preview = await previewDocument(input)
      const created = await store.createDocument(preview.name, input.guidance ?? false, preview, clock.now())
      if (created) return created
      const newest = (await store.documents(preview.name))[0]?.versions[0]
      if (!newest || !isSameContent(newest, preview)) throw new NameTaken()
      return { document: preview.name, version: newest.version, created: false }
    },
    async addVersion(input) {
      const newest = (await store.documents(input.name))[0]?.versions[0]
      const preview = await previewDocument({ ...input, format: input.format ?? newest?.format })
      const added = await store.addVersion(preview.name, preview, clock.now())
      if (!added) throw invalid("There is no document with this name")
      return added
    },
    async setGuidance(name, guidance) {
      if (!(await store.setGuidance(name, guidance))) throw invalid("There is no document with this name")
      return (await store.documents(name))[0]!
    },
    documents: name => store.documents(name),
    searchDocuments: query => store.searchDocuments(query),
    linesOf: (documents, words) => store.linesOf(documents, words),
    versionText: textOf,
    async compare(document, { from, to, context }) {
      const [before, after] = await Promise.all([from, to].map(version => textOf({ document, version }))) as [string, string]
      return { ...compareTexts(before, after, context), isIdentical: before === after, endsWithLineFeed: { from: before.endsWith("\n"), to: after.endsWith("\n") } }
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
      return { operationId, beliefs, findings: findings ? await findings.citing({ beliefs: refs }) : null }
    },
    admittedBy,
    capturesOf: async subject => (await processingsOf(subject)).flatMap(processing => admittedOperation(processing) ?? []).map(sourceIdOf),
    async recordOf({ id, origin }) {
      const [, repository, number] = /^([^/]+\/[^/]+)\/pull\/(\d+)$/.exec(origin.location) ?? []
      const version = Number(origin.version)
      const candidates: DeliveryKey[] = [
        ...(repository && isRepository(repository) && isNumber(Number(number)) ? [{ repository: repository.toLowerCase(), number: Number(number) }] : []),
        ...(isNumber(version) ? [{ document: origin.location, version }] : []),
      ]
      // A location can look like either. The operation that made the capture tells.
      for (const key of candidates) {
        const operations = (await processingsOf(key)).flatMap(processing => admittedOperation(processing) ?? [])
        if (operations.some(operationId => sourceIdOf(operationId) === id)) return key
      }
      return null
    },
    async history(limit) {
      const settled = await store.settled(limit)
      return Promise.all(
        settled.map(async delivery => ({
          ...delivery,
          beliefs: delivery.state === DeliveryState.Admitted ? await admittedBy(delivery.operationId!) : [],
        })),
      )
    },
    historyCount: () => store.countSettled(),
    retry: async key => store.retryDelivery(deliveryIdOf(key), clock.now()),

    async pendingMaintenance() {
      const waiting = await store.unmaintained()
      return Promise.all(waiting.map(async entry => ({ ...entry, beliefs: await admittedBy(entry.operationId) })))
    },
    acknowledge: key => store.acknowledge(key, clock.now()),

    isHalted: () => worker.isHalted(),
    async poll() {
      hire()
      collecting ??= watchStorage(collectDue).finally(() => {
        collecting = null
        hire()
      })
    },
    async drain() {
      const settled = { admitted: 0, empty: 0, failed: 0 }
      await collectDue()
      const count = (state: keyof typeof settled) => void (settled[state] += 1)
      await Promise.all(Array.from({ length: policy.concurrentDeliveries }, () => worker.work(count)))
      return { ...settled, pending: await store.countPending(), halted: worker.isHalted(), ...(worker.isPaused() && { paused: true as const }) }
    },
    async stop() {
      stopping.abort(new OperationError(OperationErrorCode.Cancelled, "The application is stopping"))
      await collecting
      await Promise.all(workers)
    },
  }
}

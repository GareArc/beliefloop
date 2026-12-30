import { type BeliefRef, type Id, type OperationFailure, resolutionSubmissionId, type Timestamp } from "@beliefloop/contracts"
import { type RuntimeTask, RuntimeTaskKind, RuntimeTaskState, TaskOrigin, type WaitingReason } from "@beliefloop/contracts/http"
import type { BeliefCatalog } from "../../modules/cognitive-core"
import type { HandoffRecord, Interaction } from "../../modules/interaction"
import { humanTaskIdOf } from "../../modules/ingestion"
import { type CollectedPullRequest, DeliveryState, type Document, documentDeliveryId, type DocumentVersion, type Processing, pullRequestDeliveryId, type Repository, type Sources, type VersionKey } from "../../modules/sources"
import { shownFailure } from "../failures"
import { isHeldBack, type Origin, originOf, pauseOf, retryRefusal } from "../intake-state"

// One investigation, over all its attempts.
export type InvestigationTask = {
  taskId: Id
  role: "investigator" | "skeptic"
  beliefs: BeliefRef[]
  state: RuntimeTaskState
  startedAt: Timestamp
  endedAt: Timestamp | null
  attempts: number
  nextAttemptAt: Timestamp | null
  failure: OperationFailure | null
}
// One check of one Belief, over all its attempts. `startedAt` is null before the first one.
export type MaintenanceTask = Omit<InvestigationTask, "role" | "beliefs" | "startedAt"> & { target: BeliefRef; trigger: "sample" | "guidance" | "dependent"; guidance: VersionKey | null; startedAt: Timestamp | null }

export type TaskQuery = {
  now: Date
  state?: RuntimeTaskState
  limit: number
  // What holds up everything of this kind that waits, or null.
  block: WaitingReason | null
  // Whether the model that reads documents and pull requests is there.
  isModelReady: boolean
}
// The tasks of one kind, the last created first.
export type TaskReader = (query: TaskQuery) => Promise<RuntimeTask[]>

const NO_LINKS = { retry: null, document: null, pullRequest: null, ticketId: null, beliefs: [] }
const { Pending, Running, Succeeded, Failed } = RuntimeTaskState

export const lastCreatedFirst = (a: RuntimeTask, b: RuntimeTask) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1)

function choose(tasks: RuntimeTask[], { state, limit }: TaskQuery): RuntimeTask[] {
  return tasks.filter(task => state === undefined || task.state === state).toSorted(lastCreatedFirst).slice(0, limit)
}

function waiting(nextAttemptAt: Timestamp | null, { now, block }: TaskQuery) {
  return { waitsFor: block ?? (nextAttemptAt !== null && nextAttemptAt > now.toISOString() ? ("retry_scheduled" as const) : ("queued" as const)), nextAttemptAt }
}
const NOT_WAITING = { waitsFor: null, nextAttemptAt: null }

function stateOf({ state, leaseEnd }: Processing, { now }: TaskQuery): RuntimeTaskState {
  if (state === DeliveryState.Failed) return Failed
  if (state !== DeliveryState.Pending) return Succeeded
  // Once the lease of a process that died is over, the next one takes the work.
  return leaseEnd !== undefined && leaseEnd > now.toISOString() ? Running : Pending
}

// What a document version and a pull request have in common. `origin` is null for a version.
function delivered(processing: Processing, origin: Origin | null, query: TaskQuery) {
  const now = query.now.toISOString()
  const state = stateOf(processing, query)
  const held = origin && (isHeldBack(origin) ? "repositories_disabled" : pauseOf(origin.repository, now) ? "repository_paused" : null)
  return {
    state,
    ...(state === Pending ? waiting(processing.nextAttemptAt, { ...query, block: held ?? query.block }) : NOT_WAITING),
    finishedAt: processing.settledAt,
    attempts: processing.attempts,
    failure: shownFailure(processing.failure),
    canRetry: retryRefusal(processing, origin, { now, isModelReady: query.isModelReady }) === null,
  }
}

function toDocumentTask({ document: name, version, addedAt, processing }: DocumentVersion, query: TaskQuery): RuntimeTask {
  const { canRetry, ...rest } = delivered(processing, null, query)
  return {
    ...NO_LINKS,
    ...rest,
    id: documentDeliveryId({ document: name, version }),
    kind: RuntimeTaskKind.Document,
    title: `${name}, version ${version}`,
    createdAt: addedAt,
    retry: canRetry ? { operation: "retryDocumentVersion", params: { document: name, version } } : null,
    document: { name, version },
  }
}

const documentTasks = (sources: Pick<Sources, "documents">): TaskReader => async query => {
  const versions = (await sources.documents()).flatMap(({ versions }) => versions)
  return choose(versions.map(version => toDocumentTask(version, query)), query)
}

function toPullRequestTask(pullRequest: CollectedPullRequest, repository: Repository, query: TaskQuery): RuntimeTask {
  const { number, title, mergedAt, processing } = pullRequest
  const { canRetry, ...rest } = delivered(processing, originOf(pullRequest, repository), query)
  const [owner = "", name = ""] = repository.repository.split("/")
  return {
    ...NO_LINKS,
    ...rest,
    id: pullRequestDeliveryId(repository.repository, number),
    kind: RuntimeTaskKind.PullRequest,
    title,
    createdAt: mergedAt,
    retry: canRetry ? { operation: "retryPullRequest", params: { owner, name, number } } : null,
    pullRequest: { repository: repository.repository, number },
  }
}

const pullRequestTasks = (sources: Pick<Sources, "repositories" | "pullRequests">): TaskReader => async query => {
  const repositories = (await sources.repositories()).filter(({ archivedAt }) => archivedAt === null)
  const { state, limit } = query
  // A lease that is over makes a running one pending, so of those all are read. They are few beside what is done.
  const reads =
    state === undefined
      ? [{ limit }]
      : state === Succeeded
        ? [{ state: DeliveryState.Admitted, limit }, { state: DeliveryState.Empty, limit }]
        : [state === Failed ? { state: DeliveryState.Failed, limit } : { state: DeliveryState.Pending }]
  const found = await Promise.all(
    repositories.flatMap(repository =>
      reads.map(async read => (await sources.pullRequests(repository.repository, read)).map(pullRequest => toPullRequestTask(pullRequest, repository, query))),
    ),
  )
  return choose(found.flat(), query)
}

const CONCLUSION = "conclusion/"
const toConclusionTask = ({ ticketId, question, resolvedAt, state, attempts, lastFailure, nextAttemptAt, settledAt }: HandoffRecord, query: TaskQuery): RuntimeTask => ({
  ...NO_LINKS,
  id: `${CONCLUSION}${ticketId}`,
  kind: RuntimeTaskKind.Conclusion,
  state,
  ...(state === Pending ? waiting(nextAttemptAt, query) : NOT_WAITING),
  title: question,
  createdAt: resolvedAt,
  finishedAt: settledAt,
  attempts,
  failure: state === Succeeded ? null : shownFailure(lastFailure),
  retry: state === Failed ? { operation: "retryResolution", params: { ticketId } } : null,
  ticketId,
})

const conclusionTasks = (interaction: Pick<Interaction, "handoffs">): TaskReader => async query =>
  (await interaction.handoffs({ state: query.state, limit: query.limit })).map(handoff => toConclusionTask(handoff, query))

type Claims = Pick<BeliefCatalog, "named">
// Adds what the first Belief claims as the title.
async function titled(catalog: Claims, tasks: RuntimeTask[]): Promise<RuntimeTask[]> {
  const firsts = tasks.flatMap(({ beliefs }) => beliefs.slice(0, 1))
  const claims = new Map((await catalog.named(firsts.map(({ belief_id }) => belief_id))).map(({ id, claim }) => [id, claim]))
  return tasks.map(task => {
    const [first, ...more] = task.beliefs
    const claim = (first && claims.get(first.belief_id)) ?? "A Belief"
    return { ...task, title: more.length > 0 ? `${claim} (and ${more.length} more)` : claim }
  })
}

type InvestigationReader = (query: Pick<TaskQuery, "now" | "state" | "limit"> & { taskId?: Id }) => Promise<InvestigationTask[]>
const toInvestigationTask = (task: InvestigationTask, query: TaskQuery): RuntimeTask => ({
  ...NO_LINKS,
  id: task.taskId,
  kind: RuntimeTaskKind.Investigation,
  state: task.state,
  ...(task.state === Pending ? waiting(task.nextAttemptAt, query) : NOT_WAITING),
  title: "",
  createdAt: task.startedAt,
  finishedAt: task.endedAt,
  attempts: task.attempts,
  failure: task.state === Succeeded ? null : shownFailure(task.failure),
  beliefs: task.beliefs,
})
const investigationTasks = (read: InvestigationReader, catalog: Claims): TaskReader => async query => {
  const { now, state, limit } = query
  return titled(catalog, (await read({ now, state, limit })).map(task => toInvestigationTask(task, query)))
}

export type MaintenanceReader = () => Promise<MaintenanceTask[]>
// One that waits for its first attempt came up at `readAt`, when its guidance was read.
const toMaintenanceTask = (task: MaintenanceTask, readAt: Timestamp | null, query: TaskQuery): RuntimeTask => ({
  ...NO_LINKS,
  id: task.taskId,
  kind: RuntimeTaskKind.Maintenance,
  state: task.state,
  ...(task.state === Pending ? waiting(task.nextAttemptAt, query) : NOT_WAITING),
  title: "",
  createdAt: task.startedAt ?? readAt ?? query.now.toISOString(),
  finishedAt: task.endedAt,
  attempts: task.attempts,
  failure: shownFailure(task.failure),
  document: task.guidance && { name: task.guidance.document, version: task.guidance.version },
  beliefs: [task.target],
})
const readAtIn = (documents: Document[], { guidance }: MaintenanceTask) =>
  (guidance && documents.find(({ name }) => name === guidance.document)?.versions.find(({ version }) => version === guidance.version)?.processing.settledAt) ?? null

const maintenanceTasks = (read: MaintenanceReader, sources: Pick<Sources, "documents">, catalog: Claims): TaskReader => async query => {
  const [found, documents] = await Promise.all([read(), sources.documents()])
  return titled(catalog, choose(found.map(task => toMaintenanceTask(task, readAtIn(documents, task), query)), query))
}

export type TaskPorts = {
  sources: Pick<Sources, "documents" | "repositories" | "pullRequests">
  interaction: Pick<Interaction, "handoffs">
  investigations: InvestigationReader
  maintenance: MaintenanceReader
  catalog: Claims
}

// The work of every owner in one shape. Each owner is asked for its own records.
export const createTaskReaders = ({ sources, interaction, investigations, maintenance, catalog }: TaskPorts): Record<RuntimeTaskKind, TaskReader> => ({
  document: documentTasks(sources),
  pull_request: pullRequestTasks(sources),
  conclusion: conclusionTasks(interaction),
  investigation: investigationTasks(investigations, catalog),
  maintenance: maintenanceTasks(maintenance, sources, catalog),
})

// Why an investigation was started: where its Beliefs come from and which operations created them.
export type InvestigationOrigin = { origins: ("evidence" | "inference" | "exploration")[]; causes: Id[] }
// One task with what its owner knows beside the list. `operationId` is its task in Trace, null before the first attempt.
export type FoundTask = { task: RuntimeTask; operationId: Id | null; origins: TaskOrigin[]; causes: Id[]; origin: Origin | null }

const SEEDED: Record<InvestigationOrigin["origins"][number], TaskOrigin> = { evidence: TaskOrigin.NewEvidence, inference: TaskOrigin.NewInference, exploration: TaskOrigin.Exploration }
const TRIGGERED: Record<MaintenanceTask["trigger"], TaskOrigin> = { sample: TaskOrigin.Sample, guidance: TaskOrigin.GuidanceChanged, dependent: TaskOrigin.PremiseWithdrawn }

export type TaskFinderPorts = TaskPorts & { investigationOrigin(taskId: Id): Promise<InvestigationOrigin> }
export type TaskFinder = (id: Id, queryOf: (kind: RuntimeTaskKind) => TaskQuery) => Promise<FoundTask | null>

function documentKeyOf(id: Id): VersionKey | null {
  const [, encoded = "", version] = /^document\/([^/]+)\/(\d+)$/.exec(id) ?? []
  try {
    const key = { document: decodeURIComponent(encoded), version: Number(version) }
    // Only the ID that the server gives. Another spelling of it is no second name of the task.
    return documentDeliveryId(key) === id ? key : null
  } catch {
    return null
  }
}

// Finds one task by its ID, without a list. The ID says whose it is. Each owner is asked in a way that leaves private work
// out, so its ID is as unknown as one that never was.
export function createTaskFinder({ sources, interaction, investigations, maintenance, catalog, investigationOrigin }: TaskFinderPorts): TaskFinder {
  const NO_CAUSE = { causes: [], origin: null }

  async function document(id: Id, query: TaskQuery): Promise<FoundTask | null> {
    const key = documentKeyOf(id)
    const found = key && (await sources.documents(key.document))[0]?.versions.find(({ version }) => version === key.version)
    return found ? { ...NO_CAUSE, task: toDocumentTask(found, query), operationId: found.processing.operationId, origins: [TaskOrigin.DocumentAdded] } : null
  }

  async function pullRequest(id: Id, query: TaskQuery): Promise<FoundTask | null> {
    const [, name, digits] = /^pull-request\/([^/]+\/[^/]+)\/(\d+)$/.exec(id) ?? []
    const number = Number(digits)
    const repository = (await sources.repositories()).find(known => known.repository === name)
    // The database holds the number in 32 bits.
    if (!repository || number >= 2 ** 31 || pullRequestDeliveryId(repository.repository, number) !== id) return null
    const [found] = await sources.pullRequests(repository.repository, { number })
    return found ? { task: toPullRequestTask(found, repository, query), operationId: found.processing.operationId, origins: [TaskOrigin.PullRequestMerged], causes: [], origin: originOf(found, repository) } : null
  }

  async function conclusion(id: Id, query: TaskQuery): Promise<FoundTask | null> {
    const ticketId = id.slice(CONCLUSION.length)
    const [found] = await interaction.handoffs({ ticketId, limit: 1 })
    return found ? { ...NO_CAUSE, task: toConclusionTask(found, query), operationId: humanTaskIdOf(resolutionSubmissionId(ticketId)), origins: [TaskOrigin.TicketResolved] } : null
  }

  async function investigation(id: Id, query: TaskQuery): Promise<FoundTask | null> {
    const [found] = await investigations({ now: query.now, limit: 1, taskId: id })
    if (!found) return null
    const [{ origins, causes }, [task]] = await Promise.all([investigationOrigin(id), titled(catalog, [toInvestigationTask(found, query)])])
    return { task: task!, operationId: id, origins: origins.map(origin => SEEDED[origin]), causes, origin: null }
  }

  async function check(id: Id, query: TaskQuery): Promise<FoundTask | null> {
    const found = (await maintenance()).find(({ taskId }) => taskId === id)
    if (!found) return null
    const documents = found.guidance ? await sources.documents(found.guidance.document) : []
    const [task] = await titled(catalog, [toMaintenanceTask(found, readAtIn(documents, found), query)])
    return { ...NO_CAUSE, task: task!, operationId: id, origins: [TRIGGERED[found.trigger]] }
  }

  return async (id, queryOf) => {
    if (id.startsWith("document/")) return document(id, queryOf(RuntimeTaskKind.Document))
    if (id.startsWith("pull-request/")) return pullRequest(id, queryOf(RuntimeTaskKind.PullRequest))
    if (id.startsWith(CONCLUSION)) return conclusion(id, queryOf(RuntimeTaskKind.Conclusion))
    return (await investigation(id, queryOf(RuntimeTaskKind.Investigation))) ?? check(id, queryOf(RuntimeTaskKind.Maintenance))
  }
}

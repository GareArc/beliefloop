import { beliefKey, type BeliefRef, type Id, type OperationFailure, type Timestamp } from "../../../contracts"
import { type RuntimeTask, RuntimeTaskKind, RuntimeTaskState, type WaitingReason } from "../../../contracts/http"
import type { BeliefCatalog } from "../../modules/cognitive-core"
import type { Interaction } from "../../modules/interaction"
import { DeliveryState, type Processing, type Repository, type Sources, type VersionKey } from "../../modules/sources"
import { shownFailure } from "../failures"
import { pauseOf, retryRefusal } from "../intake-state"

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
export type MaintenanceTask = Omit<InvestigationTask, "role" | "beliefs" | "startedAt"> & { target: BeliefRef; guidance: VersionKey | null; startedAt: Timestamp | null }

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

// What a document version and a pull request have in common. `repository` is null for a version.
function delivered(processing: Processing, repository: Repository | null, query: TaskQuery) {
  const now = query.now.toISOString()
  const state = stateOf(processing, query)
  const held = repository && (!repository.enabled ? "repositories_disabled" : pauseOf(repository, now) ? "repository_paused" : null)
  return {
    state,
    ...(state === Pending ? waiting(processing.nextAttemptAt, { ...query, block: held ?? query.block }) : NOT_WAITING),
    finishedAt: processing.settledAt,
    attempts: processing.attempts,
    failure: shownFailure(processing.failure),
    canRetry: retryRefusal({ ...processing, isRunning: state === Running }, repository, { now, isModelReady: query.isModelReady }) === null,
  }
}

const documentTasks = (sources: Pick<Sources, "documents">): TaskReader => async query => {
  const versions = (await sources.documents()).flatMap(({ versions }) => versions)
  const tasks = versions.map(({ document: name, version, addedAt, processing }): RuntimeTask => {
    const { canRetry, ...rest } = delivered(processing, null, query)
    return {
      ...NO_LINKS,
      ...rest,
      id: `document/${encodeURIComponent(name)}/${version}`,
      kind: RuntimeTaskKind.Document,
      title: `${name}, version ${version}`,
      createdAt: addedAt,
      retry: canRetry ? { operation: "retryDocumentVersion", params: { document: name, version } } : null,
      document: { name, version },
    }
  })
  return choose(tasks, query)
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
      reads.map(async read =>
        (await sources.pullRequests(repository.repository, read)).map(({ number, title, mergedAt, processing }): RuntimeTask => {
          const { canRetry, ...rest } = delivered(processing, repository, query)
          const [owner = "", name = ""] = repository.repository.split("/")
          return {
            ...NO_LINKS,
            ...rest,
            id: `pull-request/${repository.repository}/${number}`,
            kind: RuntimeTaskKind.PullRequest,
            title,
            createdAt: mergedAt,
            retry: canRetry ? { operation: "retryPullRequest", params: { owner, name, number } } : null,
            pullRequest: { repository: repository.repository, number },
          }
        }),
      ),
    ),
  )
  return choose(found.flat(), query)
}

const conclusionTasks = (interaction: Pick<Interaction, "handoffs">): TaskReader => async query => {
  const handoffs = await interaction.handoffs({ state: query.state, limit: query.limit })
  return handoffs.map(({ ticketId, question, resolvedAt, state, attempts, lastFailure, nextAttemptAt }) => ({
    ...NO_LINKS,
    id: `conclusion/${ticketId}`,
    kind: RuntimeTaskKind.Conclusion,
    state,
    ...(state === Pending ? waiting(nextAttemptAt, query) : NOT_WAITING),
    title: question,
    createdAt: resolvedAt,
    // The time is not recorded.
    finishedAt: null,
    attempts,
    failure: state === Succeeded ? null : shownFailure(lastFailure),
    retry: state === Failed ? { operation: "retryResolution", params: { ticketId } } : null,
    ticketId,
  }))
}

type Claims = Pick<BeliefCatalog, "exactly">
// Adds what the first Belief claims as the title.
async function titled(catalog: Claims, tasks: RuntimeTask[]): Promise<RuntimeTask[]> {
  const firsts = tasks.flatMap(({ beliefs }) => beliefs.slice(0, 1))
  const claims = new Map((await catalog.exactly(firsts)).map(({ id, revision, claim }) => [beliefKey({ belief_id: id, revision }), claim]))
  return tasks.map(task => {
    const [first, ...more] = task.beliefs
    const claim = (first && claims.get(beliefKey(first))) ?? "A Belief"
    return { ...task, title: more.length > 0 ? `${claim} (and ${more.length} more)` : claim }
  })
}

type InvestigationReader = (query: Pick<TaskQuery, "now" | "state" | "limit">) => Promise<InvestigationTask[]>
const investigationTasks = (read: InvestigationReader, catalog: Claims): TaskReader => async query => {
  const { now, state, limit } = query
  const tasks = (await read({ now, state, limit })).map(
    (task): RuntimeTask => ({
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
    }),
  )
  return titled(catalog, tasks)
}

export type MaintenanceReader = () => Promise<MaintenanceTask[]>
const maintenanceTasks = (read: MaintenanceReader, sources: Pick<Sources, "documents">, catalog: Claims): TaskReader => async query => {
  const [found, documents] = await Promise.all([read(), sources.documents()])
  // One that waits for its first attempt came up when its guidance was read.
  const readAt = ({ document, version }: VersionKey) => documents.find(({ name }) => name === document)?.versions.find(known => known.version === version)?.processing.settledAt
  const tasks = found.map(
    (task): RuntimeTask => ({
      ...NO_LINKS,
      id: task.taskId,
      kind: RuntimeTaskKind.Maintenance,
      state: task.state,
      ...(task.state === Pending ? waiting(task.nextAttemptAt, query) : NOT_WAITING),
      title: "",
      createdAt: task.startedAt ?? (task.guidance && readAt(task.guidance)) ?? query.now.toISOString(),
      finishedAt: task.endedAt,
      attempts: task.attempts,
      failure: shownFailure(task.failure),
      document: task.guidance && { name: task.guidance.document, version: task.guidance.version },
      beliefs: [task.target],
    }),
  )
  return titled(catalog, choose(tasks, query))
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

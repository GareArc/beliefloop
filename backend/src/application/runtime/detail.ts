import { type BeliefRef, type Id, type OperationFailure, type Timestamp } from "@beliefloop/contracts"
import {
  type EntityLink,
  EntityKind,
  type NextAction,
  type RuntimeTask,
  type RuntimeTaskDetail,
  RuntimeTaskKind,
  RuntimeTaskState,
  SHOWN_ATTEMPTS,
  type SyncReference,
  type TaskAttempt,
  TaskAttemptOutcome,
  type TaskRecovery,
  toLink,
  type WaitingReason,
} from "@beliefloop/contracts/http"
import type { BeliefCatalog } from "../../modules/cognitive-core"
import type { Interaction } from "../../modules/interaction"
import type { ModelReadiness } from "../../modules/models"
import type { Sources } from "../../modules/sources"
import type { TraceStore } from "../../modules/trace"
import { isHeldBack, isRefused } from "../intake-state"
import { ACTIONS, modelAction, part } from "../status"
import type { FoundTask } from "./tasks"

// One recorded attempt by its two ends.
export type TaskRun = { runId: Id; startedAt: Timestamp; end: { at: Timestamp; status: "completed" | "failed" | "cancelled"; failure: OperationFailure | null } | null }
// The last ones of one operation, in the order in which they started, and how many there are in all.
export type TaskRuns = (operationId: Id, limit: number) => Promise<{ runs: TaskRun[]; total: number }>

export type TaskDetailPorts = {
  runs: TaskRuns
  sources: Pick<Sources, "syncThatFound" | "capturesOf">
  interaction: Pick<Interaction, "findByOperations">
  traces: Pick<TraceStore, "findJudgment">
  catalog: Pick<BeliefCatalog, "named">
}
export type TaskMoment = {
  models: ModelReadiness
  // What keeps the model that reads sources from being called, a pause aside.
  readerProblem: "model_key_missing" | "model_rejected" | null
}

const { Pending, Running, Failed } = RuntimeTaskState

function attemptsOf({ runs, total }: Awaited<ReturnType<TaskRuns>>, state: RuntimeTaskState): TaskAttempt[] {
  return runs.map(({ runId, startedAt, end }, index) => {
    const isLast = index === runs.length - 1
    return {
      number: total - runs.length + index + 1,
      runId,
      startedAt,
      endedAt: end?.at ?? null,
      durationMs: end && Math.max(0, Date.parse(end.at) - Date.parse(startedAt)),
      outcome: end?.status ?? (isLast && state === Running ? TaskAttemptOutcome.Running : TaskAttemptOutcome.Unfinished),
      failure: end?.failure ? { code: end.failure.code, retryable: end.failure.retryable } : null,
    }
  })
}

const RETRIES: Record<NonNullable<RuntimeTask["retry"]>["operation"], NextAction> = {
  retryDocumentVersion: ACTIONS.retryDocuments,
  retryPullRequest: ACTIONS.retryPullRequests,
  retryResolution: ACTIONS.retryConclusions,
}

// The same words and the same operations as everywhere else, with what they need to be called for this task.
export function recoveryOf({ task, origin }: Pick<FoundTask, "task" | "origin">, { models, readerProblem }: TaskMoment): TaskRecovery[] {
  if (task.state !== Pending && task.state !== Failed) return []
  const repository = origin?.repository
  const [owner = "", name = ""] = repository?.repository.split("/") ?? []
  const retry: TaskRecovery[] = task.retry ? [{ ...RETRIES[task.retry.operation], params: task.retry.params }] : []
  if (repository?.archivedAt) return [{ code: "restore_repository", by: "admin", operation: "restoreRepository", params: { owner, name } }]
  if (origin && isHeldBack(origin)) return [{ ...ACTIONS.enableRepository, params: { owner, name } }]

  // One that failed cannot be retried while its model is out of order.
  const readsSource = task.kind === RuntimeTaskKind.Document || task.kind === RuntimeTaskKind.PullRequest
  const reason: WaitingReason | null = task.waitsFor ?? (task.retry === null && readsSource ? readerProblem : null)
  if (reason === null) return retry
  if (reason === "repository_paused" && repository && isRefused(repository)) return [{ ...ACTIONS.checkRepository, params: { owner, name } }]
  // Only a check ever waits for this. What was started of an investigation goes on.
  if (reason === "switched_off") return [{ code: "switch_on_maintenance", by: "admin", operation: "updateRuntimeSettings", params: null }]
  const action = reason === "queued" ? ACTIONS.wait : modelAction(part(reason).action, models)
  return [...(action ? [{ ...action, params: null }] : []), ...retry]
}

// One task with everything that explains it. Of an attempt it takes the two ends and the code of the failure, because the
// recorded message can name what a role proposed or repeat what a service sent.
export function createTaskDetails({ runs, sources, interaction, traces, catalog }: TaskDetailPorts) {
  async function beliefLinks(refs: BeliefRef[]): Promise<EntityLink[]> {
    const claims = new Map((await catalog.named(refs.map(({ belief_id }) => belief_id))).map(({ id, claim }) => [id, claim]))
    return refs.flatMap(belief => {
      const claim = claims.get(belief.belief_id)
      return claim === undefined ? [] : [toLink({ kind: EntityKind.Belief, belief }, claim)]
    })
  }

  // Published Tickets only, like every view of a judgment.
  async function judgmentLinks({ id, title }: RuntimeTask): Promise<EntityLink[]> {
    if (!(await traces.findJudgment(id))) return []
    const published = await interaction.findByOperations([id])
    return [toLink({ kind: EntityKind.Judgment, operationId: id }, title), ...published.map(({ ticket }) => toLink({ kind: EntityKind.Ticket, ticketId: ticket.id }, ticket.question))]
  }

  async function linksOf(task: RuntimeTask): Promise<EntityLink[]> {
    const { kind, title, document, pullRequest, ticketId, beliefs } = task
    const subject = kind === RuntimeTaskKind.Document && document ? { document: document.name, version: document.version } : kind === RuntimeTaskKind.PullRequest ? pullRequest : null
    const [captures, read, judged] = await Promise.all([subject ? sources.capturesOf(subject) : [], beliefLinks(beliefs), kind === RuntimeTaskKind.Investigation ? judgmentLinks(task) : []])
    return [
      ...(document ? [toLink({ kind: EntityKind.Document, document: document.name }, document.name)] : []),
      ...captures.map(source_id => toLink({ kind: EntityKind.Source, source: { source_id } }, title)),
      ...(ticketId ? [toLink({ kind: EntityKind.Ticket, ticketId }, title)] : []),
      ...read,
      ...judged,
    ]
  }

  async function foundBy({ pullRequest }: RuntimeTask): Promise<SyncReference | null> {
    const found = pullRequest && (await sources.syncThatFound(pullRequest.repository, pullRequest.number))
    return found && { id: found.id, repository: found.repository, kind: found.kind, startedAt: found.startedAt }
  }

  return async function detail(found: FoundTask, moment: TaskMoment): Promise<RuntimeTaskDetail> {
    const { task, operationId, origins, causes } = found
    const [recorded, links, sync] = await Promise.all([operationId === null ? { runs: [], total: 0 } : runs(operationId, SHOWN_ATTEMPTS), linksOf(task), foundBy(task)])
    return { task, origins, causes, attempts: { items: attemptsOf(recorded, task.state), total: recorded.total }, recovery: recoveryOf(found, moment), foundBy: sync, links }
  }
}

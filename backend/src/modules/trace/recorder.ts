import { z } from "zod"
import {
  isRecording,
  type RunActor,
  type ExecutionContext,
  findDispositionProblem,
  findJudgmentProblem,
  Disposition,
  type Id,
  isAnsweredSearch,
  JUDGING_ROLES,
  Judgment,
  JudgmentRecord,
  Maintenance,
  OperationError,
  OperationErrorCode,
  referencesIn,
  TRACE_EVENT_DATA,
  TraceEventName,
  type TraceRecorder,
  type TraceRef,
} from "@beliefloop/contracts"
import { toJson } from "./instrument"
import { NewTraceEvent, type TraceStore } from "./store"

export type RecordedRun = Pick<ExecutionContext<RunActor>, "runId" | "taskId" | "actor">
export type TraceRecorderPorts = { store: TraceStore; now?: () => Date }

// The shared schemas also read old events. A new one of these names has to use the words of today.
const SCHEMAS = new Map<string, z.ZodType>(
  Object.entries({ ...TRACE_EVENT_DATA, [TraceEventName.MaintenanceRecorded]: Maintenance }),
)

const invalid = (message: string) => new OperationError(OperationErrorCode.InvalidInput, message)

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw invalid(z.prettifyError(parsed.error))
  return parsed.data
}

export function createTraceRecorder(ports: TraceRecorderPorts, { runId, taskId, actor }: RecordedRun): TraceRecorder {
  const { store, now = () => new Date() } = ports
  const run = { runId, taskId }

  const compose = (name: string, data: unknown, links: TraceRef[] = []): NewTraceEvent =>
    parse(NewTraceEvent, { timestamp: now().toISOString(), name, links, data: toJson(data) })

  // What the calls of this run returned, from its recorded events and never from the caller.
  async function readsOfRun() {
    const events = (await store.findRun(runId))?.events ?? []
    const bySequence = new Map(events.map(event => [event.sequence, event]))
    const find = (read: TraceRef) => (read.runId === runId ? bySequence.get(read.sequence) : undefined)
    const returned = (read: TraceRef) => {
      const event = find(read)
      return event ? referencesIn(event) : null
    }
    const searched = (read: TraceRef) => {
      const event = find(read)
      return event !== undefined && isAnsweredSearch(event)
    }
    return { returned, searched }
  }

  const checkOperation = (operationId: Id) => {
    if (operationId !== taskId) throw invalid("names another operation than this run's task")
  }

  const refused = () => new OperationError(OperationErrorCode.Forbidden, `${actor.kind} cannot record a judgment`)

  async function checkDisposition(disposition: Disposition): Promise<void> {
    if (!isRecording(actor)) throw refused()
    const judged = await store.findJudgment(disposition.candidate.operationId)
    const judgment = judged && JudgmentRecord.parse(judged.data)
    const problem = findDispositionProblem(disposition, judgment, { actor: actor.kind, ...(await readsOfRun()) })
    if (problem) throw invalid(problem)
  }

  async function checkMaintenance({ operationId, changes }: Maintenance): Promise<void> {
    checkOperation(operationId)
    const { returned } = await readsOfRun()
    if (changes.some(({ reads }) => reads.some(read => returned(read) === null))) {
      throw invalid("names a read that this run did not make")
    }
  }

  return {
    async record(input) {
      const { data, links } = input
      const name: string = input.name
      const schema = SCHEMAS.get(name)
      // The type already excludes a judgment, which would be stored here without deciding its operation.
      if (!schema || name === TraceEventName.JudgmentRecorded) throw invalid(`cannot record ${name}`)
      const event = compose(name, parse(schema, data), links)
      if (name === TraceEventName.RunStarted) {
        checkOperation(TRACE_EVENT_DATA[TraceEventName.RunStarted].parse(event.data).invocation.taskId)
      }
      if (name === TraceEventName.MaintenanceRecorded) await checkMaintenance(Maintenance.parse(event.data))
      if (name === TraceEventName.DispositionRecorded) await checkDisposition(Disposition.parse(event.data))
      return store.append(run, event)
    },

    async recordJudgment(unit, judgment) {
      if (!isRecording(actor) || !JUDGING_ROLES.has(actor.kind)) throw refused()
      const record: JudgmentRecord = { operationId: taskId, ...parse(Judgment, { results: judgment.results }) }
      const problem = findJudgmentProblem(unit, record, { actor: actor.kind, ...(await readsOfRun()) })
      if (problem) throw invalid(problem)
      const trace = await store.appendJudgment(run, compose(TraceEventName.JudgmentRecorded, record))
      if (!trace) throw new OperationError(OperationErrorCode.AlreadyDecided, "This operation already has a judgment")
      return { trace, record }
    },
  }
}

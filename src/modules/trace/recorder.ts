import { z } from "zod"
import {
  type ExecutionContext,
  findJudgmentProblem,
  type Id,
  JUDGING_ROLES,
  JudgmentRecord,
  OperationError,
  OperationErrorCode,
  RecordedMaintenance,
  referencesIn,
  TRACE_EVENT_DATA,
  TraceEventName,
  type TraceRecorder,
  type TraceRef,
} from "../../../contracts"
import { toJson } from "./instrument"
import { NewTraceEvent, type TraceStore } from "./store"

export type RecordedRun = Pick<ExecutionContext, "runId" | "taskId" | "actor">
export type TraceRecorderPorts = { store: TraceStore; now?: () => Date }

const SCHEMAS = new Map<string, z.ZodType>(Object.entries(TRACE_EVENT_DATA))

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

  async function readsOfRun() {
    const events = (await store.findRun(runId))?.events ?? []
    const bySequence = new Map(events.map(event => [event.sequence, event]))
    return (read: TraceRef) => {
      const event = read.runId === runId ? bySequence.get(read.sequence) : undefined
      return event ? referencesIn(event) : null
    }
  }

  const checkOperation = (operationId: Id) => {
    if (operationId !== taskId) throw invalid("names another operation than this run's task")
  }

  async function checkMaintenance({ operationId, changes }: RecordedMaintenance): Promise<void> {
    checkOperation(operationId)
    const returned = await readsOfRun()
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
      if (name === TraceEventName.MaintenanceRecorded) await checkMaintenance(RecordedMaintenance.parse(event.data))
      return store.append(run, event)
    },

    async recordJudgment(unit, judgment) {
      if (!JUDGING_ROLES.has(actor.kind)) {
        throw new OperationError(OperationErrorCode.Forbidden, `${actor.kind} cannot record a judgment`)
      }
      const record = parse(JudgmentRecord, { ...judgment, operationId: taskId })
      const problem = findJudgmentProblem(unit, record, { actor: actor.kind, returned: await readsOfRun() })
      if (problem) throw invalid(problem)
      const trace = await store.appendJudgment(run, compose(TraceEventName.JudgmentRecorded, record))
      if (!trace) throw new OperationError(OperationErrorCode.AlreadyDecided, "This operation already has a judgment")
      return { trace, record }
    },
  }
}

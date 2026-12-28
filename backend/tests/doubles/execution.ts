import {
  type ActorRef,
  type CognitiveRead,
  type ExecutionContext,
  Disposition,
  findDispositionProblem,
  findJudgmentProblem,
  type Id,
  type InvocationContext,
  isAnsweredSearch,
  JsonValue,
  JUDGING_ROLES,
  Judgment,
  JudgmentRecord,
  Maintenance,
  OperationError,
  OperationErrorCode,
  type OperationFailure,
  type ReadOutcome,
  ReadStatus,
  type RecordedJudgment,
  referencesIn,
  type RunAllowance,
  type RunBudget,
  type RunScope,
  Text,
  TRACE_EVENT_DATA,
  type Traced,
  type TracedCognitiveRead,
  type TraceEvent,
  TraceEventName,
  type TraceReader,
  type TraceRecorder,
  TraceRef,
} from "@beliefloop/contracts"

const invalid = (message: string) => new OperationError(OperationErrorCode.InvalidInput, message)

const DEFAULT_BUDGET: RunBudget = { maxTokens: 15_000, maxModelCalls: 7, timeoutMs: 60_000 }

// SIMULATED. Records events in memory, in order, with a fixed clock.
export class SimulatedTrace implements Pick<TraceReader, "findJudgment"> {
  readonly events: TraceEvent[] = []
  private readonly judgments = new Map<Id, RecordedJudgment>()
  private readonly tasks = new Map<Id, Id>()

  recorder(runId: Id, { taskId, actor }: Pick<InvocationContext, "taskId" | "actor">): TraceRecorder {
    const owner = this.tasks.get(runId) ?? taskId
    this.tasks.set(runId, owner)
    const append = (name: TraceEventName, data: unknown, links: TraceRef[] = []): TraceRef => {
      if (owner !== taskId) throw invalid("This run belongs to another task")
      const trace = { runId, sequence: this.eventsOf(runId).length }
      const timestamp = new Date(Date.UTC(2026, 0, 1) + this.events.length * 1000).toISOString()
      this.events.push({ ...trace, timestamp, name, links, data: toJson(data) })
      return trace
    }
    const returned = (read: TraceRef) => {
      const event = this.eventsOf(read.runId)[read.sequence]
      return read.runId === runId && event ? referencesIn(event) : null
    }
    const searched = ({ sequence }: TraceRef) => isAnsweredSearch(this.eventsOf(runId)[sequence]!)
    return {
      record: async ({ name, data, links = [] }) => {
        const known = Object.hasOwn(TRACE_EVENT_DATA, name) && (name as string) !== TraceEventName.JudgmentRecorded
        const schema = name === TraceEventName.MaintenanceRecorded ? Maintenance : known && TRACE_EVENT_DATA[name]
        const parsed = schema && schema.safeParse(data)
        if (!parsed || !parsed.success) throw invalid(parsed ? parsed.error.message : `cannot record ${name}`)
        if (!links.every(link => TraceRef.safeParse(link).success)) throw invalid("has an invalid link")
        if (name === TraceEventName.RunStarted) {
          const { invocation } = TRACE_EVENT_DATA[TraceEventName.RunStarted].parse(parsed.data)
          if (invocation.taskId !== taskId) throw invalid("names another operation than this run's task")
        }
        if (name === TraceEventName.MaintenanceRecorded) {
          const { operationId, changes } = Maintenance.parse(parsed.data)
          if (operationId !== taskId) throw invalid("names another operation than this run's task")
          if (changes.some(({ reads }) => reads.some(read => !returned(read)))) throw invalid("names a read it did not make")
        }
        if (name === TraceEventName.DispositionRecorded) {
          const disposition = Disposition.parse(parsed.data)
          const judgment = this.judgments.get(disposition.candidate.operationId)?.record ?? null
          const problem = findDispositionProblem(disposition, judgment, { actor: actor.kind, returned, searched })
          if (problem) throw invalid(problem)
        }
        return append(name, parsed.data, links)
      },
      recordJudgment: async (unit, judgment) => {
        if (!JUDGING_ROLES.has(actor.kind)) {
          throw new OperationError(OperationErrorCode.Forbidden, `${actor.kind} cannot record a judgment`)
        }
        const parsed = Judgment.safeParse({ results: judgment.results })
        const problem = parsed.success ? findJudgmentProblem(unit, parsed.data, { actor: actor.kind, returned }) : parsed.error.message
        if (!parsed.success || problem) throw new OperationError(OperationErrorCode.InvalidInput, problem!)
        const record: JudgmentRecord = { operationId: taskId, ...parsed.data }
        if (this.judgments.has(taskId)) {
          throw new OperationError(OperationErrorCode.AlreadyDecided, "This operation already has a judgment")
        }
        const recorded = { trace: append(TraceEventName.JudgmentRecorded, record), record }
        this.judgments.set(taskId, recorded)
        return recorded
      },
    }
  }

  async findJudgment(operationId: Id): Promise<ReadOutcome<RecordedJudgment>> {
    const value = this.judgments.get(operationId)
    return value ? { status: ReadStatus.Ok, value } : { status: ReadStatus.NotFound }
  }

  eventsOf(runId: Id): TraceEvent[] {
    return this.events.filter(event => event.runId === runId)
  }
}

// Bytes never enter a trace. The SourceRef recorded beside them is enough to read them again.
export function toJson(value: unknown): JsonValue {
  // A Buffer reaches a replacer already converted by its own `toJSON`, so this looks at the original.
  function withoutBytes(this: Record<string, unknown>, key: string, item: unknown) {
    if (typeof item === "number" && !Number.isFinite(item)) throw invalid("A trace cannot hold a number that is not finite")
    return this[key] instanceof Uint8Array ? undefined : item
  }
  return JsonValue.parse(JSON.parse(JSON.stringify(value, withoutBytes) ?? "null"))
}

// A message can repeat what a vendor sent and break the rule for Text, and then the end could not be recorded. The code
// replaces such a message as a whole, so no recorded message differs from the real one without showing it.
function recordableFailure(error: OperationError): OperationFailure {
  const failure = error.toFailure()
  return Text.safeParse(failure.message).success ? failure : { ...failure, message: failure.code }
}

// Records one call with its start and with its result or failure.
export async function tracedCall<T>(
  recorder: TraceRecorder,
  operation: string,
  input: unknown,
  call: () => Promise<T>,
): Promise<Traced<T>> {
  const callId = crypto.randomUUID()
  await recorder.record({ name: TraceEventName.CallStarted, data: { callId, operation, input: toJson(input) } })
  const end = (output: JsonValue, failure: OperationFailure | null) =>
    recorder.record({ name: TraceEventName.CallEnded, data: { callId, output, failure } })
  let result: T
  try {
    result = await call()
  } catch (error) {
    if (error instanceof OperationError) await end(null, recordableFailure(error)).catch(() => {})
    throw error
  }
  return { result, trace: await end(toJson(result), null) }
}

export function traceReads(read: CognitiveRead, scope: RunScope): TracedCognitiveRead {
  const recorder = scope.trace
  return {
    search: query => tracedCall(recorder, "read.search", query, () => read.search(query, scope)),
    get: ref => tracedCall(recorder, "read.get", ref, () => read.get(ref)),
    readSource: (ref, options) =>
      tracedCall(recorder, "read.source", { ref, ...options }, () => read.readSource(ref, options)),
    listCapabilities: () => tracedCall(recorder, "read.capabilities", null, () => read.listCapabilities()),
    invoke: (capability, input) =>
      tracedCall(recorder, "read.invoke", { capability, input }, () => read.invoke(capability, input, scope)),
  }
}

export function simulatedExecution(options: {
  taskId: Id
  actor: ActorRef
  trace: Pick<SimulatedTrace, "recorder">
  attempt?: number
  causes?: Id[]
  budget?: Partial<RunBudget>
  signal?: AbortSignal
}): ExecutionContext {
  const { taskId, actor, trace, attempt = 1, causes = [] } = options
  const budget = { ...DEFAULT_BUDGET, ...options.budget }
  const runId = `simulated-run-${taskId}-${attempt}`
  const invocation: InvocationContext = { taskId, causes, actor, budget }
  return {
    ...invocation,
    runId,
    signal: options.signal ?? new AbortController().signal,
    trace: trace.recorder(runId, invocation),
    allowance: simulatedAllowance(budget),
  }
}

function simulatedAllowance({ maxTokens, maxModelCalls }: RunBudget): RunAllowance {
  let tokens = maxTokens
  let modelCalls = maxModelCalls
  return {
    remaining: () => ({ tokens, modelCalls }),
    startCall() {
      if (tokens === 0 || modelCalls === 0) return false
      modelCalls -= 1
      return true
    },
    recordUsage(usage) {
      if (usage) tokens = Math.max(0, tokens - usage.totalTokens)
    },
  }
}

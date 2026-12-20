import {
  type ActorRef,
  type CognitiveRead,
  type ExecutionContext,
  findJudgmentProblem,
  type Id,
  type InvocationContext,
  JsonValue,
  JUDGING_ROLES,
  JudgmentRecord,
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
  TRACE_EVENT_DATA,
  type Traced,
  type TracedCognitiveRead,
  type TraceEvent,
  TraceEventName,
  type TraceReader,
  type TraceRecorder,
  type TraceRef,
} from "../../contracts"

const DEFAULT_BUDGET: RunBudget = { maxTokens: 15_000, maxModelCalls: 7, timeoutMs: 60_000 }

// SIMULATED. Records events in memory, in order, with a fixed clock.
export class SimulatedTrace implements Pick<TraceReader, "findJudgment"> {
  readonly events: TraceEvent[] = []
  private readonly judgments = new Map<Id, RecordedJudgment>()

  recorder(runId: Id, { taskId, actor }: Pick<InvocationContext, "taskId" | "actor">): TraceRecorder {
    const append = (name: TraceEventName, data: unknown, links: TraceRef[] = []): TraceRef => {
      const trace = { runId, sequence: this.eventsOf(runId).length }
      const timestamp = new Date(Date.UTC(2026, 0, 1) + this.events.length * 1000).toISOString()
      this.events.push({ ...trace, timestamp, name, links, data: toJson(TRACE_EVENT_DATA[name].parse(data)) })
      return trace
    }
    const returned = (read: TraceRef) => {
      const event = this.eventsOf(read.runId)[read.sequence]
      return read.runId === runId && event ? referencesIn(event) : null
    }
    return {
      record: async ({ name, data, links }) => append(name, data, links),
      recordJudgment: async (unit, judgment) => {
        if (!JUDGING_ROLES.has(actor.kind)) {
          throw new OperationError(OperationErrorCode.Forbidden, `${actor.kind} cannot record a judgment`)
        }
        const parsed = JudgmentRecord.safeParse({ ...judgment, operationId: taskId })
        const problem = parsed.success ? findJudgmentProblem(unit, parsed.data, { actor: actor.kind, returned }) : parsed.error.message
        if (!parsed.success || problem) throw new OperationError(OperationErrorCode.InvalidInput, problem!)
        if (this.judgments.has(taskId)) {
          throw new OperationError(OperationErrorCode.AlreadyDecided, "This operation already has a judgment")
        }
        const recorded = { trace: append(TraceEventName.JudgmentRecorded, parsed.data), record: parsed.data }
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
  const withoutBytes = (_: string, item: unknown) => (item instanceof Uint8Array ? undefined : item)
  return JsonValue.parse(JSON.parse(JSON.stringify(value, withoutBytes) ?? "null"))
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
  try {
    const result = await call()
    return { result, trace: await end(toJson(result), null) }
  } catch (error) {
    if (error instanceof OperationError) await end(null, error.toFailure())
    throw error
  }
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
  trace: SimulatedTrace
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

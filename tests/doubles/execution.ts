import {
  type AuthorizationContext,
  type CognitiveRead,
  type ExecutionContext,
  type Id,
  type InvocationContext,
  JsonValue,
  OperationError,
  OperationErrorCode,
  type RunAllowance,
  type RunBudget,
  TRACE_EVENT_DATA,
  type TracedCognitiveRead,
  type TraceEvent,
  TraceEventName,
  type TraceReader,
  type TraceRecorder,
} from "../../contracts"

const DEFAULT_BUDGET: RunBudget = { maxTokens: 15_000, maxModelCalls: 7, timeoutMs: 60_000 }

// SIMULATED. Records events in memory, in order, with a fixed clock.
export class SimulatedTrace implements Pick<TraceReader, "findJudgment"> {
  readonly events: TraceEvent[] = []
  private readonly workspaces = new Map<Id, Id>()

  recorder(runId: Id, workspaceId: Id): TraceRecorder {
    this.workspaces.set(runId, workspaceId)
    return {
      record: async ({ name, data, links = [] }) => {
        const sequence = this.events.filter(event => event.runId === runId).length
        const timestamp = new Date(Date.UTC(2026, 0, 1) + this.events.length * 1000).toISOString()
        this.events.push({ runId, sequence, timestamp, name, links, data: toJson(TRACE_EVENT_DATA[name].parse(data)) })
        return { runId, sequence }
      },
    }
  }

  async findJudgment(operationId: Id, authorization: AuthorizationContext) {
    for (const { runId, sequence, name, data } of this.events) {
      if (name !== TraceEventName.JudgmentRecorded || this.workspaces.get(runId) !== authorization.workspaceId) continue
      const recorded = TRACE_EVENT_DATA[TraceEventName.JudgmentRecorded].parse(data)
      if (recorded.judgment.operationId === operationId) return { trace: { runId, sequence }, recorded }
    }
    return null
  }
}

// Bytes never enter a trace. The SourceRef recorded beside them is enough to read them again.
export function toJson(value: unknown): JsonValue {
  const withoutBytes = (_: string, item: unknown) => (item instanceof Uint8Array ? undefined : item)
  return JsonValue.parse(JSON.parse(JSON.stringify(value, withoutBytes) ?? "null"))
}

export function traceReads(read: CognitiveRead, recorder: TraceRecorder): TracedCognitiveRead {
  let calls = 0
  const traced =
    <A extends unknown[], R>(operation: string, call: (...args: A) => Promise<R>) =>
    async (...args: A) => {
      const callId = `read-${++calls}`
      await recorder.record({ name: TraceEventName.CallStarted, data: { callId, operation, input: toJson(args[0]) } })
      const result = await call(...args)
      const data = { callId, output: toJson(result), failure: null }
      return { result, trace: await recorder.record({ name: TraceEventName.CallEnded, data }) }
    }
  return {
    search: traced("read.search", read.search.bind(read)),
    get: traced("read.get", read.get.bind(read)),
    readSource: traced("read.source", read.readSource.bind(read)),
    listCapabilities: traced("read.capabilities", read.listCapabilities.bind(read)),
    invoke: traced("read.invoke", read.invoke.bind(read)),
  }
}

export function simulatedExecution(options: {
  taskId: Id
  authorization: AuthorizationContext
  trace: SimulatedTrace
  attempt?: number
  budget?: Partial<RunBudget>
  signal?: AbortSignal
}): ExecutionContext {
  const { taskId, authorization, trace, attempt = 1 } = options
  const budget = { ...DEFAULT_BUDGET, ...options.budget }
  const runId = `simulated-run-${taskId}-${attempt}`
  const invocation: InvocationContext = { taskId, rootId: taskId, causeId: taskId, causes: [], authorization, budget }
  return {
    ...invocation,
    runId,
    signal: options.signal ?? new AbortController().signal,
    trace: trace.recorder(runId, authorization.workspaceId),
    allowance: simulatedAllowance(budget),
  }
}

function simulatedAllowance({ maxTokens, maxModelCalls }: RunBudget): RunAllowance {
  let tokens = maxTokens
  let modelCalls = maxModelCalls
  return {
    remaining: () => ({ tokens, modelCalls }),
    reserve(requested) {
      if (requested > tokens || modelCalls === 0) return null
      tokens -= requested
      modelCalls -= 1
      let settled = false
      return {
        settle(usage) {
          if (settled) throw new OperationError(OperationErrorCode.InvalidInput, "Reservation was already settled")
          settled = true
          if (usage) tokens += requested - usage.totalTokens
        },
      }
    },
  }
}

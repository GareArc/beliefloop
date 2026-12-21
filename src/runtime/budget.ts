import {
  type Id,
  type InvocationContext,
  OperationError,
  OperationErrorCode,
  type RunBudget,
  TRACE_EVENT_DATA,
  type TraceEvent,
  TraceEventName,
} from "../../contracts"
import { breakDownUsage, type NewTraceEvent, type TraceStore } from "../modules/trace"

// Says from the model that a call recorded whether it costs, so that a later configuration changes nothing.
export type IsCharged = (model: string) => boolean

// Decides about one more model call of a task, from the events of all its runs.
export type CallAdmission = {
  isNeededFor(event: NewTraceEvent): boolean
  check(history: TraceEvent[]): void
}

export async function historyOf(traces: Pick<TraceStore, "runsOf" | "findRun">, taskId: Id): Promise<TraceEvent[]> {
  const runs = await Promise.all((await traces.runsOf(taskId)).map(runId => traces.findRun(runId)))
  return runs.flatMap(run => run?.events ?? [])
}

export function firstInvocation(history: TraceEvent[]): InvocationContext | undefined {
  const started = history.find(({ name }) => name === TraceEventName.RunStarted)
  return started && TRACE_EVENT_DATA[TraceEventName.RunStarted].parse(started.data).invocation
}

// A call without an end used one call and an unknown number of tokens. The usage lines join each call within its run.
function spentBy(history: TraceEvent[], isCharged: IsCharged) {
  const lines = breakDownUsage(history).filter(({ model }) => isCharged(model))
  return {
    modelCalls: lines.reduce((total, { calls }) => total + calls, 0),
    tokens: lines.reduce((total, { tokens }) => total + tokens.totalTokens.known, 0),
  }
}

export function remainingOf(
  { maxTokens, maxModelCalls }: Pick<RunBudget, "maxTokens" | "maxModelCalls">,
  history: TraceEvent[],
  isCharged: IsCharged,
) {
  const spent = spentBy(history, isCharged)
  return {
    maxTokens: Math.max(0, maxTokens - spent.tokens),
    maxModelCalls: Math.max(0, maxModelCalls - spent.modelCalls),
  }
}

export const createCallAdmission = (isCharged: IsCharged): CallAdmission => ({
  isNeededFor({ name, data }) {
    if (name !== TraceEventName.CallStarted) return false
    const { model } = TRACE_EVENT_DATA[TraceEventName.CallStarted].parse(data)
    return model !== undefined && isCharged(model.model)
  },
  // The first run of the task fixed its limit. The allowance of a run only knows what it read at its start.
  check(history) {
    const first = firstInvocation(history)
    if (!first) throw new OperationError(OperationErrorCode.InvalidInput, "No run of this task has started")
    if (remainingOf(first.budget, history, isCharged).maxModelCalls > 0) return
    throw new OperationError(OperationErrorCode.BudgetExhausted, "The task has used all its model calls")
  },
})

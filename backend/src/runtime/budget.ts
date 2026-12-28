import {
  type RunActor,
  type Id,
  type InvocationContext,
  OperationError,
  OperationErrorCode,
  type RunBudget,
  TRACE_EVENT_DATA,
  type TraceEvent,
  TraceEventName,
} from "@beliefloop/contracts"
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

// A retry starts with what the earlier runs left, which is never more than the first run had, and with its actor and
// causes. So the run with the largest allowance holds the original one, whatever clock stamped it or whatever its ID.
// Runs that tie on both spent nothing that costs in between, and their invocations are the same apart from the deadline.
// Only the Runner starts a run, with the first event of the run, so a later `run.started` in a run counts for nothing.
function originalInvocation(history: TraceEvent[]): InvocationContext<RunActor> | undefined {
  const firsts = [...Map.groupBy(history, ({ runId }) => runId).values()].map(events =>
    events.reduce((first, event) => (event.sequence < first.sequence ? event : first)),
  )
  const invocations = firsts
    .filter(({ name }) => name === TraceEventName.RunStarted)
    .map(({ data }) => TRACE_EVENT_DATA[TraceEventName.RunStarted].parse(data).invocation)
  const larger = (a: InvocationContext<RunActor>, b: InvocationContext<RunActor>) =>
    b.budget.maxModelCalls > a.budget.maxModelCalls ||
    (b.budget.maxModelCalls === a.budget.maxModelCalls && b.budget.maxTokens > a.budget.maxTokens)
  return invocations.reduce<InvocationContext<RunActor> | undefined>((found, next) => (found && !larger(found, next) ? found : next), undefined)
}

// A call that met a pause was never sent. Its number is unique among all runs.
function withoutUnsent(history: TraceEvent[]): TraceEvent[] {
  const callOf = ({ name, data }: TraceEvent) => {
    if (name === TraceEventName.CallStarted) return TRACE_EVENT_DATA[name].parse(data).callId
    return name === TraceEventName.CallEnded ? TRACE_EVENT_DATA[name].parse(data).callId : null
  }
  const unsent = new Set(
    history.flatMap(({ name, data }) => {
      if (name !== TraceEventName.CallEnded) return []
      const { callId, failure } = TRACE_EVENT_DATA[name].parse(data)
      return failure?.code === OperationErrorCode.Paused ? [callId] : []
    }),
  )
  return unsent.size === 0 ? history : history.filter(event => !unsent.has(callOf(event) ?? ""))
}

// A call without an end used one call and an unknown number of tokens. The usage lines join each call within its run.
function spentBy(history: TraceEvent[], isCharged: IsCharged) {
  const lines = breakDownUsage(withoutUnsent(history)).filter(({ model }) => isCharged(model))
  return {
    modelCalls: lines.reduce((total, { calls }) => total + calls, 0),
    tokens: lines.reduce((total, { tokens }) => total + tokens.totalTokens.known, 0),
  }
}

export type Allowance = { original: InvocationContext<RunActor>; left: Pick<RunBudget, "maxTokens" | "maxModelCalls"> }

// The original invocation of a task and what all its runs left of its budget. Undefined before its first run. Resuming a
// task and admitting a model call both go by it.
export function allowanceOf(history: TraceEvent[], isCharged: IsCharged): Allowance | undefined {
  const original = originalInvocation(history)
  if (!original) return undefined
  const { maxTokens, maxModelCalls } = original.budget
  const spent = spentBy(history, isCharged)
  const left = { maxTokens: Math.max(0, maxTokens - spent.tokens), maxModelCalls: Math.max(0, maxModelCalls - spent.modelCalls) }
  return { original, left }
}

export const createCallAdmission = (isCharged: IsCharged): CallAdmission => ({
  isNeededFor({ name, data }) {
    if (name !== TraceEventName.CallStarted) return false
    const { model } = TRACE_EVENT_DATA[TraceEventName.CallStarted].parse(data)
    return model !== undefined && isCharged(model.model)
  },
  // The original invocation fixed the limit of the task. The allowance of a run only knows what it read at its start.
  check(history) {
    const allowance = allowanceOf(history, isCharged)
    if (!allowance) throw new OperationError(OperationErrorCode.InvalidInput, "No run of this task has started")
    if (allowance.left.maxModelCalls > 0) return
    throw new OperationError(OperationErrorCode.BudgetExhausted, "The task has used all its model calls")
  },
})

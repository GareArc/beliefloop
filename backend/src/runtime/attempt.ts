import {
  type ActorRef,
  type ExecutionContext,
  type Id,
  type InvocationContext,
  OperationError,
  OperationErrorCode,
  type OperationFailure,
  type RunBudget,
} from "@beliefloop/contracts"
import type { TraceStore } from "../modules/trace"
import { allowanceOf, historyOf, type IsCharged } from "./budget"
import type { TaskOwner } from "./dispatch-store"
import type { StoppableRunner } from "./runner"

// What every kind of task needs to make one attempt.
export type AttemptPorts = {
  // Its runs can spend a model call and decide only while `owner` holds the task.
  runnerFor(owner: TaskOwner): StoppableRunner
  traces: Pick<TraceStore, "runsOf" | "findRun">
  isCharged: IsCharged
}

export type AttemptOptions = {
  stop?: AbortSignal
  // The last attempt of a task that used up its attempts. It can finish what was recorded, but not infer anything.
  closing?: { lastFailure: OperationFailure | null }
}

// A later attempt must repeat the commit of the first one exactly and can only spend what is left. So both come from the
// original invocation in Trace, even if the configuration has changed since. Only the deadline is always new.
export async function resume(
  { traces, isCharged }: AttemptPorts,
  { taskId, causes, actor }: { taskId: Id; causes: Id[]; actor: ActorRef },
  { timeoutMs, ...budget }: RunBudget,
): Promise<InvocationContext> {
  const { original, left } = allowanceOf(await historyOf(traces, taskId), isCharged) ?? { original: { causes, actor }, left: budget }
  if (original.actor.kind !== actor.kind) throw new OperationError(OperationErrorCode.InvalidInput, "This task belongs to another role")
  return { taskId, causes: original.causes, actor: { kind: actor.kind, id: original.actor.id }, budget: { ...left, timeoutMs } }
}

// The role gets its own copies of the invocation data, so nothing it changes reaches the commit, Trace or a later task.
// The signal and the allowance stay shared, because they must keep working while it runs.
export const forRole = (context: ExecutionContext): ExecutionContext => ({
  ...context,
  actor: { ...context.actor },
  causes: [...context.causes],
  budget: { ...context.budget },
})

const describe = (failure: OperationFailure | null) =>
  failure ? `The last failure was ${failure.code}: ${failure.message}` : "The last attempt stopped without a result."

export const exhausted = (lastFailure: OperationFailure | null) =>
  new OperationError(OperationErrorCode.BudgetExhausted, `No attempt is left and nothing was decided. ${describe(lastFailure)}`)

export const stillDecided = (error: OperationError) =>
  new OperationError(error.code, `No attempt is left, but a recorded decision is waiting. ${describe(error.toFailure())}`)

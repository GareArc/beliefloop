import { z } from "zod"
import { AuthorizationContext } from "./authorization"
import type { ModelUsage } from "./model"
import { Id } from "./primitives"
import type { TraceRecorder } from "./trace"

// What is left for this attempt, after earlier attempts. Zero still allows recorded work to be finished.
// `maxModelCalls` counts physical calls, so retries and repairs use it up too.
export const RunBudget = z.strictObject({
  maxTokens: z.int().nonnegative(),
  maxModelCalls: z.int().nonnegative(),
  timeoutMs: z.int().positive(),
})
export type RunBudget = z.infer<typeof RunBudget>

// Serializable, so Runtime can persist a dispatch and rebuild the call after a restart.
// - taskId: the same for every attempt. A task makes at most one commit and one judgment, and this is the
//   operation ID of both. Only a genuinely new decision is a new task.
// - causes: the operation IDs of the commits behind it. Trace joins them to their runs through `taskId`.
// - rootId: the signal or manual trigger that started the chain, or `taskId` if the causes have different roots.
// - causeId: the one thing that led directly to this task, or `taskId` if there are several causes.
export const InvocationContext = z.strictObject({
  taskId: Id,
  rootId: Id,
  causeId: Id,
  causes: z.array(Id),
  authorization: AuthorizationContext,
  budget: RunBudget,
})
export type InvocationContext = z.infer<typeof InvocationContext>

export interface AllowanceReservation {
  // Null means the vendor reported no total. The reservation then stays charged in full.
  settle(usage: ModelUsage | null): void
}

// Shared only by the calls of one run. The model gateway reserves and settles; roles only read what remains.
export interface RunAllowance {
  remaining(): { tokens: number; modelCalls: number }
  // Null when the call does not fit. The caller must then stop or finish without it.
  reserve(tokens: number): AllowanceReservation | null
}

// What one attempt adds to its invocation. Module-specific resources do not belong here.
// An aborted `signal` carries an OperationError as its reason: timeout for the deadline, cancelled otherwise.
export type ExecutionContext = InvocationContext & {
  runId: Id
  signal: AbortSignal
  trace: TraceRecorder
  allowance: RunAllowance
}

export interface Runner {
  run<T>(invocation: InvocationContext, operation: (context: ExecutionContext) => Promise<T>): Promise<T>
}

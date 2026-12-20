import { z } from "zod"
import { AuthorizationContext } from "./authorization"
import type { ModelUsage } from "./model"
import { Id, TraceRef } from "./primitives"
import type { TraceRecorder } from "./trace"

// Limits for one task. `maxModelCalls` counts physical calls, so retries and repairs use it up too.
export const RunBudget = z.strictObject({
  maxTokens: z.int().positive(),
  maxModelCalls: z.int().positive(),
  timeoutMs: z.int().positive(),
})
export type RunBudget = z.infer<typeof RunBudget>

// Serializable, so Runtime can persist a dispatch and rebuild the call after a restart.
// - taskId: the same for every attempt. It is also the operation ID of the task's one commit and judgment.
// - rootId: the external signal or manual trigger that started the chain.
// - causeId: the task or commit that led directly to this one.
// - causes: the recorded events behind it. A batch can have several.
export const InvocationContext = z.strictObject({
  taskId: Id,
  rootId: Id,
  causeId: Id,
  causes: z.array(TraceRef),
  authorization: AuthorizationContext,
  budget: RunBudget,
})
export type InvocationContext = z.infer<typeof InvocationContext>

export interface AllowanceReservation {
  // Null means the vendor reported no total. The reservation then stays charged in full.
  settle(usage: ModelUsage | null): void
}

// Shared only by the calls of one run. Reserve estimated input plus the output cap before each model call.
export interface RunAllowance {
  remaining(): { tokens: number; modelCalls: number }
  // Null when the call does not fit. The caller must then stop or finish without it.
  reserve(tokens: number): AllowanceReservation | null
}

// What one attempt adds to its invocation. Module-specific resources do not belong here.
export type ExecutionContext = InvocationContext & {
  runId: Id
  signal: AbortSignal
  trace: TraceRecorder
  allowance: RunAllowance
}

export interface Runner {
  run<T>(invocation: InvocationContext, operation: (context: ExecutionContext) => Promise<T>): Promise<T>
}

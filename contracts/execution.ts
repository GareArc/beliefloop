import { z } from "zod"
import { type ActorRef, RunActor } from "./actor"
import type { ModelUsage } from "./model"
import { Id } from "./primitives"
import type { TraceRecorder } from "./trace"

// Tokens and calls are what earlier attempts left over. Zero still allows recorded work to be finished.
// - maxTokens is a soft limit. No call starts at zero, but the last call may pass it.
// - maxModelCalls is a hard limit on physical calls, so transport retries and repairs use it up too.
// - timeoutMs is the hard deadline of this one attempt.
export const RunBudget = z.strictObject({
  maxTokens: z.int().nonnegative(),
  maxModelCalls: z.int().nonnegative(),
  timeoutMs: z.int().positive(),
})
export type RunBudget = z.infer<typeof RunBudget>

// Serializable, so Runtime can persist a dispatch and rebuild the call after a restart.
// - taskId: the same for every attempt. A task makes at most one commit and one judgment, and this is the
//   operation ID of both. Only a genuinely new decision is a new task.
// - causes: the IDs of the operations that triggered it. Trace follows them to the root.
export const InvocationContext = z.strictObject({
  taskId: Id,
  causes: z.array(Id),
  actor: RunActor,
  budget: RunBudget,
})
// A role records what it finds, so it has to be an actor that may. Only what serves every run takes a `RunActor`.
export type InvocationContext<A extends RunActor = ActorRef> = Omit<z.infer<typeof InvocationContext>, "actor"> & { actor: A }

// Shared by the calls of one run. Only the model gateway changes it; roles read what remains.
export interface RunAllowance {
  remaining(): { tokens: number; modelCalls: number }
  // Takes one physical call. False when no call or no token is left, and then the call must not start.
  startCall(): boolean
  // Subtracts what the call reported, down to zero. Trace keeps the actual number, and unknown usage as unknown.
  recordUsage(usage: ModelUsage | null): void
}

// What one attempt adds to its invocation. Module-specific resources do not belong here.
// An aborted `signal` carries an OperationError as its reason: timeout for the deadline, cancelled otherwise.
export type ExecutionContext<A extends RunActor = ActorRef> = InvocationContext<A> & {
  runId: Id
  signal: AbortSignal
  trace: TraceRecorder
  allowance: RunAllowance
}

export interface Runner {
  run<T, A extends RunActor>(invocation: InvocationContext<A>, operation: (context: ExecutionContext<A>) => Promise<T>): Promise<T>
}

import { OperationError, OperationErrorCode } from "@beliefloop/contracts"

// Stands before every call that costs money, whoever asks for it: a person, a schedule, a retry or the next step of a run
// that goes on. A pause that was acknowledged is never followed by a new call, in no process of this deployment.
export interface PaidCallGate {
  // Rejects with `paused` while calls are paused, and with `unavailable` if nobody can tell. Lets a caller stop before it
  // spends anything on a call that `issue` would refuse.
  check(): Promise<void>
  // Runs `send`, which starts one physical request, while no pause can be acknowledged. Resolves like `send`. A request that
  // was started before the pause may finish.
  issue<T>(send: () => Promise<T>): Promise<T>
}

export const paidCallsPaused = () => new OperationError(OperationErrorCode.Paused, "An Admin paused all paid model calls")

// For a script without a deployment, such as an evaluation that spends on purpose.
export const OPEN_GATE: PaidCallGate = { check: async () => {}, issue: send => send() }

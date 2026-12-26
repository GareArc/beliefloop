import { z } from "zod"
import { Text, type ValueOf } from "./primitives"

// - unavailable: if this was a write, it may have happened. Recover it under its original operation ID.
// - paused: an Admin paused every paid model call. Nothing is wrong with the task. It waits, loses no attempt and goes on
//   after the release.
// - forbidden: a role tried something that its role does not allow. It never means that a reader lacks access.
export const OperationErrorCode = {
  AlreadyDecided: "already_decided",
  Unavailable: "unavailable",
  Timeout: "timeout",
  MalformedOutput: "malformed_output",
  TruncatedOutput: "truncated_output",
  Refused: "refused",
  Cancelled: "cancelled",
  BudgetExhausted: "budget_exhausted",
  UnsupportedCapability: "unsupported_capability",
  Misconfigured: "misconfigured",
  Paused: "paused",
  InvalidInput: "invalid_input",
  Forbidden: "forbidden",
} as const
export type OperationErrorCode = ValueOf<typeof OperationErrorCode>

// Trying again can help. A Harness may repair malformed or truncated output once. It never retries a refusal.
const RETRYABLE: ReadonlySet<OperationErrorCode> = new Set([
  OperationErrorCode.AlreadyDecided,
  OperationErrorCode.Unavailable,
  OperationErrorCode.Timeout,
  OperationErrorCode.MalformedOutput,
  OperationErrorCode.TruncatedOutput,
])

export const OperationFailure = z.strictObject({
  code: z.enum(OperationErrorCode),
  message: Text,
  retryable: z.boolean(),
})
export type OperationFailure = z.infer<typeof OperationFailure>

// Outcomes a caller must branch on are return values (MutationResult, ReadOutcome, AdmissionResult).
// Every other expected failure rejects with this error. The message must not contain secrets.
export class OperationError extends Error {
  override name = "OperationError"

  constructor(
    readonly code: OperationErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
  }

  toFailure(): OperationFailure {
    return { code: this.code, message: this.message, retryable: RETRYABLE.has(this.code) }
  }
}

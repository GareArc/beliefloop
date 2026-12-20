import { z } from "zod"
import { Text, type ValueOf } from "./primitives"

// - conflict: a target moved, so this decision is stale and nothing was written. Runtime reports it and applies
//   the role's policy. It never retries the decision, rebases it or asks for a new one on its own.
// - behind: a required projection has not caught up. Defer the task without counting an attempt.
// - unavailable: if this was a write, it may have happened. Recover it under its original operation ID.
export const OperationErrorCode = {
  Conflict: "conflict",
  Behind: "behind",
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
  InvalidInput: "invalid_input",
  Forbidden: "forbidden",
} as const
export type OperationErrorCode = ValueOf<typeof OperationErrorCode>

const TRANSIENT: ReadonlySet<OperationErrorCode> = new Set([
  OperationErrorCode.Behind,
  OperationErrorCode.AlreadyDecided,
  OperationErrorCode.Unavailable,
  OperationErrorCode.Timeout,
  OperationErrorCode.MalformedOutput,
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
    return { code: this.code, message: this.message, retryable: TRANSIENT.has(this.code) }
  }
}

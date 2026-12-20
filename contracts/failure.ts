import { z } from "zod"
import { Text, type ValueOf } from "./primitives"

export const OperationErrorCode = {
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
} as const
export type OperationErrorCode = ValueOf<typeof OperationErrorCode>

const TRANSIENT: ReadonlySet<OperationErrorCode> = new Set([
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

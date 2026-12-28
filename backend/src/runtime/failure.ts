import { OperationError, OperationErrorCode, type OperationFailure, Text } from "@beliefloop/contracts"

// Any other error is a bug or a leaked error of a library, and its message may hold a secret. Nobody knows how far the
// operation came, which is what `unavailable` says: recover it under its operation ID.
export function toOperationError(error: unknown): OperationError {
  if (error instanceof OperationError) return error
  const name = error instanceof Error ? error.constructor.name : typeof error
  const message = `The operation stopped with an unexpected ${name}`
  return new OperationError(OperationErrorCode.Unavailable, message, { cause: error })
}

// A message that breaks the rule for Text could not be recorded, so the code replaces it as a whole.
export function toFailure(error: OperationError): OperationFailure {
  const failure = error.toFailure()
  return Text.safeParse(failure.message).success ? failure : { ...failure, message: failure.code }
}

// Where an unexpected error came from, without its message.
export function framesOf(error: unknown): string[] {
  const stack = error instanceof Error ? (error.stack ?? "") : ""
  return stack.split("\n").map(line => line.trim()).filter(line => line.startsWith("at "))
}

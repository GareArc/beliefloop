import { type AdmissionResult, AdmissionStatus, OperationErrorCode, type OperationFailure } from "../../contracts"

// A recorded failure as members may see it. The message about an answer that nobody accepted can quote that answer.
export function shownFailure(failure: OperationFailure | null): OperationFailure | null {
  if (failure?.code !== OperationErrorCode.MalformedOutput) return failure
  return { ...failure, message: "The model gave no answer that could be used" }
}

// The same for the conclusion of a Ticket: how its admission failed, or its last attempt before one.
export function lastFailureOf(admission: AdmissionResult | null, earlier: OperationFailure | null): OperationFailure | null {
  if (admission?.status === AdmissionStatus.Rejected) {
    const message = `Lifecycle rejected the admission: ${admission.rejection.status}`
    return { code: OperationErrorCode.InvalidInput, message, retryable: false }
  }
  return shownFailure(admission?.status === AdmissionStatus.Failed ? admission.failure : earlier)
}

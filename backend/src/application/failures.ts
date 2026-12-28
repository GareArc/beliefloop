import { type AdmissionResult, AdmissionStatus, OperationErrorCode, type OperationFailure } from "@beliefloop/contracts"

// A recorded failure as members may see it. The message about an answer that nobody accepted can quote that answer.
export function shownFailure(failure: OperationFailure | null): OperationFailure | null {
  if (failure?.code !== OperationErrorCode.MalformedOutput) return failure
  return { ...failure, message: "The model gave no answer that could be used" }
}

// Why an admission that is over admitted nothing. Null if nothing went wrong.
export function admissionFailure(admission: AdmissionResult): OperationFailure | null {
  if (admission.status === AdmissionStatus.Failed) return admission.failure
  if (admission.status !== AdmissionStatus.Rejected) return null
  return { code: OperationErrorCode.InvalidInput, message: `Lifecycle rejected the admission: ${admission.rejection.status}`, retryable: false }
}

// The same for the conclusion of a Ticket: how its admission failed, or its last attempt before one.
export function lastFailureOf(admission: AdmissionResult | null, earlier: OperationFailure | null): OperationFailure | null {
  return shownFailure(admission === null ? earlier : (admissionFailure(admission) ?? earlier))
}

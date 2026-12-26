import { OperationErrorCode, type OperationFailure } from "../../contracts"

// A recorded failure as members may see it. The message about an answer that nobody accepted can quote that answer.
export function shownFailure(failure: OperationFailure | null): OperationFailure | null {
  if (failure?.code !== OperationErrorCode.MalformedOutput) return failure
  return { ...failure, message: "The model gave no answer that could be used" }
}

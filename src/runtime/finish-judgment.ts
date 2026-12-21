import {
  type Commit,
  createsOf,
  type ExecutionContext,
  type LifecycleManager,
  type MutationRejection,
  MutationStatus,
  OperationError,
  OperationErrorCode,
  type RecordedJudgment,
  type ReviewDesk,
} from "../../contracts"
import { tracedCall } from "../modules/trace"

export type FinishJudgment = (recorded: RecordedJudgment, context: ExecutionContext) => Promise<Commit | null>

const CODE_OF_REJECTION: Readonly<Record<MutationRejection["status"], OperationErrorCode>> = {
  [MutationStatus.Unavailable]: OperationErrorCode.Unavailable,
  [MutationStatus.Forbidden]: OperationErrorCode.Forbidden,
  [MutationStatus.Invalid]: OperationErrorCode.InvalidInput,
  [MutationStatus.Conflict]: OperationErrorCode.InvalidInput,
  [MutationStatus.IdempotencyMismatch]: OperationErrorCode.InvalidInput,
}

// Carries out a recorded judgment for Runtime, which alone completes judgments: one commit through Lifecycle of what it
// creates, if it creates anything, under the original actor, causes and operation ID, and then its questions through
// the Review Desk. It infers nothing. Doing it again, in this run or a later one, gives the same commit and the same Reviews, because both
// go by the operation ID. A rejected write publishes nothing.
export function createFinishJudgment(ports: {
  lifecycle: Pick<LifecycleManager, "commit">
  desk: Pick<ReviewDesk, "publish">
}): FinishJudgment {
  async function write({ record }: RecordedJudgment, context: ExecutionContext): Promise<Commit | null> {
    const mutations = createsOf(record)
    if (mutations.length === 0) return null
    const { taskId: operation_id, actor, causes, trace } = context
    const submitted = { operation_id, mutations: mutations.length }
    const { result } = await tracedCall(trace, "lifecycle.commit", submitted, () =>
      ports.lifecycle.commit({ operation_id, actor, causes, mutations }, context),
    )
    if (result.status === MutationStatus.Committed) return result.commit
    throw new OperationError(CODE_OF_REJECTION[result.status], `The write was not accepted: ${result.status}`)
  }

  return async (recorded, context) => {
    context.signal.throwIfAborted()
    const commit = await write(recorded, context)
    context.signal.throwIfAborted()
    const { trace: judgment, record } = recorded
    await tracedCall(context.trace, "review.publish", { operationId: record.operationId }, () =>
      ports.desk.publish({ judgment, record, commit }),
    )
    return commit
  }
}

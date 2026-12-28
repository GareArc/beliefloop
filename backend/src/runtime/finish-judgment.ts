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
} from "@beliefloop/contracts"
import { tracedCall } from "../modules/trace"
import type { Clock } from "../shared/clock"
import { candidatesOf, type CandidateStore } from "./candidates"

export type FinishJudgment = (recorded: RecordedJudgment, context: ExecutionContext) => Promise<Commit | null>

const CODE_OF_REJECTION: Readonly<Record<MutationRejection["status"], OperationErrorCode>> = {
  [MutationStatus.Unavailable]: OperationErrorCode.Unavailable,
  [MutationStatus.Forbidden]: OperationErrorCode.Forbidden,
  [MutationStatus.Invalid]: OperationErrorCode.InvalidInput,
  [MutationStatus.Conflict]: OperationErrorCode.InvalidInput,
  [MutationStatus.IdempotencyMismatch]: OperationErrorCode.InvalidInput,
}

// Carries out a recorded judgment for Runtime, which alone completes judgments: one commit through Lifecycle of what it
// creates, if it creates anything, under the original actor, causes and operation ID, and then one private candidate per
// question. It infers and publishes nothing. Doing it again, in this run or a later one, gives the same commit and the
// same candidates, because both go by the operation ID. A rejected write leaves no candidate.
export function createFinishJudgment(ports: {
  lifecycle: Pick<LifecycleManager, "commit">
  candidates: Pick<CandidateStore, "stage">
  clock: Pick<Clock, "now">
  quietMs: number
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
    const candidates = candidatesOf(recorded.record, commit, new Date(ports.clock.now().getTime() + ports.quietMs))
    if (candidates.length === 0) return commit
    await tracedCall(context.trace, "candidates.stage", { candidates }, () => ports.candidates.stage(candidates))
    return commit
  }
}

import {
  AdmissionStatus,
  type AdmissionResult,
  type BeliefDraft,
  type ExecutionContext,
  HumanSignal,
  type HumanSignalIntake,
  type Id,
  type LifecycleManager,
  MutationStatus,
  MutationType,
  outputsOf,
  OutputType,
  type ReadOutcome,
  ReadStatus,
  type Review,
  type ReviewDesk,
  ReviewPublication,
  ReviewState,
  reviewTarget,
  type SourceRef,
} from "../../contracts"
import { contentHash } from "./cognitive-core"

// SIMULATED. Opens Reviews in memory. Nobody is notified.
export class RecordingReviewDesk implements ReviewDesk {
  private readonly published = new Map<Id, Review[]>()

  async publish(input: ReviewPublication): Promise<Review[]> {
    const { judgment, record, commit } = ReviewPublication.parse(input)
    const { operationId } = record
    const earlier = this.published.get(operationId)
    if (earlier) return earlier
    const reviews = outputsOf(record, OutputType.Review).map(({ position, output: { intent } }): Review => ({
      id: `simulated-review-${operationId}-${position.resultIndex}-${position.outputIndex}`,
      operationId,
      output: position,
      judgment,
      target: reviewTarget(record, position, commit),
      question: intent.question,
      reason: intent.reason,
      delivery: intent.delivery,
      state: ReviewState.Open,
      replies: [],
      createdAt: "2026-01-01T00:00:00.000Z",
    }))
    this.published.set(operationId, reviews)
    return reviews
  }

  async get(reviewId: Id): Promise<ReadOutcome<Review>> {
    const review = [...this.published.values()].flat().find(({ id }) => id === reviewId)
    return review ? { status: ReadStatus.Ok, value: review } : { status: ReadStatus.NotFound }
  }

  async findByOperation(operationId: Id): Promise<ReadOutcome<Review[]>> {
    const reviews = this.published.get(operationId)
    return reviews ? { status: ReadStatus.Ok, value: reviews } : { status: ReadStatus.NotFound }
  }
}

// SIMULATED. The test supplies the drafts that a real Human Provider would extract from the reply.
export class ScriptedIntake implements HumanSignalIntake {
  constructor(
    private readonly core: LifecycleManager,
    private readonly extract: (signal: HumanSignal, source: SourceRef) => BeliefDraft[],
  ) {}

  async submit(input: HumanSignal, context: ExecutionContext): Promise<AdmissionResult> {
    const signal = HumanSignal.parse(input)
    const bytes = new TextEncoder().encode(JSON.stringify(signal))
    const sourceRef = { source_id: `simulated-reply-${signal.submissionId}` }
    const drafts = this.extract(signal, sourceRef)
    if (drafts.length === 0) return { status: AdmissionStatus.Empty }

    const source = {
      id: sourceRef.source_id,
      media_type: "application/json",
      content_hash: contentHash(bytes),
      captured_at: "2026-01-01T00:00:00.000Z",
      origin: { location: `human-signal/${signal.submissionId}` },
      coverage: "The complete reply as submitted",
    }
    const result = await this.core.commit(
      {
        operation_id: context.taskId,
        actor: context.actor,
        causes: context.causes,
        sources: [{ source, bytes }],
        mutations: drafts.map(draft => ({ type: MutationType.Create, draft })),
      },
      context,
    )
    return result.status === MutationStatus.Committed
      ? { status: AdmissionStatus.Admitted, commit: result.commit, sources: [sourceRef] }
      : { status: AdmissionStatus.Rejected, rejection: result }
  }
}

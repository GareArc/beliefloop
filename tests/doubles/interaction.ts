import {
  AdmissionStatus,
  type AdmissionResult,
  type AuthorizationContext,
  type BeliefDraft,
  type CanonicalReader,
  type ExecutionContext,
  HumanSignal,
  type HumanSignalIntake,
  type Id,
  type LifecycleManager,
  MutationStatus,
  MutationType,
  type ReadOutcome,
  ReadStatus,
  type Review,
  type ReviewDesk,
  ReviewPublication,
  ReviewState,
  type SourceRef,
} from "../../contracts"
import { contentHash } from "./cognitive-core"

// SIMULATED. Opens Reviews in memory. Nobody is notified.
export class RecordingReviewDesk implements ReviewDesk {
  private readonly reviews = new Map<string, Review>()

  constructor(private readonly core: CanonicalReader) {}

  async publish(input: ReviewPublication, authorization: AuthorizationContext): Promise<Review[]> {
    const { operationId, judgment, reviews, commit } = ReviewPublication.parse(input)
    return reviews.map(({ target, question, reason, delivery }, reviewIndex) => {
      const id = `simulated-review-${operationId}-${reviewIndex}`
      const key = `${authorization.workspaceId} ${id}`
      const existing = this.reviews.get(key)
      if (existing) return existing
      const review: Review = {
        id,
        operationId,
        reviewIndex,
        judgment,
        target: "ref" in target ? target.ref : commit!.changes[target.mutationIndex]!.after,
        question,
        reason,
        delivery,
        state: ReviewState.Open,
        replies: [],
        createdAt: "2026-01-01T00:00:00.000Z",
      }
      this.reviews.set(key, review)
      return review
    })
  }

  async get(reviewId: Id, authorization: AuthorizationContext): Promise<ReadOutcome<Review>> {
    const review = this.reviews.get(`${authorization.workspaceId} ${reviewId}`)
    if (!review) return { status: ReadStatus.NotFound }
    const target = await this.core.get(review.target, authorization)
    return target.status === ReadStatus.Ok ? { status: ReadStatus.Ok, value: review } : target
  }

  async findByOperation(operationId: Id, authorization: AuthorizationContext): Promise<Review[]> {
    const ids = [...this.reviews.values()].filter(review => review.operationId === operationId).map(({ id }) => id)
    const outcomes = await Promise.all([...new Set(ids)].map(id => this.get(id, authorization)))
    return outcomes.flatMap(outcome => (outcome.status === ReadStatus.Ok ? [outcome.value] : []))
  }
}

// SIMULATED. The test supplies the drafts that a real Human Provider would extract from the reply.
export class ScriptedIntake implements HumanSignalIntake {
  constructor(
    private readonly core: LifecycleManager,
    private readonly accessLabels: Id[],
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
      access_labels: this.accessLabels,
    }
    const result = await this.core.commit(
      {
        operation_id: context.taskId,
        actor: context.authorization.actor,
        root_id: context.rootId,
        cause_id: context.causeId,
        sources: [{ source, bytes }],
        mutations: drafts.map(draft => ({ type: MutationType.Create, draft })),
      },
      context.authorization,
    )
    return result.status === MutationStatus.Committed
      ? { status: AdmissionStatus.Admitted, commit: result.commit, sources: [sourceRef] }
      : { status: AdmissionStatus.Rejected, rejection: result }
  }
}

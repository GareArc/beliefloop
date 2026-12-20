import {
  AdmissionStatus,
  type AdmissionResult,
  type AuthorizationContext,
  type BeliefDraft,
  type BeliefRef,
  canAccess,
  type CanonicalReader,
  evidenceOf,
  type ExecutionContext,
  HumanSignal,
  type HumanSignalIntake,
  type Id,
  type LifecycleManager,
  MutationStatus,
  MutationType,
  OperationError,
  OperationErrorCode,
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
  private readonly workspaces = new Map<Id, Map<Id, Review>>()

  constructor(private readonly core: CanonicalReader) {}

  async publish(input: ReviewPublication, authorization: AuthorizationContext): Promise<Review[]> {
    const { judgment, record, commit } = ReviewPublication.parse(input)
    const { operationId } = record
    const earlier = await this.findByOperation(operationId, authorization)
    if (earlier.length > 0) return earlier.map(readable)
    const reviews = await Promise.all(
      record.reviews.map(async (intent, reviewIndex): Promise<Review> => {
        const target = "ref" in intent.target ? intent.target.ref : commit!.changes[intent.target.mutationIndex]!.after
        const { question, reason, delivery } = intent
        const { source_refs, premise_refs } = evidenceOf(record, reviewIndex)
        return {
          id: `simulated-review-${operationId}-${reviewIndex}`,
          operationId,
          reviewIndex,
          judgment,
          target,
          accessLabels: await this.labelsOf([target, ...premise_refs], source_refs, authorization),
          question,
          reason,
          delivery,
          state: ReviewState.Open,
          replies: [],
          createdAt: "2026-01-01T00:00:00.000Z",
        }
      }),
    )
    for (const review of reviews) this.stored(authorization).set(review.id, review)
    return reviews
  }

  async get(reviewId: Id, authorization: AuthorizationContext): Promise<ReadOutcome<Review>> {
    const review = this.stored(authorization).get(reviewId)
    if (!review) return { status: ReadStatus.NotFound }
    if (!canAccess(authorization, review.accessLabels)) return { status: ReadStatus.Forbidden }
    return { status: ReadStatus.Ok, value: review }
  }

  async findByOperation(operationId: Id, authorization: AuthorizationContext): Promise<ReadOutcome<Review>[]> {
    const reviews = [...this.stored(authorization).values()].filter(review => review.operationId === operationId)
    return Promise.all(reviews.map(({ id }) => this.get(id, authorization)))
  }

  private stored({ workspaceId }: AuthorizationContext): Map<Id, Review> {
    const reviews = this.workspaces.get(workspaceId) ?? new Map<Id, Review>()
    this.workspaces.set(workspaceId, reviews)
    return reviews
  }

  private async labelsOf(beliefs: BeliefRef[], sources: SourceRef[], authorization: AuthorizationContext) {
    const labels = await Promise.all([
      ...beliefs.map(async ref => readable(await this.core.get(ref, authorization)).access_labels),
      ...sources.map(async ref => readable(await this.core.readSource(ref, authorization)).source.access_labels),
    ])
    return [...new Set(labels.flat())].sort()
  }
}

const restricted = () => new OperationError(OperationErrorCode.Forbidden, "The question rests on restricted evidence")

function readable<T>(outcome: ReadOutcome<T>): T {
  if (outcome.status === ReadStatus.Ok) return outcome.value
  if (outcome.status === ReadStatus.Forbidden) throw restricted()
  throw new OperationError(OperationErrorCode.InvalidInput, `The evidence is ${outcome.status}`)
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
      access_labels: context.authorization.accessLabels,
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

import { z } from "zod"
import { AccessLabels, ActorKind, ActorRef, type AuthorizationContext } from "./authorization"
import { BeliefRef } from "./cognition/belief"
import { SourceRef } from "./cognition/source"
import { JudgmentRecord, ReviewDelivery } from "./judgment"
import { Commit } from "./mutation"
import { Id, Text, Timestamp, TraceRef, type ValueOf } from "./primitives"
import type { ReadOutcome } from "./read"

// An Answer names its Review and that Review's exact target. A Teach has no Review and may name a target.
// Retries reuse `submissionId`. The caller derives the invocation's `taskId` from it.
export const HumanSignal = z
  .strictObject({
    submissionId: Id,
    author: ActorRef.refine(
      author => author.kind === ActorKind.Human || author.kind === ActorKind.Agent,
      "must be a person or an agent",
    ),
    content: Text,
    reviewId: Id.optional(),
    target: BeliefRef.optional(),
  })
  .refine(signal => signal.reviewId === undefined || signal.target !== undefined, {
    path: ["target"],
    error: "an answer must name the exact revision its Review targets",
  })
export type HumanSignal = z.infer<typeof HumanSignal>

export const ReviewState = {
  Open: "open",
  Answered: "answered",
  Resolved: "resolved",
  Dismissed: "dismissed",
} as const
export type ReviewState = ValueOf<typeof ReviewState>

// `admitted` is null for a reply that made no claim. Such a reply leaves the Review open.
export const ReviewReply = z.strictObject({
  submissionId: Id,
  author: ActorRef,
  content: Text,
  admitted: z.strictObject({ sources: z.array(SourceRef).min(1), beliefs: z.array(BeliefRef).min(1) }).nullable(),
})
export type ReviewReply = z.infer<typeof ReviewReply>

// Tracks the question, not the truth of its target. (operationId, reviewIndex) is unique in a workspace.
// `accessLabels` joins the labels of the target and of all evidence behind the question, because the question
// and its replies can reveal either. Reading any part of the Review needs all of them.
export const Review = z
  .strictObject({
    id: Id,
    operationId: Id,
    reviewIndex: z.int().nonnegative(),
    judgment: TraceRef,
    target: BeliefRef,
    accessLabels: AccessLabels,
    question: Text,
    reason: Text,
    delivery: z.enum(ReviewDelivery),
    owner: ActorRef.optional(),
    state: z.enum(ReviewState),
    replies: z.array(ReviewReply),
    createdAt: Timestamp,
  })
  .refine(review => review.state !== ReviewState.Answered || review.replies.some(reply => reply.admitted !== null), {
    path: ["state"],
    error: "an answered Review needs a reply that was admitted",
  })
export type Review = z.infer<typeof Review>

// The recorded decision and the commit it produced. `commit` is null only when there were no mutations.
export const ReviewPublication = z
  .strictObject({ judgment: TraceRef, record: JudgmentRecord, commit: Commit.nullable() })
  .refine(
    ({ record, commit }) =>
      commit === null
        ? record.mutations.length === 0
        : commit.operation_id === record.operationId && commit.changes.length === record.mutations.length,
    { path: ["commit"], error: "must be the commit of this judgment" },
  )
export type ReviewPublication = z.infer<typeof ReviewPublication>

export interface ReviewDesk {
  // Returns one Review per question, in order. Publishing the same operation again returns the same Reviews.
  // Rejects with `forbidden` unless the caller may read the target and evidence of every question.
  publish(publication: ReviewPublication, authorization: AuthorizationContext): Promise<Review[]>
  get(reviewId: Id, authorization: AuthorizationContext): Promise<ReadOutcome<Review>>
  // One outcome per Review, in review index order. A withheld Review shows only that it is `forbidden`.
  findByOperation(operationId: Id, authorization: AuthorizationContext): Promise<ReadOutcome<Review>[]>
}

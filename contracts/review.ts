import { z } from "zod"
import { ActorKind, ActorRef, type AuthorizationContext } from "./authorization"
import { BeliefRef } from "./cognition/belief"
import { SourceRef } from "./cognition/source"
import { ReviewDelivery, ReviewIntent } from "./judgment"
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
export const Review = z
  .strictObject({
    id: Id,
    operationId: Id,
    reviewIndex: z.int().nonnegative(),
    judgment: TraceRef,
    target: BeliefRef,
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

// `commit` is null only when the judgment had no mutations.
export const ReviewPublication = z
  .strictObject({
    operationId: Id,
    judgment: TraceRef,
    reviews: z.array(ReviewIntent).min(1),
    commit: Commit.nullable(),
  })
  .refine(publication => publication.commit === null || publication.commit.operation_id === publication.operationId, {
    path: ["commit"],
    error: "must be the commit of this operation",
  })
  .refine(
    ({ reviews, commit }) =>
      reviews.every(
        ({ target }) => !("mutationIndex" in target) || target.mutationIndex < (commit?.changes.length ?? 0),
      ),
    { path: ["reviews"], error: "must target a committed change" },
  )
export type ReviewPublication = z.infer<typeof ReviewPublication>

export interface ReviewDesk {
  // Returns one Review per intent, in order. Publishing the same operation again returns the same Reviews.
  publish(publication: ReviewPublication, authorization: AuthorizationContext): Promise<Review[]>
  get(reviewId: Id, authorization: AuthorizationContext): Promise<ReadOutcome<Review>>
  // In review index order, without the ones the caller may not read.
  findByOperation(operationId: Id, authorization: AuthorizationContext): Promise<Review[]>
}

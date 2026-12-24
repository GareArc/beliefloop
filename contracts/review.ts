import { z } from "zod"
import { ActorKind, ActorRef } from "./actor"
import { BeliefRef } from "./cognition/belief"
import { SourceRef } from "./cognition/source"
import { createsOf, JudgmentRecord, OutputPosition, ReviewDelivery } from "./judgment"
import { Commit } from "./mutation"
import { Id, Text, Timestamp, TraceRef, type ValueOf } from "./primitives"
import type { ReadOutcome } from "./read"

// One contribution to a conversation, by one speaker. The text is the speaker's words as shown, never parsed.
// `references` are the exact Beliefs that the speaker cited. The captured Source names them beside the turn.
export const Turn = z.strictObject({ speaker: ActorRef, text: Text, references: z.array(BeliefRef).optional() })
export type Turn = z.infer<typeof Turn>

// Every turn supplied with one submission, earliest first. The final turn is the author's own contribution.
export const Turns = z.array(Turn).min(1)

const isFinalTurnOf = (author: ActorRef, turns: Turn[]) => {
  const final = turns.at(-1)?.speaker
  return final !== undefined && final.kind === author.kind && final.id === author.id
}

// One immutable submission to M2. A Teach is one turn, or a conversation, ending with the author's statement. An Answer
// is the Final Resolution of a Review: the Review's question, the Discussion that M6 kept, with each speaker, and the
// author's explicit confirmed answer as the final turn. An Answer names its Review and that Review's exact target; a
// Teach has no Review and may name a target. Retries reuse `submissionId` with identical content, and the caller
// derives the invocation's `taskId` from it.
export const HumanSignal = z
  .strictObject({
    submissionId: Id,
    author: ActorRef.refine(
      author => author.kind === ActorKind.Human || author.kind === ActorKind.Agent,
      "must be a person or an agent",
    ),
    turns: Turns,
    reviewId: Id.optional(),
    target: BeliefRef.optional(),
  })
  .refine(signal => isFinalTurnOf(signal.author, signal.turns), {
    path: ["turns"],
    error: "the final turn must be the author's",
  })
  .refine(signal => signal.reviewId === undefined || signal.target !== undefined, {
    path: ["target"],
    error: "an answer must name the exact revision its Review targets",
  })
  .refine(signal => signal.reviewId === undefined || signal.turns.length >= 2, {
    path: ["turns"],
    error: "an answer must carry the question it answers before the final turn",
  })
export type HumanSignal = z.infer<typeof HumanSignal>

export const ReviewState = {
  Open: "open",
  Answered: "answered",
  Resolved: "resolved",
  Dismissed: "dismissed",
} as const
export type ReviewState = ValueOf<typeof ReviewState>

// A submitted Final Resolution and what it admitted, with the exact turns that were sent, so that a retry can send the
// identical signal. `admitted` is null for a reply that made no claim. Such a reply leaves the Review open.
export const ReviewReply = z.strictObject({
  submissionId: Id,
  author: ActorRef,
  turns: Turns,
  admitted: z.strictObject({ sources: z.array(SourceRef).min(1), beliefs: z.array(BeliefRef).min(1) }).nullable(),
})
export type ReviewReply = z.infer<typeof ReviewReply>

// Tracks the question, not the truth of its target. (operationId, output) is unique, so a retry finds the same Review.
// The evidence stays in the recorded judgment: `evidenceOf(record, output)` returns it.
export const Review = z
  .strictObject({
    id: Id,
    operationId: Id,
    output: OutputPosition,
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
  .refine(
    ({ state, replies }) =>
      (state !== ReviewState.Answered && state !== ReviewState.Resolved) || replies.some(reply => reply.admitted !== null),
    { path: ["state"], error: "an answered or resolved Review needs a reply that was admitted" },
  )
export type Review = z.infer<typeof Review>

// The recorded decision and the commit it produced. `commit` is null only when nothing was created.
export const ReviewPublication = z
  .strictObject({ judgment: TraceRef, record: JudgmentRecord, commit: Commit.nullable() })
  .refine(
    ({ record, commit }) => {
      const creates = createsOf(record).length
      return commit === null
        ? creates === 0
        : commit.operation_id === record.operationId && commit.changes.length === creates
    },
    { path: ["commit"], error: "must be the commit of this judgment" },
  )
export type ReviewPublication = z.infer<typeof ReviewPublication>

export interface ReviewDesk {
  // Returns one Review per question, in output order. Publishing the same operation again returns the same Reviews.
  // Separate investigations may ask the same question. Nothing here compares their meaning.
  publish(publication: ReviewPublication): Promise<Review[]>
  get(reviewId: Id): Promise<ReadOutcome<Review>>
  findByOperation(operationId: Id): Promise<ReadOutcome<Review[]>>
}

import { z } from "zod"
import { ActorKind, ActorRef } from "./actor"
import { BeliefRef } from "./cognition/belief"
import { Id, Text } from "./primitives"

// One contribution to a conversation, by one speaker. The text is the speaker's words as shown, never parsed.
// `references` are the Beliefs that the speaker cited. The captured Source names them beside the turn.
export const Turn = z.strictObject({ speaker: ActorRef, text: Text, references: z.array(BeliefRef).optional() })
export type Turn = z.infer<typeof Turn>

// Every turn supplied with one submission, earliest first. The final turn is the author's own contribution.
export const Turns = z.array(Turn).min(1)

const isFinalTurnOf = (author: ActorRef, turns: Turn[]) => {
  const final = turns.at(-1)?.speaker
  return final !== undefined && final.kind === author.kind && final.id === author.id
}

// One immutable submission to M2. A Teach is one turn, or a conversation, ending with the author's statement. The
// resolution of a Ticket is the question, the discussion that M6 kept, with each speaker, and the author's explicit
// conclusion as the final turn. It names the Ticket and what that is about. A Teach has no Ticket and may name a target.
// Retries reuse `submissionId` with identical content, and the caller derives the invocation's `taskId` from it.
export const HumanSignal = z
  .strictObject({
    submissionId: Id,
    author: ActorRef.refine(
      author => author.kind === ActorKind.Human || author.kind === ActorKind.Agent,
      "must be a person or an agent",
    ),
    turns: Turns,
    ticketId: Id.optional(),
    target: BeliefRef.optional(),
  })
  .refine(signal => isFinalTurnOf(signal.author, signal.turns), {
    path: ["turns"],
    error: "the final turn must be the author's",
  })
  .refine(signal => signal.ticketId === undefined || signal.target !== undefined, {
    path: ["target"],
    error: "a resolution must name the Belief that its Ticket is about",
  })
  .refine(signal => signal.ticketId === undefined || signal.turns.length >= 2, {
    path: ["turns"],
    error: "a resolution must carry the question before the conclusion",
  })
export type HumanSignal = z.infer<typeof HumanSignal>

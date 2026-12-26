import { z } from "zod"
import { Id, type ValueOf } from "./primitives"

export const ActorKind = {
  Provider: "provider",
  Investigator: "investigator",
  Skeptic: "skeptic",
  Dream: "dream",
  Distiller: "distiller",
  Human: "human",
  Agent: "agent",
  // Answers questions of members from what is recorded. It writes no Belief and no Ticket.
  Assistant: "assistant",
} as const
export type ActorKind = ValueOf<typeof ActorKind>

export const ActorRef = z.strictObject({ kind: z.enum(ActorKind), id: Id })
export type ActorRef = z.infer<typeof ActorRef>

// Says who acts, so that Lifecycle can apply the role's write rules. Trusted wiring sets it. Never take it from a
// request or a model.
export type ActorContext = { actor: ActorRef }

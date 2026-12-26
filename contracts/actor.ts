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
} as const
export type ActorKind = ValueOf<typeof ActorKind>

// Who can run. The assistant only answers questions of members, so nothing that is recorded for others is ever its work.
export const RunKind = { ...ActorKind, Assistant: "assistant" } as const
export type RunKind = ValueOf<typeof RunKind>
export const RunActor = z.strictObject({ kind: z.enum(RunKind), id: Id })
export type RunActor = z.infer<typeof RunActor>
export const isRecording = (actor: RunActor): actor is ActorRef => actor.kind !== RunKind.Assistant

export const ActorRef = z.strictObject({ kind: z.enum(ActorKind), id: Id })
export type ActorRef = z.infer<typeof ActorRef>

// Says who acts, so that Lifecycle can apply the role's write rules. Trusted wiring sets it. Never take it from a
// request or a model.
export type ActorContext = { actor: ActorRef }

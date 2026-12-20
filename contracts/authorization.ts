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

export const ActorRef = z.strictObject({ kind: z.enum(ActorKind), id: Id })
export type ActorRef = z.infer<typeof ActorRef>

// Names one audience. A reader needs every label that a Source, Belief, Review or run carries.
export const AccessLabel = Id
export type AccessLabel = z.infer<typeof AccessLabel>

// Never empty: unlabelled material would be readable by everyone.
export const AccessLabels = z.array(AccessLabel).min(1, "must name an audience")

// Built only by trusted server wiring from a configured identity. Never accept one from a request or a model.
export const AuthorizationContext = z.strictObject({
  workspaceId: Id,
  actor: ActorRef,
  accessLabels: z.array(AccessLabel),
})
export type AuthorizationContext = z.infer<typeof AuthorizationContext>

// A Belief needs the labels of every Source it rests on, directly or through premises. A later revision keeps the
// labels of the one it replaces, so that swapping the evidence cannot open a restricted claim to more readers.
export function canAccess(authorization: AuthorizationContext, required: readonly AccessLabel[]): boolean {
  return required.every(label => authorization.accessLabels.includes(label))
}

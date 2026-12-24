import { z } from "zod"
import { Id, Text, Timestamp, type ValueOf } from "../primitives"
import { SourceRef } from "./source"

export const BeliefKind = { Observed: "observed", Asserted: "asserted", Inferred: "inferred" } as const
export type BeliefKind = ValueOf<typeof BeliefKind>

// Active until it is retired, once and for good. How sure a Belief is stands in its confidence, scope and Basis.
export const BeliefState = { Active: "active", Retired: "retired" } as const
export type BeliefState = ValueOf<typeof BeliefState>

export const Confidence = { Low: "low", Medium: "medium", High: "high" } as const
export type Confidence = ValueOf<typeof Confidence>

// One exact revision, written B-014@2 for display. Never resolve it to the current head. The ID is the identity of a
// Belief. The revision only counts its lifecycle: 1 as created, 2 once retired. In a Belief from before version 0.6 it
// can also name an earlier wording.
export const BeliefRef = z.strictObject({ belief_id: Id, revision: z.int().positive() })
export type BeliefRef = z.infer<typeof BeliefRef>

export function beliefKey(ref: BeliefRef): string {
  return `${ref.belief_id}@${ref.revision}`
}

// The exact references that were adopted, as opposed to candidates that were only retrieved.
export const Basis = z
  .strictObject({ source_refs: z.array(SourceRef), premise_refs: z.array(BeliefRef), reason: Text })
  .refine(basis => basis.source_refs.length + basis.premise_refs.length > 0, "must cite a source or a premise")
export type Basis = z.infer<typeof Basis>

const BeliefRecord = z.strictObject({
  id: Id,
  revision: z.int().positive(),
  subject: Text,
  aspect: Text,
  claim: Text,
  scope: Text,
  kind: z.enum(BeliefKind),
  state: z.enum(BeliefState),
  confidence: z.enum(Confidence),
  basis: Basis,
  retirement_reason: Text.optional(),
  replaced_by: BeliefRef.optional(),
  recorded_at: Timestamp,
})

const directEvidence = {
  check: (belief: { kind: BeliefKind; basis: Basis }) =>
    belief.kind === BeliefKind.Inferred || belief.basis.source_refs.length > 0,
  params: { path: ["basis", "source_refs"], error: "observed and asserted Beliefs must cite a source directly" },
}

export const Belief = BeliefRecord.refine(directEvidence.check, directEvidence.params)
  .refine(
    belief => belief.basis.premise_refs.every(ref => ref.belief_id !== belief.id || ref.revision < belief.revision),
    { path: ["basis", "premise_refs"], error: "must not rest on itself or a later revision of itself" },
  )
  .refine(belief => (belief.state === BeliefState.Retired) === (belief.retirement_reason !== undefined), {
    path: ["retirement_reason"],
    error: "must be present exactly when the Belief is retired",
  })
  .refine(
    ({ id, state, replaced_by }) =>
      replaced_by === undefined || (state === BeliefState.Retired && replaced_by.belief_id !== id),
    { path: ["replaced_by"], error: "only a retired Belief can be replaced, and only by another one" },
  )
export type Belief = z.infer<typeof Belief>

// A draft cannot be retired. Only a retire mutation, which must give a reason, can do that.
export const BeliefDraft = BeliefRecord.omit({
  id: true,
  revision: true,
  retirement_reason: true,
  replaced_by: true,
  recorded_at: true,
})
  .extend({ state: z.literal(BeliefState.Active) })
  .refine(directEvidence.check, directEvidence.params)
export type BeliefDraft = z.infer<typeof BeliefDraft>

import { z } from "zod"
import { Id, Text, Timestamp, type ValueOf } from "../primitives"
import { SourceRef } from "./source"

export const BeliefKind = { Observed: "observed", Asserted: "asserted", Inferred: "inferred" } as const
export type BeliefKind = ValueOf<typeof BeliefKind>

export const BeliefState = { Open: "open", Held: "held", Retired: "retired" } as const
export type BeliefState = ValueOf<typeof BeliefState>

export const Confidence = { Low: "low", Medium: "medium", High: "high" } as const
export type Confidence = ValueOf<typeof Confidence>

// One exact revision, written B-014@2 for display. Never resolve it to the current head.
export const BeliefRef = z.strictObject({ belief_id: Id, revision: z.int().positive() })
export type BeliefRef = z.infer<typeof BeliefRef>

export function beliefKey(ref: BeliefRef): string {
  return `${ref.belief_id}@${ref.revision}`
}

const evidence = { source_refs: z.array(SourceRef), premise_refs: z.array(BeliefRef) }
const citesSomething = {
  check: (cited: { source_refs: SourceRef[]; premise_refs: BeliefRef[] }) =>
    cited.source_refs.length + cited.premise_refs.length > 0,
  error: "must cite a source or a premise",
}

// The exact references that were adopted, as opposed to candidates that were only retrieved.
export const Evidence = z.strictObject(evidence).refine(citesSomething.check, citesSomething.error)
export type Evidence = z.infer<typeof Evidence>

export const Basis = z
  .strictObject({ ...evidence, reason: Text })
  .refine(citesSomething.check, citesSomething.error)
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
export type Belief = z.infer<typeof Belief>

// A draft cannot be retired. Only a retire mutation, which must give a reason, can do that.
export const BeliefDraft = BeliefRecord.omit({ id: true, revision: true, retirement_reason: true, recorded_at: true })
  .extend({ state: z.enum([BeliefState.Open, BeliefState.Held]) })
  .refine(directEvidence.check, directEvidence.params)
export type BeliefDraft = z.infer<typeof BeliefDraft>

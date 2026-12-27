import { z } from "zod"
import { Id, Text, Timestamp, type ValueOf, Watermark } from "../primitives"
import { SourceRef } from "./source"

export const BeliefKind = { Observed: "observed", Asserted: "asserted", Inferred: "inferred" } as const
export type BeliefKind = ValueOf<typeof BeliefKind>

// Active until it is retired, once and for good. How sure a Belief is stands in its confidence, scope and Basis.
export const BeliefState = { Active: "active", Retired: "retired" } as const
export type BeliefState = ValueOf<typeof BeliefState>

export const Confidence = { Low: "low", Medium: "medium", High: "high" } as const
export type Confidence = ValueOf<typeof Confidence>

// The ID is the whole identity, for good: what a Belief says never changes, and its retirement makes no other Belief.
export const BeliefRef = z.strictObject({ belief_id: Id })
export type BeliefRef = z.infer<typeof BeliefRef>

// The reference as text, for a path, a message or the key of a map.
export const beliefKey = ({ belief_id }: BeliefRef): Id => belief_id

// The exact references that were adopted, as opposed to candidates that were only retrieved.
export const Basis = z
  .strictObject({ source_refs: z.array(SourceRef), premise_refs: z.array(BeliefRef), reason: Text })
  .refine(basis => basis.source_refs.length + basis.premise_refs.length > 0, "must cite a source or a premise")
export type Basis = z.infer<typeof Basis>

const CONTENT = {
  subject: Text,
  aspect: Text,
  claim: Text,
  scope: Text,
  kind: z.enum(BeliefKind),
  confidence: z.enum(Confidence),
  basis: Basis,
}

const directEvidence = {
  check: (belief: { kind: BeliefKind; basis: Basis }) =>
    belief.kind === BeliefKind.Inferred || belief.basis.source_refs.length > 0,
  params: { path: ["basis", "source_refs"], error: "observed and asserted Beliefs must cite a source directly" },
}

// What a producer proposes: the content alone. Lifecycle adds the identity and everything about the lifecycle.
export const BeliefDraft = z.strictObject(CONTENT).refine(directEvidence.check, directEvidence.params)
export type BeliefDraft = z.infer<typeof BeliefDraft>

// Written once. `watermark` is the commit that retired it, and `replaced_by` the Belief that stands in for it, if any.
export const Retirement = z.strictObject({
  at: Timestamp,
  watermark: Watermark,
  reason: Text,
  replaced_by: BeliefRef.optional(),
})
export type Retirement = z.infer<typeof Retirement>

// Everything but `state` and `retirement` is fixed at the creation. So `created_at` and `created_watermark` never tell
// about the retirement, and what a run read before it differs from the present record in these two fields alone.
export const Belief = z
  .strictObject({
    id: Id,
    ...CONTENT,
    state: z.enum(BeliefState),
    created_at: Timestamp,
    created_watermark: Watermark,
    retirement: Retirement.optional(),
  })
  .refine(directEvidence.check, directEvidence.params)
  .refine(({ id, basis }) => basis.premise_refs.every(ref => ref.belief_id !== id), {
    path: ["basis", "premise_refs"],
    error: "must not rest on itself",
  })
  .refine(({ state, retirement }) => (state === BeliefState.Retired) === (retirement !== undefined), {
    path: ["retirement"],
    error: "must be present exactly when the Belief is retired",
  })
  .refine(({ id, retirement }) => retirement?.replaced_by?.belief_id !== id, {
    path: ["retirement", "replaced_by"],
    error: "must be another Belief",
  })
  .refine(({ created_watermark, retirement }) => !retirement || retirement.watermark > created_watermark, {
    path: ["retirement", "watermark"],
    error: "must be later than the creation",
  })
export type Belief = z.infer<typeof Belief>

export const refOf = ({ id }: Pick<Belief, "id">): BeliefRef => ({ belief_id: id })

// The Belief as this watermark left it: a later retirement was not known then. Null if it did not exist yet.
export function beliefAsOf(belief: Belief, watermark: Watermark): Belief | null {
  if (belief.created_watermark > watermark) return null
  const { retirement, ...rest } = belief
  return retirement && retirement.watermark > watermark ? { ...rest, state: BeliefState.Active } : belief
}

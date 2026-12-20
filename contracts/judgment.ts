import { z } from "zod"
import { beliefKey, BeliefKind, BeliefRef, BeliefState, Evidence } from "./cognition/belief"
import type { ExecutionContext } from "./execution"
import { Mutations, MutationType } from "./mutation"
import { hasDuplicates, Id, Text, TraceRef, type ValueOf, Watermark } from "./primitives"

export const CognitiveWorkUnit = z.strictObject({
  seeds: z
    .array(BeliefRef)
    .min(1, "must contain a seed")
    .refine(seeds => !hasDuplicates(seeds, beliefKey), "must not repeat a seed"),
  minWatermark: Watermark,
})
export type CognitiveWorkUnit = z.infer<typeof CognitiveWorkUnit>

export const ReviewDelivery = { Board: "board", Notify: "notify" } as const
export type ReviewDelivery = ValueOf<typeof ReviewDelivery>

const ItemIndex = z.int().nonnegative()

export const ReviewIntent = z.strictObject({
  target: z.union([z.strictObject({ mutationIndex: ItemIndex }), z.strictObject({ ref: BeliefRef })]),
  question: Text,
  reason: Text,
  delivery: z.enum(ReviewDelivery),
})
export type ReviewIntent = z.infer<typeof ReviewIntent>

const decision = { mutations: Mutations, reviews: z.array(ReviewIntent) }

const targetsExist = {
  check: ({ mutations, reviews }: { mutations: unknown[]; reviews: ReviewIntent[] }) =>
    reviews.every(({ target }) => !("mutationIndex" in target) || target.mutationIndex < mutations.length),
  params: { path: ["reviews"], error: "must target a mutation of this judgment" },
}

// Both lists may be empty: a bounded run can conclude that there is nothing to change or ask.
export const Judgment = z.strictObject(decision).refine(targetsExist.check, targetsExist.params)
export type Judgment = z.infer<typeof Judgment>

const binding = { reads: z.array(TraceRef), reason: Text }

// Ties evidence to the one output it supports. `reads` are the calls that returned it, possibly among other
// hits. A create or revise keeps the adopted references in its Basis, so only the other outputs list them here.
// A retirement may rest on its reason alone, unless a question asks about it.
export const OutputBinding = z.union([
  z.strictObject({ mutationIndex: ItemIndex, ...binding, adopted: Evidence.optional() }),
  z.strictObject({ reviewIndex: ItemIndex, ...binding, adopted: Evidence }),
])
export type OutputBinding = z.infer<typeof OutputBinding>

const outputKey = (output: { mutationIndex: number } | { reviewIndex: number }) =>
  "mutationIndex" in output ? `mutation ${output.mutationIndex}` : `review ${output.reviewIndex}`

// The Judgment as recorded before its first write. It keeps the mutations, so a restart can finish
// the same decision instead of inferring a new one. A review's position is its stable index.
// A question about one of its own mutations reuses that mutation's binding and gets none of its own.
export const JudgmentRecord = z
  .strictObject({ operationId: Id, ...decision, outputs: z.array(OutputBinding) })
  .refine(targetsExist.check, targetsExist.params)
  .refine(
    ({ mutations, reviews, outputs }) => {
      const expected = [
        ...mutations.map((_, mutationIndex) => outputKey({ mutationIndex })),
        ...reviews.flatMap(({ target }, reviewIndex) => ("ref" in target ? [outputKey({ reviewIndex })] : [])),
      ]
      const bound = new Set(outputs.map(outputKey))
      return outputs.length === expected.length && expected.every(key => bound.has(key))
    },
    { path: ["outputs"], error: "must bind each mutation and each question about an existing Belief exactly once" },
  )
  .refine(
    ({ mutations, outputs }) =>
      outputs.every(
        output =>
          !("mutationIndex" in output) ||
          output.adopted === undefined ||
          mutations[output.mutationIndex]?.type === MutationType.Retire,
      ),
    { path: ["outputs"], error: "must leave the evidence of a draft in its basis" },
  )
  .refine(
    ({ mutations, reviews, outputs }) =>
      reviews.every(({ target }) => {
        if (!("mutationIndex" in target) || mutations[target.mutationIndex]?.type !== MutationType.Retire) return true
        return outputs.find(output => outputKey(output) === outputKey(target))?.adopted !== undefined
      }),
    { path: ["outputs"], error: "must list the evidence of a retirement that a question is about" },
  )
export type JudgmentRecord = z.infer<typeof JudgmentRecord>

// The evidence behind one recorded question, without another model call or search.
export function evidenceOf(record: JudgmentRecord, reviewIndex: number): Evidence & { reads: TraceRef[]; reason: string } {
  const review = record.reviews[reviewIndex]
  if (!review) throw new RangeError(`The judgment has no review ${reviewIndex}`)
  const { target } = review
  const key = outputKey("mutationIndex" in target ? target : { reviewIndex })
  const output = record.outputs.find(candidate => outputKey(candidate) === key)
  const mutation = "mutationIndex" in target ? record.mutations[target.mutationIndex] : undefined
  const adopted = mutation && "draft" in mutation ? mutation.draft.basis : output?.adopted
  if (!output || !adopted) throw new RangeError(`The judgment binds no evidence to review ${reviewIndex}`)
  const { source_refs, premise_refs } = adopted
  return { source_refs, premise_refs, reads: output.reads, reason: output.reason }
}

const SKEPTIC_PREMISES = 2

// Says why a Skeptic's judgment must be rejected. M4 calls it before recording. `read` holds the kind of every
// revision that the run really read, taken from its calls and never from the model.
export function findSkepticProblem(record: JudgmentRecord, read: ReadonlyMap<string, BeliefKind>): string | null {
  const asked = new Set(record.reviews.map(({ target }) => ("mutationIndex" in target ? target.mutationIndex : null)))
  for (const [index, mutation] of record.mutations.entries()) {
    if (mutation.type !== MutationType.Create) return `cannot ${mutation.type} Beliefs`
    if (mutation.draft.kind !== BeliefKind.Inferred || mutation.draft.state !== BeliefState.Open) {
      return "can create only open Inferred Beliefs"
    }
    if (!asked.has(index)) return "must ask a question about every Belief it creates"
  }
  for (const [index, { delivery }] of record.reviews.entries()) {
    if (delivery !== ReviewDelivery.Board) return "can ask only on the board"
    const factual = evidenceOf(record, index).premise_refs.filter(ref => {
      const kind = read.get(beliefKey(ref))
      return kind === BeliefKind.Observed || kind === BeliefKind.Asserted
    })
    if (new Set(factual.map(ref => ref.belief_id)).size < SKEPTIC_PREMISES) {
      return "must rest each question on two distinct Observed or Asserted Beliefs that it read"
    }
  }
  return null
}

export const SeedStatus = { Covered: "covered", Unresolved: "unresolved" } as const
export type SeedStatus = ValueOf<typeof SeedStatus>

// Covered with no outputs is a reasoned "no finding". Unresolved means the run never reached an answer.
export const SeedOutcome = z
  .strictObject({
    seed: BeliefRef,
    status: z.enum(SeedStatus),
    mutationIndexes: z.array(ItemIndex),
    reviewIndexes: z.array(ItemIndex),
    reason: Text,
  })
  .refine(
    outcome =>
      outcome.status === SeedStatus.Covered || outcome.mutationIndexes.length + outcome.reviewIndexes.length === 0,
    { path: ["status"], error: "an unresolved seed cannot have outputs" },
  )
export type SeedOutcome = z.infer<typeof SeedOutcome>

// Compares a model's answers with the request, so that a role can repair or account for the difference.
export function findSeedGaps(requested: BeliefRef[], answered: BeliefRef[]) {
  const wanted = new Set(requested.map(beliefKey))
  const seen = answered.map(beliefKey)
  return {
    missing: requested.filter(seed => !seen.includes(beliefKey(seed))),
    unexpected: answered.filter(seed => !wanted.has(beliefKey(seed))),
    repeated: answered.filter((seed, index) => seen.indexOf(beliefKey(seed)) !== index),
  }
}

// Both roles reject with OperationError when they cannot finish, including `conflict` and `behind`.
export interface Investigator {
  investigate(unit: CognitiveWorkUnit, context: ExecutionContext): Promise<SeedOutcome[]>
}

// One Dream strategy: Deduplicator, Curator or Synthesizer.
export interface MaintenanceStrategy {
  maintain(unit: CognitiveWorkUnit, context: ExecutionContext): Promise<SeedOutcome[]>
}

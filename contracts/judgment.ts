import { z } from "zod"
import { beliefKey, BeliefRef } from "./cognition/belief"
import type { ExecutionContext } from "./execution"
import { Mutations } from "./mutation"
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

// The Judgment as recorded before its first write. It keeps the mutations, so a restart can finish
// the same decision instead of inferring a new one. A review's position is its stable index.
export const JudgmentRecord = z
  .strictObject({
    operationId: Id,
    ...decision,
    outputs: z.array(z.strictObject({ mutationIndex: ItemIndex, reads: z.array(TraceRef), reason: Text })),
  })
  .refine(targetsExist.check, targetsExist.params)
  .refine(
    ({ mutations, outputs }) =>
      outputs.length === mutations.length &&
      mutations.every((_, index) => outputs.some(output => output.mutationIndex === index)),
    { path: ["outputs"], error: "must bind every mutation exactly once" },
  )
export type JudgmentRecord = z.infer<typeof JudgmentRecord>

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

// Both roles reject with OperationError when they cannot finish, including `conflict` and `behind`.
export interface Investigator {
  investigate(unit: CognitiveWorkUnit, context: ExecutionContext): Promise<SeedOutcome[]>
}

// One Dream strategy: Deduplicator, Curator or Synthesizer.
export interface MaintenanceStrategy {
  maintain(unit: CognitiveWorkUnit, context: ExecutionContext): Promise<SeedOutcome[]>
}

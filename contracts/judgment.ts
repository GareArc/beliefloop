import { z } from "zod"
import { ActorKind } from "./actor"
import { Basis, BeliefDraft, beliefKey, BeliefKind, BeliefRef, BeliefState } from "./cognition/belief"
import type { ExecutionContext } from "./execution"
import { type Commit, type Mutation, MutationType } from "./mutation"
import { hasDuplicates, Id, Text, TraceRef, type ValueOf, Watermark } from "./primitives"

// The input of one cognitive call. Seeds share a unit only to save work; each is its own investigation.
// A unit is never stored as a record of its own, and `minWatermark` is only what Runtime waits for before the run.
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

const Position = z.int().nonnegative()

// `outputIndex` points at an inference of the same seed.
export const ReviewIntent = z.strictObject({
  target: z.union([z.strictObject({ outputIndex: Position }), z.strictObject({ ref: BeliefRef })]),
  question: Text,
  reason: Text,
  delivery: z.enum(ReviewDelivery),
})
export type ReviewIntent = z.infer<typeof ReviewIntent>

export const OutputType = { Inferred: "inferred", Review: "review" } as const
export type OutputType = ValueOf<typeof OutputType>

// Each output binds its own evidence: the Basis it adopted, and the recorded reads that returned that Basis.
// A question about an inference of the same seed may leave its Basis out and then shares that of the inference.
export const JudgmentOutput = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal(OutputType.Inferred),
    draft: BeliefDraft.refine(draft => draft.kind === BeliefKind.Inferred, {
      path: ["kind"],
      error: "must be an inferred Belief",
    }),
    reads: z.array(TraceRef),
  }),
  z.strictObject({
    type: z.literal(OutputType.Review),
    intent: ReviewIntent,
    basis: Basis.optional(),
    reads: z.array(TraceRef),
  }),
])
export type JudgmentOutput = z.infer<typeof JudgmentOutput>

export const SeedStatus = { Covered: "covered", Unresolved: "unresolved" } as const
export type SeedStatus = ValueOf<typeof SeedStatus>

// Covered without outputs means "no finding". Unresolved means the run never reached an answer.
export const SeedResult = z.discriminatedUnion("status", [
  z
    .strictObject({ seed: BeliefRef, status: z.literal(SeedStatus.Covered), outputs: z.array(JudgmentOutput) })
    .refine(
      ({ outputs }) =>
        outputs.every(output => {
          if (output.type !== OutputType.Review) return true
          const { target } = output.intent
          return "ref" in target
            ? output.basis !== undefined
            : outputs[target.outputIndex]?.type === OutputType.Inferred
        }),
      { path: ["outputs"], error: "a question must cite its own basis or target an inference of the same seed" },
    ),
  z.strictObject({
    seed: BeliefRef,
    status: z.literal(SeedStatus.Unresolved),
    reason: Text,
    outputs: z.array(JudgmentOutput).max(0, "an unresolved seed cannot have outputs"),
  }),
])
export type SeedResult = z.infer<typeof SeedResult>

const results = z
  .array(SeedResult)
  .min(1, "must answer a seed")
  .refine(results => !hasDuplicates(results, ({ seed }) => beliefKey(seed)), "must not answer a seed twice")

// The results are the whole decision. The seeds are the `seed` of each result, so no other list of them is kept.
export const Judgment = z.strictObject({ results })
export type Judgment = z.infer<typeof Judgment>

// The Judgment as recorded before its first write. A restart finishes this decision instead of inferring a new one.
export const JudgmentRecord = z.strictObject({ operationId: Id, results })
export type JudgmentRecord = z.infer<typeof JudgmentRecord>

// Recorded results never move, so a position identifies one output for good.
export const OutputPosition = z.strictObject({ resultIndex: Position, outputIndex: Position })
export type OutputPosition = z.infer<typeof OutputPosition>

type OutputOf<T extends OutputType> = Extract<JudgmentOutput, { type: T }>
type Located<T extends OutputType> = { position: OutputPosition; output: OutputOf<T> }

// Outputs of one type, in result order and then output order.
export function outputsOf<T extends OutputType>({ results }: Judgment, type: T): Located<T>[] {
  const matches = (output: JudgmentOutput): output is OutputOf<T> => output.type === type
  return results.flatMap(({ outputs }, resultIndex) =>
    outputs.flatMap((output, outputIndex) => (matches(output) ? [{ position: { resultIndex, outputIndex }, output }] : [])),
  )
}

// `creates[i]` comes from `outputsOf(judgment, "inferred")[i]`, and so does `commit.changes[i]`.
export function createsOf(judgment: Judgment): Mutation[] {
  return outputsOf(judgment, OutputType.Inferred).map(({ output }) => ({ type: MutationType.Create, draft: output.draft }))
}

function outputAt({ results }: Judgment, { resultIndex, outputIndex }: OutputPosition): JudgmentOutput {
  const output = results[resultIndex]?.outputs[outputIndex]
  if (!output) throw new RangeError(`The judgment has no output ${resultIndex}.${outputIndex}`)
  return output
}

// The evidence behind one output, without another model call or search.
export function evidenceOf(judgment: Judgment, position: OutputPosition): { basis: Basis; reads: TraceRef[] } {
  const output = outputAt(judgment, position)
  if (output.type === OutputType.Inferred) return { basis: output.draft.basis, reads: output.reads }
  if (output.basis) return { basis: output.basis, reads: output.reads }
  const { target } = output.intent
  if ("ref" in target) throw new RangeError("The question cites no basis")
  const inference = evidenceOf(judgment, { ...position, outputIndex: target.outputIndex })
  return { basis: inference.basis, reads: [...inference.reads, ...output.reads] }
}

// The exact revision that a question is about. `commit` is null only for a judgment that created nothing.
export function reviewTarget(judgment: Judgment, position: OutputPosition, commit: Commit | null): BeliefRef {
  const output = outputAt(judgment, position)
  if (output.type !== OutputType.Review) throw new RangeError("The output is not a question")
  const { target } = output.intent
  if ("ref" in target) return target.ref
  const index = outputsOf(judgment, OutputType.Inferred).findIndex(
    ({ position: { resultIndex, outputIndex } }) =>
      resultIndex === position.resultIndex && outputIndex === target.outputIndex,
  )
  const change = commit?.changes[index]
  if (!change) throw new RangeError("The question is about an inference that was not committed")
  return change.after
}

// Compares the answers with the request, so that a role can repair or account for the difference.
export function findSeedGaps(requested: BeliefRef[], answered: BeliefRef[]) {
  const wanted = new Set(requested.map(beliefKey))
  const seen = new Set(answered.map(beliefKey))
  return {
    missing: requested.filter(seed => !seen.has(beliefKey(seed))),
    unexpected: answered.filter(seed => !wanted.has(beliefKey(seed))),
  }
}

// Only M4 judges. A Judgment opens Reviews, which no other role may do.
export const JUDGING_ROLES: ReadonlySet<ActorKind> = new Set([ActorKind.Investigator, ActorKind.Skeptic])

// What one recorded read returned. `candidates` came from a search, which gives references without their content.
// `beliefs` and `sourceIds` were opened.
export type ReturnedReferences = { candidates: BeliefRef[]; beliefs: BeliefRef[]; sourceIds: Id[] }

// Says why a judgment may not be recorded for this unit. It checks what the judgment alone cannot show: that it
// answers exactly the seeds of the unit, and that the reads of each output opened everything the output names. A
// search hit alone is not evidence. `returned` looks a read up in this run and gives null if the run has none there.
// Reads carry no seed. An output that uses what was read for another seed has to list that read as its own.
export function findJudgmentProblem(
  unit: CognitiveWorkUnit,
  judgment: Judgment,
  returned: (read: TraceRef) => ReturnedReferences | null,
): string | null {
  const gaps = findSeedGaps(unit.seeds, judgment.results.map(({ seed }) => seed))
  for (const [gap, seeds] of Object.entries(gaps)) {
    if (seeds.length > 0) return `${gap} seeds: ${seeds.map(beliefKey).join(", ")}`
  }
  for (const output of judgment.results.flatMap(({ outputs }) => outputs)) {
    const found = output.reads.map(returned)
    if (found.includes(null)) return "an output names a read that this run did not make"
    const beliefs = new Set(found.flatMap(read => read?.beliefs.map(beliefKey) ?? []))
    const sourceIds = new Set(found.flatMap(read => read?.sourceIds ?? []))
    const basis = output.type === OutputType.Inferred ? output.draft.basis : output.basis
    const target = output.type === OutputType.Review && "ref" in output.intent.target ? [output.intent.target.ref] : []
    const unread = [...(basis?.premise_refs ?? []), ...target].find(ref => !beliefs.has(beliefKey(ref)))
    if (unread) return `an output names ${beliefKey(unread)}, which none of its reads opened`
    const unseen = basis?.source_refs.find(ref => !sourceIds.has(ref.source_id))
    if (unseen) return `an output cites ${unseen.source_id}, which none of its reads opened`
  }
  return null
}

const SKEPTIC_PREMISES = 2

// Says why a Skeptic's judgment must be rejected. M4 calls it before recording. `read` holds the kind of every
// revision that the run really read, taken from its calls and never from the model.
export function findSkepticProblem(judgment: Judgment, read: ReadonlyMap<string, BeliefKind>): string | null {
  for (const { outputs } of judgment.results) {
    const targets = outputs.map(output => (output.type === OutputType.Review ? output.intent.target : null))
    for (const [index, output] of outputs.entries()) {
      if (output.type !== OutputType.Inferred) continue
      if (output.draft.state !== BeliefState.Open) return "can create only open Beliefs"
      const asked = targets.some(target => target && "outputIndex" in target && target.outputIndex === index)
      if (!asked) return "must ask a question about every Belief it creates"
    }
  }
  for (const { position, output } of outputsOf(judgment, OutputType.Review)) {
    if (output.intent.delivery !== ReviewDelivery.Board) return "can ask only on the board"
    const factual = evidenceOf(judgment, position).basis.premise_refs.filter(ref => {
      const kind = read.get(beliefKey(ref))
      return kind === BeliefKind.Observed || kind === BeliefKind.Asserted
    })
    if (new Set(factual.map(ref => ref.belief_id)).size < SKEPTIC_PREMISES) {
      return "must rest each question on two distinct Observed or Asserted Beliefs that it read"
    }
  }
  return null
}

// Rejects with OperationError if it cannot finish. A seed it could not settle is a result, not an error.
export interface Investigator {
  investigate(unit: CognitiveWorkUnit, context: ExecutionContext): Promise<JudgmentRecord>
}

// One Dream strategy: Deduplicator, Curator or Synthesizer. Null means that it changed nothing. A target that moved is
// skipped until later maintenance, and is neither retried nor rebased.
export interface MaintenanceStrategy {
  maintain(unit: CognitiveWorkUnit, context: ExecutionContext): Promise<Commit | null>
}

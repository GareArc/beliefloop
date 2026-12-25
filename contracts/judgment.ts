import { z } from "zod"
import { ActorKind } from "./actor"
import { Basis, BeliefDraft, beliefKey, BeliefKind, BeliefRef } from "./cognition/belief"
import { covers } from "./cognition/source"
import type { ExecutionContext } from "./execution"
import { withCurrentResults } from "./legacy"
import { type Commit, type Mutation, MutationType } from "./mutation"
import { hasDuplicates, Id, Text, TraceRef, type ValueOf, Watermark } from "./primitives"
import type { SourceRead } from "./read"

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

// What a question is about, for a reader of the Ticket. It is one of these per output, never one for a whole Seed.
// - difference: the cited records themselves show two sides that differ. What explains it may be unknown.
// - open_question: everything else, such as a conclusion that nobody has confirmed.
export const Classification = { Difference: "difference", OpenQuestion: "open_question" } as const
export type Classification = ValueOf<typeof Classification>

export const TOPIC_LIMITS = { perQuestion: 3, nameChars: 60, descriptionChars: 240 } as const

// Where a question could be filed: under an existing Tag, or under a new name. It is a suggestion of the proposing role
// and private like the question. Topic Lifecycle decides which Tag it becomes, and only when the question is published.
export const TopicProposal = z.union([
  z.strictObject({ tagId: Id }),
  z.strictObject({ name: Text.max(TOPIC_LIMITS.nameChars), description: Text.max(TOPIC_LIMITS.descriptionChars) }),
])
export type TopicProposal = z.infer<typeof TopicProposal>

export const OutputType = { Inferred: "inferred", Review: "review" } as const
export type OutputType = ValueOf<typeof OutputType>

// Each output binds its own evidence: the Basis it adopted, and the recorded reads that returned that Basis.
// A question about an inference of the same seed may leave its Basis out and then shares that of the inference.
// A classification is optional here only to read judgments from before version 0.6: `Judgment` requires it. A question
// without one cannot become a Ticket.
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
    classification: z.enum(Classification).optional(),
    // Left out if the role suggested none.
    topics: z.array(TopicProposal).max(TOPIC_LIMITS.perQuestion).optional(),
    basis: Basis.optional(),
    reads: z.array(TraceRef),
  }),
])
export type JudgmentOutput = z.infer<typeof JudgmentOutput>

export const SeedStatus = { Covered: "covered", Unresolved: "unresolved" } as const
export type SeedStatus = ValueOf<typeof SeedStatus>

export const Assessment = { Aligned: "aligned" } as const
export type Assessment = ValueOf<typeof Assessment>

// Covered without outputs means "no finding". If that decision rests on evidence, the result carries its Basis and reads
// itself. Outputs always carry their own. Unresolved means the run never reached an answer.
// `assessment` says more: the Seed was checked against a recorded rule and complies. The Basis then adopts both of them. A
// result without it is never shown as compliance, whatever it cites.
export const SeedResult = z.discriminatedUnion("status", [
  z
    .strictObject({
      seed: BeliefRef,
      status: z.literal(SeedStatus.Covered),
      outputs: z.array(JudgmentOutput),
      assessment: z.enum(Assessment).optional(),
      basis: Basis.optional(),
      reads: z.array(TraceRef).optional(),
    })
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
    )
    .refine(({ basis, reads }) => (basis === undefined) === (reads === undefined), {
      path: ["basis"],
      error: "a decision needs its basis and its reads together",
    })
    .refine(({ basis, outputs }) => basis === undefined || outputs.length === 0, {
      path: ["basis"],
      error: "outputs carry their own evidence",
    })
    .refine(({ assessment, basis }) => assessment === undefined || basis !== undefined, {
      path: ["assessment"],
      error: "an assessment needs the evidence it adopted",
    }),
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

const isClassified = ({ outputs }: SeedResult) =>
  outputs.every(output => output.type !== OutputType.Review || output.classification !== undefined)

// The results are the whole decision. The seeds are the `seed` of each result, so no other list of them is kept.
// This schema is for writing: a question without a classification is refused here, before it is recorded, because
// publication would have to refuse it later and the finding would be lost.
export const Judgment = z.strictObject({
  results: results.refine(results => results.every(isClassified), "every question needs a classification"),
})
export type Judgment = z.infer<typeof Judgment>

// The Judgment as recorded before its first write. A restart finishes this decision instead of inferring a new one.
// This schema is for reading: it also accepts what was recorded before version 0.6. New judgments pass `Judgment`.
export const JudgmentRecord = z.preprocess(withCurrentResults, z.strictObject({ operationId: Id, results }))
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

// The Topics that were suggested for one question.
export function topicsOf(judgment: Judgment, position: OutputPosition): TopicProposal[] {
  const output = outputAt(judgment, position)
  return output.type === OutputType.Review ? (output.topics ?? []) : []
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
// `beliefs` and `sources` were opened.
export type ReturnedReferences = {
  candidates: BeliefRef[]
  // `isCurrent`: at the time of the read this revision was the head and Active.
  beliefs: { ref: BeliefRef; kind: BeliefKind; isCurrent: boolean }[]
  sources: Pick<SourceRead, "ref" | "complete">[]
}

// The trusted side of the check. `returned` looks a read up in this run and gives null if the run has none there.
export type JudgingRun = { actor: ActorKind; returned: (read: TraceRef) => ReturnedReferences | null }

// Everything in one result that rests on evidence. `about` is an existing Belief that a question is about.
type Binding = { basis?: Basis; about?: BeliefRef; reads: TraceRef[] }

function bindingsOf(result: SeedResult): Binding[] {
  if (result.status === SeedStatus.Unresolved) return []
  const { basis, reads = [], outputs } = result
  const ofOutputs = outputs.map((output): Binding => {
    if (output.type === OutputType.Inferred) return { basis: output.draft.basis, reads: output.reads }
    const { target } = output.intent
    return { basis: output.basis, about: "ref" in target ? target.ref : undefined, reads: output.reads }
  })
  return [{ basis, reads }, ...ofOutputs]
}

// Says why a judgment may not be recorded for this unit. It checks what the judgment alone cannot show: that it
// answers exactly the seeds of the unit, that the reads of each output or decision opened everything it names, that a
// classification or an assessment has the evidence it claims, and that a Skeptic kept to its own rules.
// - A search hit alone is not evidence.
// - One complete range read must cover a line citation; a whole-source read supports only a whole-source citation.
//   A read that was cut supports no citation, because the record does not say where it was cut.
// - Reads carry no seed. An output that uses what was read for another seed has to list that read as its own.
export function findJudgmentProblem(
  unit: CognitiveWorkUnit,
  judgment: Judgment,
  { actor, returned }: JudgingRun,
): string | null {
  const gaps = findSeedGaps(unit.seeds, judgment.results.map(({ seed }) => seed))
  for (const [gap, seeds] of Object.entries(gaps)) {
    if (seeds.length > 0) return `${gap} seeds: ${seeds.map(beliefKey).join(", ")}`
  }
  const kinds = new Map<string, BeliefKind>()
  const outdated = new Set<string>()
  for (const { basis, about, reads } of judgment.results.flatMap(bindingsOf)) {
    const found = reads.map(returned).filter(read => read !== null)
    if (found.length < reads.length) return "names a read that this run did not make"
    const beliefs = found.flatMap(({ beliefs }) => beliefs)
    const opened = new Map(beliefs.map(({ ref, kind }) => [beliefKey(ref), kind]))
    const unread = [...(basis?.premise_refs ?? []), ...(about ? [about] : [])].find(ref => !opened.has(beliefKey(ref)))
    if (unread) return `names ${beliefKey(unread)}, which none of its reads opened`
    const shown = found.flatMap(({ sources }) => sources.filter(({ complete }) => complete))
    const unseen = basis?.source_refs.find(cited => !shown.some(({ ref }) => covers(ref, cited)))
    if (unseen) return `cites ${unseen.source_id} ${unseen.locator ?? "as a whole"}, which none of its reads fully showed`
    for (const [key, kind] of opened) kinds.set(key, kind)
    for (const { ref, isCurrent } of beliefs) if (!isCurrent) outdated.add(beliefKey(ref))
  }
  const isRule = (ref: BeliefRef) => kinds.get(beliefKey(ref)) === BeliefKind.Asserted && !outdated.has(beliefKey(ref))
  const problem = findDifferenceProblem(judgment) ?? findAssessmentProblem(judgment, isRule)
  return problem ?? (actor === ActorKind.Skeptic ? findSkepticProblem(judgment, kinds) : null)
}

const SIDES = 2

// Whether a question names a record for each side of a difference. A Belief counts once, whatever its revision.
export function citesBothSides(judgment: Judgment, position: OutputPosition): boolean {
  const output = outputAt(judgment, position)
  const { source_refs, premise_refs } = evidenceOf(judgment, position).basis
  const about = output.type === OutputType.Review && "ref" in output.intent.target ? [output.intent.target.ref] : []
  const records = new Set([
    ...[...premise_refs, ...about].map(({ belief_id }) => `belief ${belief_id}`),
    ...source_refs.map(({ source_id, locator }) => `source ${source_id} ${locator ?? ""}`),
  ])
  return records.size >= SIDES
}

function findDifferenceProblem(judgment: Judgment): string | null {
  const unproven = outputsOf(judgment, OutputType.Review).find(
    ({ position, output }) => output.classification === Classification.Difference && !citesBothSides(judgment, position),
  )
  return unproven ? "claims a difference without a record for each side" : null
}

// Whether these premises show what an assessment as aligned compared: the exact Seed, and a rule. A rule is an Asserted
// Belief that was still current when it was read, and another Belief than the Seed.
export const adoptsComparison = (seed: BeliefRef, premises: BeliefRef[], isRule: (ref: BeliefRef) => boolean): boolean =>
  premises.some(ref => beliefKey(ref) === beliefKey(seed)) &&
  premises.some(ref => ref.belief_id !== seed.belief_id && isRule(ref))

function findAssessmentProblem({ results }: Judgment, isRule: (ref: BeliefRef) => boolean): string | null {
  const unproven = results.some(
    result =>
      result.status === SeedStatus.Covered &&
      result.assessment !== undefined &&
      !adoptsComparison(result.seed, result.basis?.premise_refs ?? [], isRule),
  )
  return unproven ? "assesses a seed without adopting both that exact seed and another, current asserted rule" : null
}

const SKEPTIC_PREMISES = 2

// Says why a Skeptic may not record a judgment: it can only ask on the board, and only about a tension between two
// facts. `read` holds the kind of every revision that the run opened, taken from its calls and never from the model.
export function findSkepticProblem(judgment: Judgment, read: ReadonlyMap<string, BeliefKind>): string | null {
  for (const { outputs } of judgment.results) {
    const targets = outputs.map(output => (output.type === OutputType.Review ? output.intent.target : null))
    for (const [index, output] of outputs.entries()) {
      if (output.type !== OutputType.Inferred) continue
      const asked = targets.some(target => target && "outputIndex" in target && target.outputIndex === index)
      if (!asked) return "must ask a question about every Belief it creates"
    }
  }
  const questions = outputsOf(judgment, OutputType.Review)
  if (questions.some(({ output }) => output.intent.delivery !== ReviewDelivery.Board)) return "can ask only on the board"
  for (const { position } of [...outputsOf(judgment, OutputType.Inferred), ...questions]) {
    const factual = evidenceOf(judgment, position).basis.premise_refs.filter(ref => {
      const kind = read.get(beliefKey(ref))
      return kind === BeliefKind.Observed || kind === BeliefKind.Asserted
    })
    if (new Set(factual.map(ref => ref.belief_id)).size < SKEPTIC_PREMISES) {
      return "must rest every output on two distinct Observed or Asserted Beliefs that it read"
    }
  }
  return null
}

// Rejects with OperationError if it cannot finish. A seed it could not settle is a result, not an error. It ends once its
// Judgment is recorded through `context.trace`: Runtime alone commits it through Lifecycle and publishes it through the
// Review Desk, so an Investigator never calls either.
export interface Investigator {
  investigate(unit: CognitiveWorkUnit, context: ExecutionContext): Promise<JudgmentRecord>
}

// One Dream strategy: Deduplicator, Curator or Synthesizer. Null means that it changed nothing. A target that moved is
// skipped until later maintenance, and is neither retried nor rebased.
export interface MaintenanceStrategy {
  maintain(unit: CognitiveWorkUnit, context: ExecutionContext): Promise<Commit | null>
}

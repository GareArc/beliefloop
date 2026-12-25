import { z } from "zod"
import {
  ActorKind,
  adoptsComparison,
  Assessment,
  type BeliefRef,
  BeliefKind,
  BeliefState,
  citesBothSides,
  Classification,
  Confidence,
  findJudgmentProblem,
  type JudgmentOutput,
  OutputType,
  ReviewDelivery,
  SeedResult,
  SeedStatus,
  Text,
  type ValueOf,
} from "../../../contracts"
import type { Citation, Evidence, Key } from "./evidence"
import { TopicChoices, type TopicShelf } from "./topics"

// How a Seed relates to what is recorded. Code derives the outcome from it and rejects an outcome that contradicts it.
export const Comparison = {
  Consistent: "consistent",
  Explained: "explained",
  Different: "different",
  NothingComparable: "nothing_comparable",
  Insufficient: "insufficient",
} as const
export type Comparison = ValueOf<typeof Comparison>

const MAX_OUTPUTS = 4
const MAX_CITED = 12

const Cited = z.array(z.string()).max(MAX_CITED).describe("S, B or F keys this statement rests on")
const Question = {
  question: Text.describe("One question a person can answer, naming the case it is about"),
  reason: Text.describe("Why the answer matters and why the records do not settle it"),
  delivery: z.enum(ReviewDelivery),
  topics: TopicChoices,
}
const Inference = z.object({
  subject: Text,
  aspect: Text,
  claim: Text.describe("The conclusion as one self-contained sentence"),
  scope: Text.describe("Where it holds, and what remains unknown"),
  confidence: z.enum(Confidence),
  evidence: Cited,
  reason: Text.describe("How the evidence supports the claim"),
  ask: z.object(Question).nullish().describe("A question about this conclusion, or null to keep it silent"),
})
export const SeedAnswer = z.object({
  seed: z.string(),
  comparison: z.enum(Comparison),
  rationale: Text.describe("Two sentences at most: which scope applies, and what agrees, differs or explains"),
  evidence: Cited,
  // Anything that is no key counts as null, so that this field alone never costs a repair.
  rule: z
    .string()
    .nullish()
    .catch(null)
    .describe(
      "Key of the cited record, other than the Seed, that states the rule, requirement or decision which this Seed was checked against and complies with. Null if the Seed only resembles something else, such as another implementation, or if no such record was read",
    ),
  unknown: z.string().nullish().describe("What could not be established"),
  inferences: z.array(Inference).max(MAX_OUTPUTS).default([]),
  questions: z
    .array(z.object({ about: z.string().describe("Key of the existing Belief in question"), ...Question, evidence: Cited }))
    .max(MAX_OUTPUTS)
    .default([])
    .describe("Questions about a Belief that already exists"),
  set_aside: z
    .array(z.object({ key: z.string(), why: Text }))
    .max(5)
    .default([])
    .describe("Relevant evidence that was not adopted, with a short reason"),
})
export type SeedAnswer = z.infer<typeof SeedAnswer>

function seedAnswerSchema(hasTopics: boolean) {
  const { $schema: _, ...schema } = z.toJSONSchema(SeedAnswer, {
    io: "input",
    target: "draft-7",
    override({ jsonSchema }) {
      if (!hasTopics) delete jsonSchema.properties?.topics
    },
  })
  return schema
}

// The model gets the whole schema. The gateway checks only the list, so that one malformed entry costs that Seed a
// repair and leaves the others as they are. Topics are asked for only if there is a catalog.
const answer = (hasTopics: boolean) => z.object({ results: z.array(z.unknown().meta(seedAnswerSchema(hasTopics))) })
export const Answer = answer(false)
export const FiledAnswer = answer(true)
export type Answer = z.infer<typeof Answer>

// `dropped` names citations that could not be bound and that the decision does not need, and `ignoredTopics` suggested
// Topics that could not be used.
export type Settled = { result: SeedResult; answer: SeedAnswer; dropped: string[]; ignoredTopics: unknown[] }
export type Rejected = { problems: string[]; entry: unknown; cited: Key[] }
export type Checked = { settled: Map<Key, Settled>; rejected: Map<Key, Rejected>; ignored: unknown[] }

const seedOf = (entry: unknown): unknown => (typeof entry === "object" && entry !== null && "seed" in entry ? entry.seed : null)

// Splits an answer into what can be recorded and what needs a repair, one entry per asked Seed. A Seed without an answer
// is rejected, and so is one with two. An entry for anything else is ignored: an answer cannot add a Seed.
export function checkAnswer({ results }: Answer, asked: Key[], evidence: Evidence, isSearched: (seed: Key) => boolean, actor: ActorKind, topics: TopicShelf | null): Checked {
  const checked: Checked = {
    settled: new Map(),
    rejected: new Map(),
    ignored: results.map(seedOf).filter(seed => !asked.includes(seed as Key)),
  }
  for (const seed of asked) {
    const entries = results.filter(entry => seedOf(entry) === seed)
    const [entry] = entries
    if (entries.length !== 1) {
      const problems = [entries.length === 0 ? "it has no result" : "it has more than one result"]
      checked.rejected.set(seed, { problems, entry: entries, cited: [] })
      continue
    }
    const parsed = SeedAnswer.safeParse(entry)
    if (!parsed.success) {
      const problems = parsed.error.issues.map(({ path, message }) => `${path.join(".") || "entry"}: ${message}`)
      checked.rejected.set(seed, { problems, entry, cited: [] })
      continue
    }
    const answer = parsed.data
    const { result, problems, dropped, ignoredTopics } = toResult(answer, seed, evidence, isSearched(seed), actor, topics)
    if (result && problems.length === 0) checked.settled.set(seed, { result, answer, dropped, ignoredTopics })
    else checked.rejected.set(seed, { problems, entry, cited: citedBy(answer) })
  }
  return checked
}

const citedBy = ({ evidence, inferences, questions }: SeedAnswer): Key[] => [
  ...new Set([...evidence, ...inferences.flatMap(item => item.evidence), ...questions.flatMap(item => [item.about, ...item.evidence])]),
]

const countOf = ({ source_refs, premise_refs }: Pick<Citation, "source_refs" | "premise_refs">) => source_refs.length + premise_refs.length

const withUnknown = (reason: string, unknown: string) =>
  unknown.trim() ? `${reason} Not established: ${unknown.trim()}` : reason

// Turns the model's selection into one SeedResult: exact references, the reads behind them, output positions and every
// field that has only one right value.
function toResult(
  answer: SeedAnswer,
  seed: Key,
  evidence: Evidence,
  isSearched: boolean,
  actor: ActorKind,
  shelf: TopicShelf | null,
): { result: SeedResult | null; problems: string[]; dropped: string[]; ignoredTopics: unknown[] } {
  const ref = evidence.refOf(seed)!
  const problems = findContradictions(answer, seed)
  const cite = (where: string, keys: Key[]) => {
    const { problems: found, ...cited } = evidence.cite(keys, seed)
    problems.push(...found.map(problem => `${where}: ${problem}`))
    return cited
  }
  const named = evidence.withNames
  const unknown = named(answer.unknown ?? "", answer.evidence)
  // A Skeptic asks only on the board, and its question names what it is about as one side of the conflict.
  const isSkeptic = actor === ActorKind.Skeptic
  const deliver = (delivery: ReviewDelivery) => (isSkeptic ? ReviewDelivery.Board : delivery)
  const ignoredTopics: unknown[] = []
  const file = (choices: SeedAnswer["questions"][number]["topics"]) => {
    const { topics, ignored } = shelf?.select(choices) ?? { topics: [], ignored: choices }
    ignoredTopics.push(...ignored)
    return topics.length > 0 && { topics }
  }
  const outputs: JudgmentOutput[] = []
  for (const { ask, evidence: keys, reason, ...stated } of answer.inferences) {
    const { reads, ...refs } = cite("inference evidence", keys)
    const claim = { ...stated, claim: named(stated.claim, keys), scope: named(stated.scope, keys) }
    const basis = { ...refs, reason: withUnknown(named(reason, keys), unknown) }
    const outputIndex = outputs.push({ type: OutputType.Inferred, draft: { ...claim, kind: BeliefKind.Inferred, state: BeliefState.Active, basis }, reads }) - 1
    if (!ask) continue
    // The question shares the evidence of its inference. What only the comparison cites, such as the record that the
    // Seed departs from, does not support the claim but is why the question arises, so then the question cites both.
    const asked = [...keys, ...answer.evidence]
    const { problems: _, reads: askedReads, ...askedRefs } = evidence.cite(asked, seed)
    const own = countOf(askedRefs) > countOf(refs) && { basis: { ...askedRefs, reason: named(answer.rationale, asked) } }
    const intent = { target: { outputIndex }, delivery: deliver(ask.delivery), question: named(ask.question, asked), reason: named(ask.reason, asked) }
    outputs.push({ type: OutputType.Review, intent, ...file(ask.topics), ...own, reads: own ? askedReads : [] })
  }
  for (const { about, evidence: keys, question, reason, delivery, topics } of answer.questions) {
    const target = evidence.refOf(about)
    const { reads, ...refs } = cite("question evidence", isSkeptic ? [about, ...keys] : keys)
    const { reads: opened } = cite("question about", [about])
    if (!target) continue
    const asked = [about, ...keys]
    outputs.push({
      type: OutputType.Review,
      intent: { target: { ref: target }, question: named(question, asked), reason: named(reason, asked), delivery: deliver(delivery) },
      ...file(topics),
      basis: { ...refs, reason: named(answer.rationale, [...asked, ...answer.evidence]) },
      reads: [...reads, ...opened.filter(read => !reads.includes(read))],
    })
  }
  // Agreement and an explanation rest on what is cited here. "Nothing comparable" and "insufficient" do not, and outputs
  // bind their own evidence, so there a citation that cannot be bound is left out instead of costing the result.
  const bound = evidence.cite(answer.evidence, seed)
  const dropped = settles(answer) ? [] : bound.problems
  if (settles(answer)) problems.push(...bound.problems.map(problem => `evidence: ${problem}`))
  // Agreement alone is no compliance, and neither is an asserted record that is only cited beside it. The model has to name
  // the rule that the Seed complies with, and code checks that it is a cited and current asserted record. Whether that
  // record really states a rule is the judgment of the model. Otherwise the result stands without an assessment.
  const complied = answer.rule && answer.rule !== seed && answer.evidence.includes(answer.rule) ? evidence.refOf(answer.rule) : undefined
  // The comparison is of the Seed, so code adds it to the evidence if the model did not cite it.
  const compared = evidence.cite([seed, ...answer.evidence], seed)
  const isAligned =
    answer.comparison === Comparison.Consistent &&
    isSearched &&
    complied !== undefined &&
    evidence.isRule(complied) &&
    adoptsComparison(ref, compared.premise_refs, evidence.isRule)
  const { problems: _, reads, ...refs } = isAligned ? compared : bound
  const draft = (): unknown => {
    if (outputs.length > 0) return { seed: ref, status: SeedStatus.Covered, outputs: classified(ref, outputs, answer.comparison) }
    const reason = withUnknown(named(answer.rationale, answer.evidence), unknown)
    if (answer.comparison === Comparison.Insufficient) return unresolved(ref, reason)
    // Nothing found is a finding only if something was searched.
    if (answer.comparison === Comparison.NothingComparable && !isSearched) {
      return unresolved(ref, "No search could answer in this run, so nothing is known about related Beliefs.")
    }
    const basis = countOf(refs) > 0 && { basis: { ...refs, reason }, reads }
    return { seed: ref, status: SeedStatus.Covered, outputs, ...(isAligned && { assessment: Assessment.Aligned }), ...basis }
  }
  const parsed = SeedResult.safeParse(draft())
  if (!parsed.success) {
    return { result: null, dropped, ignoredTopics, problems: [...problems, ...parsed.error.issues.map(({ path, message }) => `${path.join(".")}: ${message}`)] }
  }
  const problem = findJudgmentProblem(
    { seeds: [ref], minWatermark: 0 },
    { results: [parsed.data] },
    { actor, returned: evidence.returned },
  )
  // The contract names what the ledger already found, so its words add nothing then.
  return { result: parsed.data, dropped, ignoredTopics, problems: problem && problems.length === 0 ? [problem] : problems }
}

// Each question gets its own class. It is about a difference if the Seed departs from a record and the question itself
// cites both sides.
function classified(seed: BeliefRef, outputs: JudgmentOutput[], comparison: Comparison): JudgmentOutput[] {
  const judgment = { results: [{ seed, status: SeedStatus.Covered, outputs }] }
  return outputs.map((output, outputIndex) => {
    if (output.type !== OutputType.Review) return output
    const isDifference = comparison === Comparison.Different && citesBothSides(judgment, { resultIndex: 0, outputIndex })
    return { ...output, classification: isDifference ? Classification.Difference : Classification.OpenQuestion }
  })
}

const settles = ({ comparison }: SeedAnswer) => comparison === Comparison.Consistent || comparison === Comparison.Explained

// Where the stated comparison and the proposed outcome cannot both be right.
function findContradictions(answer: SeedAnswer, seed: Key): string[] {
  const { comparison, evidence, inferences, questions } = answer
  const problems: string[] = []
  const besidesSeed = (keys: Key[]) => keys.some(key => key !== seed)
  const asks = questions.length > 0 || inferences.some(({ ask }) => ask)
  if (settles(answer) && asks) problems.push(`the comparison is "${comparison}", so nothing is left to ask`)
  if (settles(answer) && !besidesSeed(evidence)) problems.push(`"${comparison}" needs evidence besides the Seed itself`)
  if (comparison === Comparison.NothingComparable && inferences.length + questions.length > 0) {
    problems.push(`"nothing_comparable" leaves nothing to conclude or to ask; that no record exists is not a finding`)
  }
  if (comparison === Comparison.Different && !asks && inferences.length === 0) {
    problems.push(`"different" needs an inference or a question; use another comparison if the difference does not matter`)
  }
  if (inferences.some(item => !besidesSeed(item.evidence))) problems.push("an inference must rest on more than the Seed itself")
  if (questions.some(item => item.delivery === ReviewDelivery.Notify && !besidesSeed([item.about, ...item.evidence]))) {
    problems.push("a notification must rest on more than the Seed itself")
  }
  return problems
}

export const unresolved = (seed: BeliefRef, reason: string): SeedResult => ({
  seed,
  status: SeedStatus.Unresolved,
  reason,
  outputs: [],
})

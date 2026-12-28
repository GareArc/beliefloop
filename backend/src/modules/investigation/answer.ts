import { z } from "zod"
import {
  ActorKind,
  adoptsComparison,
  Assessment,
  type BeliefRef,
  BeliefKind,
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
} from "@beliefloop/contracts"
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
const MAX_SET_ASIDE = 5
const Question = {
  question: Text.describe("One question a person can answer, naming the case it is about"),
  reason: Text.describe("Why the answer matters and why the records do not settle it"),
  // Without it the evidence has to show both sides by itself.
  against: z
    .string()
    .nullish()
    .describe(
      "Key of the record on the other side of the question: the rule, requirement or decision that is departed from, the statement that is contradicted, what depends on the change, or the variant that behaves differently. It counts as evidence of this question. Null only if the question is about the wording of one record alone",
    ),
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
    .max(MAX_SET_ASIDE)
    .default([])
    .describe("Relevant evidence that was not adopted, with a short reason"),
})
export type SeedAnswer = z.infer<typeof SeedAnswer>
type Asked = Pick<SeedAnswer["questions"][number], "question" | "reason" | "against">

function seedAnswerSchema(hasTopics: boolean) {
  const { $schema: _, ...schema } = z.toJSONSchema(SeedAnswer, {
    io: "input",
    target: "draft-7",
    override({ jsonSchema }) {
      if (!hasTopics) delete jsonSchema.properties?.topics
      // The model always has to say it, if only by null.
      if (jsonSchema.properties?.against) jsonSchema.required = [...(jsonSchema.required ?? []), "against"]
    },
  })
  return schema
}

const Misplaced = z.object({
  results: z.array(z.looseObject({ seed: z.string(), questions: z.array(z.unknown()).default([]), set_aside: z.array(z.unknown()).default([]) })).min(1),
  questions: z.array(z.unknown()).default([]),
  set_aside: z.array(z.unknown()).default([]),
})
const Naming = z.object({ about: z.string(), against: z.string().nullish(), evidence: z.array(z.string()) })

// The model sometimes writes "questions" and "set_aside" beside the results instead of into the result of their Seed. A
// question goes to the first Seed that it names, where it is checked like any other. If it names none, the first result gets
// it, so that it is not lost without a word. What was set aside belongs to a Seed only if there is just one.
function withQuestionsInPlace(given: unknown): unknown {
  const { data } = Misplaced.safeParse(given)
  if (!data || data.questions.length + data.set_aside.length === 0) return given
  const { results, questions, set_aside } = data
  const ownerOf = (question: unknown) => {
    const { data: naming } = Naming.safeParse(question)
    const named = naming ? [naming.about, ...againstOf(naming), ...naming.evidence] : []
    return named.map(key => results.find(({ seed }) => seed === key)).find(Boolean) ?? results[0]
  }
  return {
    results: results.map(result => ({
      ...result,
      questions: [...result.questions, ...questions.filter(question => ownerOf(question) === result)],
      set_aside: results.length === 1 ? [...result.set_aside, ...set_aside].slice(0, MAX_SET_ASIDE) : result.set_aside,
    })),
  }
}

// The model gets the whole schema. The gateway checks only the list, so that one malformed entry costs that Seed a
// repair and leaves the others as they are. Topics are asked for only if there is a catalog.
const answer = (hasTopics: boolean) => z.preprocess(withQuestionsInPlace, z.object({ results: z.array(z.unknown().meta(seedAnswerSchema(hasTopics))) }))
export const Answer = answer(false)
export const FiledAnswer = answer(true)
export type Answer = z.infer<typeof Answer>

// `dropped` names citations that could not be bound and that the decision does not need, and records that only the
// comparison names. `ignoredTopics` holds suggested Topics that could not be used.
export type Settled = { result: SeedResult; answer: SeedAnswer; dropped: string[]; ignoredTopics: unknown[] }
// `usable` is the result if nothing is wrong with it and there is only a doubt, which the model may answer in the repair. It
// stands if the repair gives nothing better.
export type Rejected = { problems: string[]; entry: unknown; cited: Key[]; usable: Settled | null }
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
      checked.rejected.set(seed, { problems, entry: entries, cited: [], usable: null })
      continue
    }
    const parsed = SeedAnswer.safeParse(entry)
    if (!parsed.success) {
      const problems = parsed.error.issues.map(({ path, message }) => `${path.join(".") || "entry"}: ${message}`)
      checked.rejected.set(seed, { problems, entry, cited: [], usable: null })
      continue
    }
    const answer = parsed.data
    const { result, problems, doubts, dropped, ignoredTopics } = toResult(answer, seed, evidence, isSearched(seed), actor, topics)
    const usable = result && problems.length === 0 ? { result, answer, dropped, ignoredTopics } : null
    if (usable && doubts.length === 0) checked.settled.set(seed, usable)
    // What it only names in a text is opened for this Seed as well, so that the repair can cite it.
    else checked.rejected.set(seed, { problems: [...problems, ...doubts], entry, cited: [...new Set([...citedBy(answer), ...evidence.keysIn(JSON.stringify(answer))])], usable })
  }
  return checked
}

function againstOf({ against }: { against?: string | null }): Key[] {
  return against == null ? [] : [against]
}
const citedBy = ({ evidence, inferences, questions }: SeedAnswer): Key[] => [
  ...new Set([
    ...evidence,
    ...inferences.flatMap(item => [...item.evidence, ...(item.ask ? againstOf(item.ask) : [])]),
    ...questions.flatMap(item => [item.about, ...againstOf(item), ...item.evidence]),
  ]),
]

// What each entry cites, whether it is valid or not, and what each of its outputs rests on.
export const citationsIn = ({ results }: Answer): { seed: Key; cited: Key[]; outputs: Key[][] }[] =>
  results.flatMap(entry => {
    const { data } = SeedAnswer.safeParse(entry)
    if (!data) return []
    const inferred = data.inferences.flatMap(({ evidence, ask }) => [evidence, ...(ask ? [[...evidence, ...againstOf(ask)]] : [])])
    const asked = data.questions.map(item => [item.about, ...item.evidence, ...againstOf(item)])
    return [{ seed: data.seed, cited: citedBy(data), outputs: [...inferred, ...asked] }]
  })

// How a statement that rests on a whole diff can say which of its changes it means.
export const chooseChange = (capture: Key, parts: Key[]) =>
  `Cite the change that it depends on, which is one of ${parts.join(", ")}, or the record that states it. If it depends on none, name ${capture} in set_aside and say why`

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
): { result: SeedResult | null; problems: string[]; doubts: string[]; dropped: string[]; ignoredTopics: unknown[] } {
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
  const questions: { where: string; outputIndex: number; against: Key | null | undefined }[] = []
  const adopted = new Set<Key>()
  const doubts: string[] = []
  const setAside = answer.set_aside.map(({ key }) => key)
  const isAmong = (key: Key, cited: Key[]) => cited.some(other => evidence.isSameRecord(key, other))
  // Resolves what one output rests on. Its text may name no other record, because a reader could not get from there to it.
  const adopt = (where: string, keys: Key[], texts: string[]) => {
    for (const key of keys) adopted.add(key)
    const uncited = evidence.keysIn(texts.join("\n")).filter(key => !isAmong(key, keys))
    if (uncited.length > 0) problems.push(`${where} names ${uncited.join(", ")} without citing it. Cite what it depends on, and leave out the rest`)
    return cite(where, keys)
  }
  // Lines alone show where a rule is written, but not that the statement which people confirmed was used. Which of the Beliefs
  // from these lines an output rests on is for the model to say, so code names them and binds none.
  const doubtLines = (where: string, keys: Key[]) => {
    const isAsserted = keys.some(key => evidence.beliefOf(key)?.kind === BeliefKind.Asserted)
    for (const key of new Set(keys)) {
      // A whole capture shows no reader which of its lines counts, whatever else is cited.
      if (isAsserted && !evidence.isWhole(key)) continue
      const stated = evidence.statedBy(key, keys, seed).filter(other => !setAside.includes(other))
      if (stated.length > 0) doubts.push(`${where} cites ${key}, but not what was asserted from these lines: ${stated.join(", ")}. Cite each one that it rests on as well, or say in set_aside why it rests on none`)
    }
    for (const { capture, parts } of evidence.changesBehind(keys, seed)) {
      if (parts.length > 1 && !setAside.includes(capture)) doubts.push(`${where} rests on ${capture}, which holds several changes, and cites none of them. ${chooseChange(capture, parts)}`)
    }
  }
  const adoptQuestion = (where: string, subject: Key, keys: Key[], { question, reason, against }: Asked) => {
    const asked = [...new Set([...keys, ...againstOf({ against })])]
    questions.push({ where, outputIndex: outputs.length, against })
    // The model can name the rule both as what it asks about and as the other side. Then the evidence has to hold one.
    if (against != null && asked.every(key => evidence.isSameRecord(key, subject))) problems.push(`${where}: nothing but ${subject} itself is cited. Name in "against" the record on the other side`)
    if (against != null && evidence.beliefOf(against) && !evidence.isActive(against)) problems.push(`${where}: ${against} is no longer held, so nothing can be set against it`)
    doubtLines(where, asked)
    return { asked, ...adopt(where, asked, [question, reason]) }
  }
  // The rationale is about the whole Seed. A question gets it as its argument only if it cites everything named there.
  const argumentOf = (reason: string, asked: Key[]) => {
    const compared = evidence.keysIn(answer.rationale)
    return compared.every(key => isAmong(key, [seed, ...asked, ...setAside])) ? named(answer.rationale, compared) : named(reason, asked)
  }
  for (const [index, { ask, evidence: keys, reason, ...stated }] of answer.inferences.entries()) {
    const { reads, ...refs } = adopt(`inferences.${index}`, keys, [stated.claim, stated.scope, reason])
    const claim = { ...stated, claim: named(stated.claim, keys), scope: named(stated.scope, keys) }
    const basis = { ...refs, reason: withUnknown(named(reason, keys), unknown) }
    const outputIndex = outputs.push({ type: OutputType.Inferred, draft: { ...claim, kind: BeliefKind.Inferred, basis }, reads }) - 1
    if (!ask) {
      doubtLines(`inferences.${index}`, keys)
      continue
    }
    // The question shares the evidence of its inference. What it is set against, such as the rule that the Seed departs
    // from, does not support the claim but is why the question arises, so then the question gets a basis with both.
    const { asked, reads: askedReads, ...askedRefs } = adoptQuestion(`inferences.${index}.ask`, seed, keys, ask)
    const own = countOf(askedRefs) > countOf(refs) && { basis: { ...askedRefs, reason: argumentOf(ask.reason, asked) } }
    const intent = { target: { outputIndex }, delivery: deliver(ask.delivery), question: named(ask.question, asked), reason: named(ask.reason, asked) }
    outputs.push({ type: OutputType.Review, intent, classification: Classification.OpenQuestion, ...file(ask.topics), ...own, reads: own ? askedReads : [] })
  }
  for (const [index, { about, evidence: keys, ...item }] of answer.questions.entries()) {
    const target = evidence.refOf(about)
    // What a question is about is evidence of it, like what it is set against.
    const { asked, reads, ...refs } = adoptQuestion(`questions.${index}`, about, [about, ...keys], item)
    if (!target) continue
    outputs.push({
      type: OutputType.Review,
      intent: { target: { ref: target }, question: named(item.question, asked), reason: named(item.reason, asked), delivery: deliver(item.delivery) },
      classification: Classification.OpenQuestion,
      ...file(item.topics),
      basis: { ...refs, reason: argumentOf(item.reason, asked) },
      reads,
    })
  }
  const judged = { results: [{ seed: ref, status: SeedStatus.Covered, outputs }] }
  const showsBothSides = (outputIndex: number) => outputs[outputIndex] !== undefined && citesBothSides(judged, { resultIndex: 0, outputIndex })
  const isMissing = ({ outputIndex, against }: (typeof questions)[number]) => against === undefined && !showsBothSides(outputIndex)
  // The contract asks a Skeptic for two facts in any case.
  for (const question of isSkeptic ? [] : questions.filter(isMissing)) {
    problems.push(`${question.where}: "against" is missing. Name the record on the other side, or give null if the question is about the wording of one record alone`)
  }
  if (answer.comparison === Comparison.Different && questions.length > 0 && questions.every(({ against }) => against === null)) {
    problems.push(`the comparison is "different", but no question says in "against" which record the Seed differs from. Name that record, or use "insufficient" if only the wording of one record is unclear`)
  }
  // What only the comparison names reaches no reader of the outputs. The trace says so. It is a doubt about the answer if
  // a question names no other side, because then this record may be the one that it leaves out.
  const compared = [...answer.evidence.filter(key => evidence.isKnown(key) || evidence.fragmentOf(key)), ...evidence.keysIn(answer.rationale)]
  const cited = outputs.length > 0 ? [...adopted] : settles(answer) ? answer.evidence : compared
  const unadopted = [...new Set(compared)].filter(key => !isAmong(key, [seed, ...cited, ...setAside]))
  const isDoubtful = questions.some(question => question.against === null || isMissing(question))
  if (isDoubtful) doubts.push(...unadopted.map(key => `the comparison names ${key}, but no question cites it. Name it in "against" if a question depends on it, or say in set_aside why none does`))
  // Agreement and an explanation rest on what is cited here. "Nothing comparable" and "insufficient" do not, and outputs
  // bind their own evidence, so there a citation that cannot be bound is left out instead of costing the result.
  const bound = evidence.cite(answer.evidence, seed)
  const dropped = [...(settles(answer) ? [] : bound.problems), ...unadopted.map(key => `${key} is named by the comparison alone`)]
  if (settles(answer)) problems.push(...bound.problems.map(problem => `evidence: ${problem}`))
  // Agreement alone is no compliance, and neither is an asserted record that is only cited beside it. The model has to name
  // the rule that the Seed complies with, and code checks that it is a cited and active asserted record. Whether that
  // record really states a rule is the judgment of the model. Otherwise the result stands without an assessment.
  const complied = answer.rule && answer.rule !== seed && answer.evidence.includes(answer.rule) ? evidence.refOf(answer.rule) : undefined
  // The comparison is of the Seed, so code adds it to the evidence if the model did not cite it.
  const both = evidence.cite([seed, ...answer.evidence], seed)
  const isAligned =
    answer.comparison === Comparison.Consistent &&
    isSearched &&
    complied !== undefined &&
    evidence.isRule(complied) &&
    adoptsComparison(ref, both.premise_refs, evidence.isRule)
  const { problems: _, reads, ...refs } = isAligned ? both : bound
  // Each question gets its own class and starts as an open question. It is about a difference if the Seed departs from a
  // record, the question names another side and itself cites both.
  const classified = (output: JudgmentOutput, outputIndex: number): JudgmentOutput => {
    if (output.type !== OutputType.Review) return output
    const isOneSided = questions.some(question => question.outputIndex === outputIndex && question.against === null)
    const isDifference = answer.comparison === Comparison.Different && !isOneSided && showsBothSides(outputIndex)
    return isDifference ? { ...output, classification: Classification.Difference } : output
  }
  // Last, so that the lines of a change never count as another side of it.
  const located = (output: JudgmentOutput): JudgmentOutput => {
    const basis = output.type === OutputType.Inferred ? output.draft.basis : output.basis
    if (!basis) return output
    const exact = evidence.withChange(basis, seed)
    const reads = [...output.reads, ...exact.reads]
    return output.type === OutputType.Inferred ? { ...output, draft: { ...output.draft, basis: exact.basis }, reads } : { ...output, basis: exact.basis, reads }
  }
  const draft = (): unknown => {
    if (outputs.length > 0) return { seed: ref, status: SeedStatus.Covered, outputs: outputs.map(classified).map(located) }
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
    return { result: null, doubts, dropped, ignoredTopics, problems: [...new Set(problems), ...parsed.error.issues.map(({ path, message }) => `${path.join(".")}: ${message}`)] }
  }
  const problem = findJudgmentProblem(
    { seeds: [ref], minWatermark: 0 },
    { results: [parsed.data] },
    { actor, returned: evidence.returned },
  )
  // The contract names what the ledger already found, so its words add nothing then.
  return { result: parsed.data, doubts, dropped, ignoredTopics, problems: problem && problems.length === 0 ? [problem] : [...new Set(problems)] }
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
  if (questions.some(item => item.delivery === ReviewDelivery.Notify && !besidesSeed([item.about, ...againstOf(item), ...item.evidence]))) {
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

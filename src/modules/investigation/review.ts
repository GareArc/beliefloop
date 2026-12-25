import { z } from "zod"
import {
  type ActorRef,
  type BeliefRef,
  type Candidate,
  type CandidateReview,
  type CandidateReviewer,
  covers,
  Decision,
  type Disposition,
  evidenceOf,
  ModelPurpose,
  OperationError,
  OperationErrorCode,
  outputsOf,
  OutputType,
  type RecordedJudgment,
  reviewTarget,
  type SourceRef,
  Text,
  type Ticket,
  TraceEventName,
  type TraceRef,
  type ValueOf,
} from "../../../contracts"
import { tracedCall } from "../trace"
import { chooseChange } from "./answer"
import type { Citation, Evidence, Key } from "./evidence"
import { requireActor } from "./investigator"
import { conclude, explore } from "./judge"
import type { Limit } from "./pacing"
import { makePlan } from "./plan"
import { REVIEWER, reviewRepairRequest, reviewTopic } from "./prompts"
import { compare, type Compared } from "./repeat"
import { type InvestigatorPorts, openSession, type Session, type Termination, terminationOf, unusableProblem } from "./session"

export const REVIEW = "investigation.review"

// What the model may conclude. Code derives the decision from it. Only the comparison with open Tickets gives `repeated`.
export const Verdict = {
  Stands: "stands",
  Explained: "explained",
  Outdated: "outdated",
  Unsupported: "unsupported",
  NotActionable: "not_actionable",
  Incomplete: "incomplete",
  Repeated: "repeated",
} as const
export type Verdict = ValueOf<typeof Verdict>

const DECISION_OF: Record<Verdict, Decision> = {
  stands: Decision.Approve,
  explained: Decision.Suppress,
  outdated: Decision.Suppress,
  unsupported: Decision.Suppress,
  not_actionable: Decision.Suppress,
  incomplete: Decision.Recheck,
  repeated: Decision.Suppress,
}

// What a question can rest on. That nobody explained something is none of them. It is kept only in the trace of the review.
const Link = { DepartsFromRule: "departs_from_rule", Contradicts: "contradicts", DependsOn: "depends_on", Differs: "differs", Ambiguous: "ambiguous" } as const

const MAX_CITED = 12
const ReviewAnswer = z.object({
  verdict: z.enum(Verdict).exclude(["Repeated"]),
  rationale: Text.describe("Two sentences at most: which scope applies, what the records show and why that gives this verdict"),
  evidence: z.array(z.string()).max(MAX_CITED).describe("S, B or F keys that the verdict rests on"),
  link: z
    .object({
      kind: z
        .enum(Link)
        .describe(
          "departs_from_rule: one record states a rule, requirement or decision, and another shows a departure from it. contradicts: two records about the same thing cannot both be true. depends_on: one record relies on what another says has changed, or states a limit or capacity that the change exceeds or strains. differs: two records show variants that behave differently in the same operation, with a consequence beyond being unlike. ambiguous: the words of one record allow two readings that lead to different actions",
        ),
      records: z.array(z.string()).min(1).max(MAX_CITED).describe("Keys of the records on both sides, or of the one that is ambiguous"),
    })
    .nullish()
    .describe('Only for "stands": what the records themselves show, apart from anything that was not found. Null for any other verdict'),
  missing: Text.nullish().catch(null).describe("What could not be established"),
  set_aside: z
    .array(z.object({ key: z.string(), why: Text }))
    .max(5)
    .default([])
    .describe("Records that seemed to count against the question and do not, with a short reason"),
})
type ReviewAnswer = z.infer<typeof ReviewAnswer>

// Records whose subject and aspect code searches for, beside the words of the question.
const MAX_TOPICS = 4
// Hits that code opens after each of its own searches.
const OPENED = 6

// `answer` is null where there was no verdict on the records: code decided, or the question repeats an open Ticket.
type Outcome = {
  disposition: Disposition
  answer: ReviewAnswer | null
}
type Progress = { termination: Termination | "decided_by_rule"; rounds: number; limit: Limit | null; repaired: string[] | null; compared: Compared | null }

type Subject = ReturnType<typeof subjectOf>

// M4's final check of one private candidate. Code reopens what the candidate rests on and searches beyond it. Then the
// model may explore and gives a verdict, and code turns that into one disposition with exact references. There is no
// output in it, so a review cannot lead to another review. An outage or a deadline rejects, so that Runtime retries.
export function createCandidateReviewer(ports: InvestigatorPorts): CandidateReviewer {
  return {
    async review(input, context) {
      requireActor(context, REVIEWER.actor)
      const subject = subjectOf(input)
      const session = await openSession(ports, REVIEWER, { seeds: [subject.seed] }, context)
      const progress: Progress = { termination: "decided_by_rule", rounds: 0, limit: null, repaired: null, compared: null }
      const outcome = await decide(session, subject, progress)
      context.signal.throwIfAborted()
      await recordOutcome(session, input.recorded, input.commit?.actor ?? null, progress, outcome)
      const { disposition } = outcome
      return { trace: await context.trace.record({ name: TraceEventName.DispositionRecorded, data: disposition }), disposition }
    },
  }
}

// What the records say about the candidate. A candidate that they do not hold is a mistake of the caller.
function subjectOf({ candidate, recorded: { record }, commit, related = [] }: CandidateReview) {
  const { resultIndex, outputIndex } = candidate.output
  const question = outputsOf(record, OutputType.Review).find(
    ({ position }) => position.resultIndex === resultIndex && position.outputIndex === outputIndex,
  )?.output
  if (candidate.operationId !== record.operationId || !question) throw invalid("The candidate is no question of this judgment")
  const isCommitted = "ref" in question.intent.target || commit?.operation_id === record.operationId
  if (!isCommitted) throw invalid("The question is about an inference that was not committed")
  return {
    candidate,
    question,
    seed: record.results[resultIndex]!.seed,
    target: reviewTarget(record, candidate.output, commit),
    basis: evidenceOf(record, candidate.output).basis,
    related,
  }
}
const invalid = (message: string) => new OperationError(OperationErrorCode.InvalidInput, message)

// The evidence of the candidate as this run opened it again. `lost` names what could not be opened or shown in full.
type Reopened = { target: Key; cited: Key[]; lost: string[] }

async function decide(session: Session, subject: Subject, progress: Progress): Promise<Outcome> {
  const { evidence, retrieval, pacing } = session
  const [seed] = evidence.seedKeys as [Key]
  const reopened = await reopen(session, subject, seed)
  const { target, cited, lost } = reopened
  const byRule = (disposition: Disposition): Outcome => ({ disposition, answer: null })
  const recheck = (reason: string) =>
    byRule({ decision: Decision.Recheck, candidate: subject.candidate, reason, reads: readsOf(session, seed, [...cited, target]) })

  // Evidence that was retired since is frozen into the candidate, so no later check could publish it either. What replaced
  // it is a new record with an investigation of its own.
  const retired = [...new Set([target, ...cited])].filter(key => evidence.beliefOf(key) && !evidence.isCurrent(key))
  if (retired.length > 0) return byRule(await suppressRetired(session, subject.candidate, seed, retired))
  if (lost.length > 0) return recheck(`Evidence of the question could not be read again in full: ${lost.join(", ")}.`)
  if (pacing.isSpent()) return recheck("The budget was used up before the check began.")

  progress.compared = await compare(session, comparedQuestion(subject), subject.related)
  const repeated = subject.related.find(({ id }) => id === progress.compared?.repeats)
  if (repeated) return byRule(suppressRepeated(session, subject.candidate, seed, reopened, repeated, progress.compared!))

  // What it means if a conclusion lost its ground is for the model to say, because it may still hold.
  await evidence.openBeneath(seed, [seed, target, ...cited])
  session.topic = topicOf(subject, reopened)
  const topics = [...new Set([target, ...cited])].flatMap(key => evidence.beliefOf(key) ?? []).slice(0, MAX_TOPICS)
  await retrieval.search("initial", seed, [subject.question.intent.question, ...new Set(topics.map(({ subject, aspect }) => `${subject}. ${aspect}`))], OPENED)
  // A check that cannot look for counterevidence cannot approve, so it spends nothing either.
  const unsearched = "A search could not be answered, so counterevidence may have been missed."
  if (retrieval.missedSearch(seed)) return recheck(unsearched)
  await makePlan(session)
  const queries = session.plan.get(seed)?.queries ?? []
  if (queries.length > 0) await retrieval.search("plan", seed, queries, OPENED)
  if (retrieval.missedSearch(seed)) return recheck(unsearched)

  try {
    const answer = await judge(session, reopened, seed, progress)
    progress.termination = "answered"
    // The model can call a search of its own that finds no index.
    if (answer.verdict === Verdict.Stands && retrieval.missedSearch(seed)) return recheck(unsearched)
    return { disposition: toDisposition(session, subject, reopened, seed, answer), answer }
  } catch (error) {
    progress.termination = terminationOf(error)
    return recheck(ENDED[progress.termination])
  }
}

const ENDED: Record<Termination, string> = {
  answered: "",
  nothing_to_investigate: "",
  budget_exhausted: "The budget ran out before there was a verdict.",
  refused: "The model refused to answer.",
  unusable_answer: "The model gave no usable answer, not even in the one repair.",
}

async function reopen({ evidence }: Session, { target, basis }: Subject, seed: Key): Promise<Reopened> {
  const lost: string[] = []
  const open = async (ref: BeliefRef) => {
    const key = evidence.keyOf(ref)
    if (!(await evidence.open(key, [seed]))) lost.push(`${ref.belief_id}@${ref.revision}`)
    return key
  }
  const cited: Key[] = []
  for (const ref of basis.premise_refs) cited.push(await open(ref))
  for (const ref of basis.source_refs) {
    const key = await evidence.openCitation(ref, [seed])
    if (key) cited.push(key)
    else lost.push(describe(ref))
  }
  return { target: await open(target), cited, lost }
}
const describe = ({ source_id, locator }: SourceRef) => [source_id, locator].filter(Boolean).join(" ")

async function suppressRetired({ evidence }: Session, candidate: Candidate, seed: Key, retired: Key[]): Promise<Disposition> {
  const facts: string[] = []
  const heads: Key[] = []
  for (const key of retired) {
    const head = evidence.keyOf(evidence.headOf(key)!)
    if (await evidence.open(head, [seed])) heads.push(head)
    const why = evidence.beliefOf(head)?.retirement_reason
    facts.push(why ? `"${evidence.beliefOf(key)!.claim}" was retired: ${why}` : `"${evidence.beliefOf(key)!.claim}" has a newer revision.`)
  }
  const { reads, problems: _, ...refs } = evidence.cite([...retired, ...heads], seed)
  return { decision: Decision.Suppress, candidate, basis: { ...refs, reason: `The question rests on evidence that is no longer held. ${facts.join(" ")}` }, reads }
}

const comparedQuestion = ({ question: { intent, classification }, basis }: Subject) => ({ question: intent.question, reason: intent.reason, classification: classification ?? null, argument: basis.reason })

// The Ticket is public, so its question may stand in the reason.
function suppressRepeated(session: Session, candidate: Candidate, seed: Key, { target, cited }: Reopened, { id, question }: Ticket, { why }: Compared): Disposition {
  const { source_refs, premise_refs } = session.evidence.cite([...cited, target], seed)
  const reason = `The open Ticket ${id} already asks this: "${question}" ${why ?? ""}`.trimEnd()
  return { decision: Decision.Suppress, candidate, basis: { source_refs, premise_refs, reason }, repeats: id, reads: readsOf(session, seed, [...cited, target]) }
}

function topicOf({ question: { intent, classification }, basis }: Subject, { target, cited }: Reopened): string {
  return reviewTopic({ question: intent.question, reason: intent.reason, classification: classification ?? null, about: target, rests_on: cited, argument: basis.reason })
}

// Explores until there is a verdict that the evidence carries, with at most one repair.
async function judge(session: Session, reopened: Reopened, seed: Key, progress: Progress): Promise<ReviewAnswer> {
  let answer: ReviewAnswer | null = null
  let problems: string[]
  try {
    answer = await explore(session, [seed], progress, ReviewAnswer)
    await openChanges(session, reopened, seed, answer)
    problems = findProblems(session, reopened, seed, answer)
  } catch (error) {
    problems = [unusableProblem(error)]
  }
  if (answer && problems.length === 0) return answer
  progress.repaired = problems
  if (answer) await session.retrieval.openCited("repair", seed, [...answer.evidence, ...(answer.link?.records ?? [])], progress.rounds)
  const repaired = await conclude(session, [seed], reviewRepairRequest(problems, answer), ModelPurpose.Repair, ReviewAnswer)
  await openChanges(session, reopened, seed, repaired)
  if (findProblems(session, reopened, seed, repaired).length === 0) return repaired
  throw new OperationError(OperationErrorCode.MalformedOutput, "The repaired verdict is not carried by its evidence either")
}

// All evidence of the candidate, and beyond it only what is current, because publication refuses an approval that rests on
// a retired record.
const approvedBy = ({ evidence }: Session, { cited }: Reopened, { evidence: keys, link }: ReviewAnswer): Key[] =>
  [...cited, ...[...keys, ...(link?.records ?? [])].filter(key => !evidence.beliefOf(key) || evidence.isCurrent(key))]

async function openChanges(session: Session, reopened: Reopened, seed: Key, answer: ReviewAnswer): Promise<void> {
  if (answer.verdict === Verdict.Stands) await session.evidence.openChanges([{ seed, cited: approvedBy(session, reopened, answer) }])
}

// Where a verdict and the evidence it cites cannot both be right.
function findProblems(session: Session, reopened: Reopened, seed: Key, answer: ReviewAnswer): string[] {
  const { evidence } = session
  const { cited } = reopened
  const { verdict, evidence: keys, link, set_aside } = answer
  const { problems, source_refs, premise_refs } = evidence.cite(keys, seed)
  if (problems.length > 0) return problems
  if (DECISION_OF[verdict] === Decision.Suppress && source_refs.length + premise_refs.length === 0) {
    return [`"${verdict}" needs the records that show it`]
  }
  // Nothing found, a retired record or an unconfirmed conclusion explains nothing and settles nothing.
  const counts = (key: Key) => !evidence.beliefOf(key) || (evidence.isFactual(key) && evidence.isCurrent(key))
  if (verdict === Verdict.Stands) {
    // Nobody can answer a question about a change that its evidence does not show.
    const open = evidence.changesBehind(approvedBy(session, reopened, answer), seed).filter(({ capture, parts }) => parts.length > 1 && !set_aside.some(({ key }) => key === capture))
    return [...findLinkProblems(evidence, seed, link ?? null), ...open.map(({ capture, parts }) => `the question rests on ${capture}, which holds several changes, and no record shows which one it is about. ${chooseChange(capture, parts)}`)]
  }
  if (verdict === Verdict.Explained && !keys.some(counts)) {
    return [`"explained" needs a current observed or asserted record that explains the case`]
  }
  if (verdict === Verdict.Outdated && !keys.some(key => counts(key) && !cited.includes(key))) {
    return [`"outdated" needs a current observed or asserted record that the question does not rest on, and that shows the change`]
  }
  return []
}

// A question may stand only on something that current records show. Which link it is and whether the scopes compare is the
// judgment of the model. Code checks that the records exist on both sides, and that one of them can be a rule.
function findLinkProblems(evidence: Evidence, seed: Key, link: ReviewAnswer["link"] | null): string[] {
  if (!link) return [`"stands" needs a link that the records show. If only an explanation or an approval was not found, the question is "unsupported"`]
  const { problems, premise_refs, source_refs } = evidence.cite(link.records, seed)
  if (problems.length > 0) return problems
  if (link.records.some(key => evidence.beliefOf(key) && !evidence.isCurrent(key))) return ["a link must be between records that are still held"]
  const sides = new Set([...premise_refs.map(({ belief_id }) => belief_id), ...source_refs.map(ref => JSON.stringify(ref))]).size
  if (link.kind !== Link.Ambiguous && sides < 2) return [`"${link.kind}" needs a record for each side`]
  if (link.kind === Link.DepartsFromRule && source_refs.length === 0 && !premise_refs.some(evidence.isRule)) {
    return [`"${link.kind}" needs an asserted record that states the rule`]
  }
  // An unconfirmed conclusion shows no behavior, and the source of a Belief is no other side of it.
  if (link.kind === Link.Differs) {
    const beliefs = link.records.flatMap(key => (evidence.isFactual(key) ? (evidence.beliefOf(key) ?? []) : []))
    const own = beliefs.flatMap(({ basis }) => basis.source_refs)
    const others = source_refs.filter(ref => !own.some(cited => covers(cited, ref)))
    if (new Set(beliefs.map(({ id }) => id)).size + others.length < 2) return [`"${link.kind}" needs an observed or asserted record, or a source of its own, for each side`]
  }
  return []
}

// Adds the exact references. An approval adopts all evidence of the candidate, with the lines of a change that this
// evidence names only as a whole diff.
function toDisposition(session: Session, { candidate }: Subject, reopened: Reopened, seed: Key, answer: ReviewAnswer): Disposition {
  const { target, cited } = reopened
  const { evidence } = session
  const decision = DECISION_OF[answer.verdict]
  const named = (text: string) => evidence.withNames(text, [seed, ...evidence.openedFor([seed])])
  const reason = [named(answer.rationale), answer.missing && `Not established: ${named(answer.missing)}`].filter(Boolean).join(" ")
  if (decision === Decision.Recheck) return { decision, candidate, reason, reads: readsOf(session, seed, [...cited, target, ...answer.evidence]) }
  const isApproval = decision === Decision.Approve
  const adopted = isApproval ? approvedBy(session, reopened, answer) : answer.evidence
  const { source_refs, premise_refs }: Citation = evidence.cite(adopted, seed)
  const basis = { source_refs, premise_refs, reason }
  if (!isApproval) return { decision, candidate, basis, reads: readsOf(session, seed, adopted) }
  const exact = evidence.withChange(basis, seed)
  return { decision, candidate, basis: exact.basis, reads: [...readsOf(session, seed, [...adopted, target]), ...exact.reads] }
}

// The reads behind these keys and every search that was answered.
const readsOf = ({ evidence, retrieval }: Session, seed: Key, keys: Key[]): TraceRef[] => [
  ...new Set([...evidence.cite(keys, seed).reads, ...retrieval.searchesFor(seed)]),
]

// What the disposition itself does not hold: who proposed, who reviewed, how the check went and what became of each
// record that it met. `verdict` is null if code decided.
async function recordOutcome(session: Session, { trace: judgment }: RecordedJudgment, proposer: ActorRef | null, progress: Progress, outcome: Outcome) {
  const { context, evidence, retrieval, limitations } = session
  const [seed] = evidence.seedKeys as [Key]
  const { disposition, answer } = outcome
  const { candidate, decision } = disposition
  const adopted = "basis" in disposition ? [...disposition.basis.premise_refs, ...disposition.basis.source_refs] : []
  const input = { candidate, judgment, proposer, reviewer: context.actor, ...progress, limitations, remaining: context.allowance.remaining() }
  await tracedCall(context.trace, REVIEW, input, async () => ({
    decision,
    verdict: "repeats" in disposition ? Verdict.Repeated : (answer?.verdict ?? null),
    link: answer?.link ?? null,
    rationale: "basis" in disposition ? disposition.basis.reason : disposition.reason,
    missing: answer?.missing ?? null,
    seed: { key: seed, ref: evidence.refOf(seed) },
    evidence: evidence.accountFor(seed, adopted, answer?.set_aside ?? []),
    limitations: retrieval.limitationsOf(seed),
  }))
}

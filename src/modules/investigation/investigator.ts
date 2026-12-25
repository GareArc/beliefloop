import {
  type ActorKind,
  type BeliefRef,
  type ExecutionContext,
  type Investigator,
  ModelPurpose,
  OperationError,
  OperationErrorCode,
  OutputType,
  type SeedResult,
  SeedStatus,
  type SourceRef,
} from "../../../contracts"
import { tracedCall } from "../trace"
import { Answer, checkAnswer, citationsIn, FiledAnswer, type Rejected, type Settled, unresolved } from "./answer"
import type { Key } from "./evidence"
import { conclude, explore } from "./judge"
import type { Limit } from "./pacing"
import { makePlan } from "./plan"
import { INVESTIGATOR, repairRequest, type Role, SKEPTIC } from "./prompts"
import type { Origin } from "./retrieval"
import { type InvestigatorPorts, openSession, type Session, type Termination, terminationOf, unusableProblem } from "./session"

export const OUTCOME = "investigation.outcome"

const ENDED: Record<Termination, string | null> = {
  answered: null,
  nothing_to_investigate: null,
  budget_exhausted: "The budget ran out before this Seed had a valid result.",
  refused: "The model refused to answer.",
  unusable_answer: "The model gave no usable answer, not even in the one repair.",
}

type Progress = {
  settled: Map<Key, Settled>
  // What stands for a Seed if its repair gives nothing better.
  usable: Map<Key, Settled>
  // Why a Seed has no valid result yet.
  failed: Map<Key, string>
  rounds: number
  limit: Limit | null
  repaired: Record<Key, string[]> | null
}

// M4. One run plans, retrieves, compares, validates, repairs at most once, records one Judgment and ends there. Runtime
// commits and publishes it. A Seed that could not be settled gets an explicit unresolved result. What a retry could
// fix, such as an outage or a deadline, rejects instead, because "no finding" would be false.
const createRole = (role: Role, ports: InvestigatorPorts): Investigator => ({
  async investigate(unit, context) {
    const session = await openSession(ports, role, unit, context)
    const progress: Progress = { settled: new Map(), usable: new Map(), failed: new Map(), rounds: 0, limit: null, repaired: null }
    const termination = await decide(session, progress)
    context.signal.throwIfAborted()
    for (const [seed, result] of progress.usable) if (!progress.settled.has(seed)) progress.settled.set(seed, result)
    const results = resultsOf(session, progress, termination)
    await recordOutcome(session, progress, termination, results)
    return (await context.trace.recordJudgment(unit, { results })).record
  },
})

export const createInvestigator = (ports: InvestigatorPorts): Investigator => createRole(INVESTIGATOR, ports)

// The same harness, told to look for conflicts between grounded records. It works only in a run of a Skeptic, because the
// recorder checks a judgment by the actor of its run.
export function createSkeptic(ports: InvestigatorPorts): Investigator {
  const skeptic = createRole(SKEPTIC, ports)
  return {
    async investigate(unit, context) {
      requireActor(context, SKEPTIC.actor)
      return skeptic.investigate(unit, context)
    },
  }
}

// Asked before the first read, so that a wrong binding costs nothing.
export function requireActor({ actor }: Pick<ExecutionContext, "actor">, kind: ActorKind): void {
  if (actor.kind !== kind) throw new OperationError(OperationErrorCode.Forbidden, `This needs a run of ${kind}, not of ${actor.kind}`)
}

async function decide(session: Session, progress: Progress): Promise<Termination> {
  const { seeds, retrieval, plan, pacing } = session
  if (seeds.length === 0) return "nothing_to_investigate"
  // Earlier attempts can have used up everything. No call is left then, but every Seed still gets its result.
  if (pacing.isSpent()) return "budget_exhausted"
  // The more Seeds share the context, the fewer candidates each one opens before the model chooses for itself.
  const opened = Math.min(5, Math.max(2, Math.round(15 / seeds.length)))
  for (const seed of seeds) await retrieval.search("initial", seed, [ownWords(session, seed)], opened)
  await session.topics?.search(seeds.map(seed => ownWords(session, seed)).join("\n"))
  await makePlan(session)
  for (const seed of seeds) {
    // An index that was not ready for the first search may be ready now.
    const again = retrieval.isSearched(seed) ? [] : [ownWords(session, seed)]
    const queries = [...again, ...(plan.get(seed)?.queries ?? [])]
    if (queries.length > 0) await retrieval.search("plan", seed, queries, opened)
  }
  try {
    const rejected = await judge(session, progress)
    if (rejected.size > 0) await repair(session, progress, rejected)
    return "answered"
  } catch (error) {
    return terminationOf(error)
  }
}

function ownWords({ evidence }: Session, seed: Key): string {
  const { subject, aspect, claim } = evidence.beliefOf(seed)!
  return `${subject}. ${aspect}. ${claim}`
}

const answerOf = ({ topics }: Session) => (topics ? FiledAnswer : Answer)

// The model sees the evidence of all Seeds at once and can cite for one what was opened for another. It saw the exact record,
// so this Seed only lacks a read of its own. Code makes it, because a repair for that alone costs a call and can lose what
// the answer rested on. For the same reason it reads the changed lines of a diff that an output cites only as a whole.
async function bindShown({ evidence, retrieval }: Session, { rounds }: Progress, origin: Origin, answer: Answer, seeds: Key[]): Promise<void> {
  const given = citationsIn(answer).filter(({ seed }) => seeds.includes(seed))
  for (const { seed, cited } of given) {
    await retrieval.openCited(origin, seed, cited.filter(key => evidence.isShown(key) || evidence.fragmentOf(key)), rounds)
  }
  await evidence.openChanges(given.flatMap(({ seed, outputs }) => outputs.map(cited => ({ seed, cited }))))
}

// Keeps what is valid in this answer and returns the rest.
function accept({ evidence, retrieval, role, topics }: Session, progress: Progress, answer: Answer, seeds: Key[]): Map<Key, Rejected> {
  const { settled, rejected } = checkAnswer(answer, seeds, evidence, retrieval.isSearched, role.actor, topics)
  for (const [seed, result] of settled) progress.settled.set(seed, result)
  for (const [seed, { problems, usable }] of rejected) {
    progress.failed.set(seed, `No valid result: ${problems.join("; ")}`)
    if (usable) progress.usable.set(seed, usable)
  }
  return rejected
}

async function judge(session: Session, progress: Progress): Promise<Map<Key, Rejected>> {
  try {
    const answer = await explore(session, session.seeds, progress, answerOf(session))
    await bindShown(session, progress, "answer", answer, session.seeds)
    return accept(session, progress, answer, session.seeds)
  } catch (error) {
    const problems = [unusableProblem(error)]
    return new Map(session.seeds.map(seed => [seed, { problems, entry: null, cited: [], usable: null }]))
  }
}

// One call that is shown only the Seeds without a valid result, their evidence and what was wrong. The others stay
// exactly as they were. What a rejected result cited without a read for its Seed is opened for it first.
async function repair(session: Session, progress: Progress, rejected: Map<Key, Rejected>): Promise<void> {
  const { retrieval } = session
  progress.repaired = Object.fromEntries([...rejected].map(([seed, { problems }]) => [seed, problems]))
  for (const [seed, { cited }] of rejected) {
    await retrieval.openCited("repair", seed, cited, progress.rounds)
  }
  const seeds = [...rejected.keys()]
  const request = repairRequest([...rejected].map(([seed, { problems, entry }]) => ({ seed, problems, entry })))
  const answer = await conclude(session, seeds, request, ModelPurpose.Repair, answerOf(session))
  await bindShown(session, progress, "repair", answer, seeds)
  accept(session, progress, answer, seeds)
}

function resultsOf({ evidence, seeds }: Session, { settled, failed }: Progress, termination: Termination): SeedResult[] {
  return evidence.seedKeys.map(seed => {
    const found = settled.get(seed)
    if (found) return found.result
    const ref = evidence.refOf(seed)!
    if (!seeds.includes(seed)) return unresolved(ref, "This exact revision does not exist.")
    return unresolved(ref, [ENDED[termination], failed.get(seed)].filter(Boolean).join(" "))
  })
}

// What the recorded result rests on or asks about. An unresolved one adopts nothing, whatever the model cited.
function adoptedBy(result: SeedResult): (BeliefRef | SourceRef)[] {
  if (result.status === SeedStatus.Unresolved) return []
  const bases = [result.basis, ...result.outputs.map(output => (output.type === OutputType.Inferred ? output.draft.basis : output.basis))]
  const targets = result.outputs.flatMap(output => (output.type === OutputType.Review && "ref" in output.intent.target ? [output.intent.target.ref] : []))
  return [...bases.flatMap(basis => [...(basis?.premise_refs ?? []), ...(basis?.source_refs ?? [])]), ...targets]
}

// What the Judgment itself does not hold: how each Seed's evidence was used, what limited it and why the run ended.
async function recordOutcome(session: Session, progress: Progress, termination: Termination, results: SeedResult[]) {
  const { context, evidence, retrieval, limitations, topics } = session
  const { rounds, limit, repaired, settled } = progress
  const seeds = evidence.seedKeys.map((key, index) => {
    const answer = settled.get(key)?.answer
    return {
      key,
      ref: evidence.refOf(key),
      status: results[index]!.status,
      comparison: answer?.comparison ?? null,
      rationale: answer?.rationale ?? null,
      rule: answer?.rule ?? null,
      dropped: settled.get(key)?.dropped ?? [],
      ...(topics && { ignoredTopics: settled.get(key)?.ignoredTopics ?? [] }),
      evidence: evidence.accountFor(key, adoptedBy(results[index]!), answer?.set_aside ?? []),
      limitations: retrieval.limitationsOf(key),
    }
  })
  const how = { termination, limit, rounds, repaired, limitations, remaining: context.allowance.remaining() }
  await tracedCall(context.trace, OUTCOME, how, async () => ({ seeds }))
}

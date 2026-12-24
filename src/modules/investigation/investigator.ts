import {
  beliefKey,
  type BeliefRef,
  type Investigator,
  ModelPurpose,
  OperationErrorCode,
  OutputType,
  type SeedResult,
  SeedStatus,
  type SourceRef,
} from "../../../contracts"
import { tracedCall } from "../trace"
import { type Answer, checkAnswer, type Rejected, type Settled, unresolved } from "./answer"
import type { Key } from "./evidence"
import { conclude, explore } from "./judge"
import type { Limit } from "./pacing"
import { makePlan } from "./plan"
import { repairRequest } from "./prompts"
import { codeOf, type InvestigatorPorts, isUnusable, openSession, type Session } from "./session"

export const OUTCOME = "investigation.outcome"

// How the run ended. "answered" says that the model answered, not that every Seed is covered.
export type Termination = "answered" | "nothing_to_investigate" | "budget_exhausted" | "refused" | "unusable_answer"

const ENDED: Record<Termination, string | null> = {
  answered: null,
  nothing_to_investigate: null,
  budget_exhausted: "The budget ran out before this Seed had a valid result.",
  refused: "The model refused to answer.",
  unusable_answer: "The model gave no usable answer, not even in the one repair.",
}

const REPAIR_OPENS = 10

type Progress = {
  settled: Map<Key, Settled>
  // Why a Seed has no valid result yet.
  failed: Map<Key, string>
  rounds: number
  limit: Limit | null
  repaired: Record<Key, string[]> | null
}

// M4. One run plans, retrieves, compares, validates, repairs at most once, records one Judgment and ends there. Runtime
// commits and publishes it. A Seed that could not be settled gets an explicit unresolved result. What a retry could
// fix, such as an outage or a deadline, rejects instead, because "no finding" would be false.
export function createInvestigator(ports: InvestigatorPorts): Investigator {
  return {
    async investigate(unit, context) {
      const session = await openSession(ports, unit, context)
      const progress: Progress = { settled: new Map(), failed: new Map(), rounds: 0, limit: null, repaired: null }
      const termination = await decide(session, progress)
      context.signal.throwIfAborted()
      const results = resultsOf(session, progress, termination)
      await recordOutcome(session, progress, termination, results)
      return (await context.trace.recordJudgment(unit, { results })).record
    },
  }
}

async function decide(session: Session, progress: Progress): Promise<Termination> {
  const { seeds, retrieval, plan, pacing } = session
  if (seeds.length === 0) return "nothing_to_investigate"
  // Earlier attempts can have used up everything. No call is left then, but every Seed still gets its result.
  if (pacing.isSpent()) return "budget_exhausted"
  // The more Seeds share the context, the fewer candidates each one opens before the model chooses for itself.
  const opened = Math.min(5, Math.max(2, Math.round(15 / seeds.length)))
  for (const seed of seeds) await retrieval.search("initial", seed, [ownWords(session, seed)], opened)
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
    const code = codeOf(error)
    if (code === OperationErrorCode.Refused) return "refused"
    if (code === OperationErrorCode.BudgetExhausted) return "budget_exhausted"
    if (isUnusable(code)) return "unusable_answer"
    throw error
  }
}

function ownWords({ evidence }: Session, seed: Key): string {
  const { subject, aspect, claim } = evidence.beliefOf(seed)!
  return `${subject}. ${aspect}. ${claim}`
}

// Keeps what is valid in this answer and returns the rest.
function accept({ evidence, retrieval }: Session, progress: Progress, answer: Answer, seeds: Key[]): Map<Key, Rejected> {
  const { settled, rejected } = checkAnswer(answer, seeds, evidence, retrieval.isSearched)
  for (const [seed, result] of settled) progress.settled.set(seed, result)
  for (const [seed, { problems }] of rejected) progress.failed.set(seed, `No valid result: ${problems.join("; ")}`)
  return rejected
}

async function judge(session: Session, progress: Progress): Promise<Map<Key, Rejected>> {
  try {
    return accept(session, progress, await explore(session, session.seeds, progress), session.seeds)
  } catch (error) {
    const code = codeOf(error)
    if (!isUnusable(code)) throw error
    const problem = code === OperationErrorCode.TruncatedOutput ? "the answer was cut off, so be shorter" : "the answer did not have the required form"
    return new Map(session.seeds.map(seed => [seed, { problems: [problem], entry: null, cited: [] }]))
  }
}

// One call that is shown only the Seeds without a valid result, their evidence and what was wrong. The others stay
// exactly as they were. What a rejected result cited without a read for its Seed is opened for it first.
async function repair(session: Session, progress: Progress, rejected: Map<Key, Rejected>): Promise<void> {
  const { evidence, retrieval } = session
  progress.repaired = Object.fromEntries([...rejected].map(([seed, { problems }]) => [seed, problems]))
  for (const [seed, { cited }] of rejected) {
    const opened = evidence.openedFor([seed])
    const unread = cited.filter(key => evidence.isKnown(key) && key !== seed && !opened.includes(key))
    if (unread.length > 0) await retrieval.openCited(seed, unread.slice(0, REPAIR_OPENS), progress.rounds)
  }
  const seeds = [...rejected.keys()]
  const request = repairRequest([...rejected].map(([seed, { problems, entry }]) => ({ seed, problems, entry })))
  accept(session, progress, await conclude(session, seeds, request, ModelPurpose.Repair), seeds)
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

const idOf = (ref: BeliefRef | SourceRef) => ("belief_id" in ref ? beliefKey(ref) : `${ref.source_id} ${ref.locator ?? ""}`)

// What the recorded result rests on or asks about. An unresolved one adopts nothing, whatever the model cited.
function adoptedBy(result: SeedResult): Set<string> {
  if (result.status === SeedStatus.Unresolved) return new Set()
  const bases = [result.basis, ...result.outputs.map(output => (output.type === OutputType.Inferred ? output.draft.basis : output.basis))]
  const targets = result.outputs.flatMap(output => (output.type === OutputType.Review && "ref" in output.intent.target ? [output.intent.target.ref] : []))
  return new Set([...bases.flatMap(basis => [...(basis?.premise_refs ?? []), ...(basis?.source_refs ?? [])]), ...targets].map(idOf))
}

// What the Judgment itself does not hold: how each Seed's evidence was used, what limited it and why the run ended.
async function recordOutcome(session: Session, progress: Progress, termination: Termination, results: SeedResult[]) {
  const { context, evidence, retrieval, limitations } = session
  const { rounds, limit, repaired, settled } = progress
  const seeds = evidence.seedKeys.map((key, index) => {
    const answer = settled.get(key)?.answer
    const adopted = adoptedBy(results[index]!)
    const setAside = new Map(answer?.set_aside.map(({ key, why }) => [key, why]))
    return {
      key,
      ref: evidence.refOf(key),
      status: results[index]!.status,
      comparison: answer?.comparison ?? null,
      rationale: answer?.rationale ?? null,
      rule: answer?.rule ?? null,
      dropped: settled.get(key)?.dropped ?? [],
      evidence: evidence.accountFor(key).map(({ opened, ...found }) => {
        if (adopted.has(idOf("belief" in found ? found.belief : found.source))) return { ...found, use: "adopted" }
        return { ...found, use: opened ? "omitted" : "not_opened", why: setAside.get(found.key) ?? null }
      }),
      limitations: retrieval.limitationsOf(key),
    }
  })
  const how = { termination, limit, rounds, repaired, limitations, remaining: context.allowance.remaining() }
  await tracedCall(context.trace, OUTCOME, how, async () => ({ seeds }))
}

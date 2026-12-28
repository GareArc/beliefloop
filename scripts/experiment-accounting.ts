// Where the tokens, the money and the failures of an investigation went, and how far a run went beyond its allowance.
// Phase and outcome are kept apart: what a call was for says nothing about how it ended.
import { CallOutcome, costOf, type ModelCall, Phase, type Price } from "./audit-investigation-units"
import { add, describe } from "./experiment-statistics"

// Every phase that can appear in a report, embeddings left out. They run locally and are not charged.
export const PHASES = [Phase.Planning, Phase.Exploration, Phase.Answer, Phase.Repair, Phase.Either, Phase.Unknown] as const
export type ChargedPhase = (typeof PHASES)[number]

export type Spent = { calls: number; input: number; cached: number; output: number; reasoning: number; cents: number; withoutUsage: number }
export function spentOn(calls: ModelCall[], price: Price): Spent {
  const usages = calls.flatMap(({ usage }) => usage ?? [])
  return {
    calls: calls.length, withoutUsage: calls.length - usages.length,
    input: add(usages.map(({ inputTokens }) => inputTokens)), cached: add(usages.map(({ cachedInputTokens }) => cachedInputTokens ?? 0)),
    output: add(usages.map(({ outputTokens }) => outputTokens)), reasoning: add(usages.map(({ reasoningTokens }) => reasoningTokens ?? 0)),
    cents: 100 * add(usages.map(usage => add(Object.values(costOf(usage, price) ?? {})))),
  }
}

// Each call lands in exactly one phase. If the parts do not add up to the whole, there is no report.
export function byPhase(calls: ModelCall[], price: Price): Record<ChargedPhase, Spent> {
  const charged = calls.filter(({ phase }) => phase !== Phase.Embedding)
  const parts = Object.fromEntries(PHASES.map(phase => [phase, spentOn(charged.filter(call => call.phase === phase), price)])) as Record<ChargedPhase, Spent>
  const whole = spentOn(charged, price)
  for (const field of Object.keys(whole) as (keyof Spent)[]) {
    const sum = add(Object.values(parts).map(part => part[field]))
    if (Math.abs(sum - whole[field]) > 1e-9 * Math.max(1, whole[field])) throw new Error(`The phases have ${sum} ${field} and the run has ${whole[field]}`)
  }
  return parts
}

// An answer to all Seeds takes all of them with it if it fails, and an answer to one Seed only that one.
const roleOf = ({ phase, isForOneSeed }: ModelCall) => (phase === Phase.Answer ? (isForOneSeed ? "answer to one Seed" : "joint answer") : phase)
export type Failure = { role: string; outcome: CallOutcome; hasUsage: boolean; seconds: number | null }
export const failuresIn = (calls: ModelCall[]): Failure[] =>
  calls.filter(({ phase, outcome }) => phase !== Phase.Embedding && outcome !== CallOutcome.Success).map(call => ({ role: roleOf(call), outcome: call.outcome, hasUsage: call.usage !== null, seconds: call.latencyMs === null ? null : call.latencyMs / 1000 }))

// The failures of a run in the order in which its calls started. It says where a run failed, never why.
export const NO_FAILURE = "no failed call"
export const REFUSED = "a call was refused"
export const pathOf = (failures: Failure[], refused: number) => [...failures.map(({ role, outcome }) => `${role}: ${outcome}`), ...(refused > 0 ? [REFUSED] : [])].join(", then ") || NO_FAILURE

// An allowance refuses a call only once it is used up, so the calls that it had let through can pass it. For at least one run.
export function overspend(used: number[], allowance: number) {
  const over = used.filter(amount => amount > allowance).map(amount => amount - allowance)
  return { ...describe(used)!, runs: used.length, over: over.length, meanOver: over.length === 0 ? 0 : add(over) / over.length, maxOver: Math.max(0, ...over), totalOver: add(over), total: add(used) }
}

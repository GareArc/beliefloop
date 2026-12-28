import type { ExecutionContext, ModelUsage } from "@beliefloop/contracts"

// Why exploration ended before the model ended it.
export type Limit = "calls" | "tokens" | "time" | "context" | "stalled"

// Characters per token of our requests before one was measured. Reported usage replaces it.
const CHARS_PER_TOKEN = 3.5
// What one answer costs in tokens, with the reasoning of the model, as measured on the default profile. Only for deciding
// whether another round fits.
const PLAN_ANSWER = { base: 600, perSeed: 200 }
const ROUND_ANSWER = { base: 1_000, perSeed: 200 }
const FINAL_ANSWER = { base: 1_000, perSeed: 1_500 }
// The final answer and its one repair.
const RESERVED_CALLS = 2
// Exploration may use this share of the attempt. A slow final answer still fits in the rest.
const EXPLORATION_SHARE = 0.5
// Far below the request size that a generation profile allows by default.
const MAX_CONTEXT_CHARS = 150_000

type Size = { chars: number; seeds: number }

// Decides before each call whether another step still leaves room for the final answer. The gateway enforces the hard
// limits; this keeps a run from spending everything on reading.
export function createPacing({ allowance, budget }: ExecutionContext, now: () => number) {
  const startedAt = now()
  let charsPerToken = CHARS_PER_TOKEN

  const input = ({ chars }: Size) => Math.ceil(chars / charsPerToken)
  const cost = (size: Size, answer: { base: number; perSeed: number }) => input(size) + answer.base + answer.perSeed * size.seeds

  function limitFor(next: number, reserve: number): Limit | null {
    const { tokens, modelCalls } = allowance.remaining()
    if (modelCalls <= RESERVED_CALLS) return "calls"
    if (now() - startedAt > budget.timeoutMs * EXPLORATION_SHARE) return "time"
    return tokens < next + reserve ? "tokens" : null
  }

  return {
    // Whether any call is left at all.
    isSpent: () => Object.values(allowance.remaining()).some(left => left === 0),
    measure(chars: number, usage: ModelUsage | null) {
      if (usage && usage.inputTokens > 0) charsPerToken = chars / usage.inputTokens
    },
    // Tokens are a soft limit that the last call may pass. Without a plan the judge sees only what the Seed's own words
    // found, so a plan is worth it as long as the final request itself still fits.
    limitBeforePlan: (plan: Size, final: Size) => limitFor(cost(plan, PLAN_ANSWER), input(final)),
    limitBeforeRound: (round: Size, final: Size) =>
      round.chars > MAX_CONTEXT_CHARS ? ("context" as const) : limitFor(cost(round, ROUND_ANSWER), cost(final, FINAL_ANSWER)),
  }
}
export type Pacing = ReturnType<typeof createPacing>

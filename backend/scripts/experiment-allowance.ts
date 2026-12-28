// The allowance of one group of Seeds in phase 0.6. Whatever a variant does for the group is charged to it and can be refused:
// exploration, every separate answer, retries and repairs. What several answers at once will probably take is held back when
// they start, so that they cannot all start on the same last token.
//
// It is a soft admission budget: it refuses the next call once it is used up and never stops one that has started. So a group can
// use more than its allowance, and equal allowances are no equal ceilings on what is spent.
import type { ModelUsage, RunAllowance } from "@beliefloop/contracts"

export const Counting = { Raw: "raw", Adjusted: "adjusted", Price: "price" } as const
export type Counting = (typeof Counting)[keyof typeof Counting]
// What one token counts. "price" follows the price list: one unit is an uncached input token, 0.15 USD for a million.
const WEIGHT: Record<Counting, { cached: number; uncached: number; output: number }> = {
  raw: { cached: 1, uncached: 1, output: 1 },
  adjusted: { cached: 1 / 50, uncached: 1, output: 1 },
  price: { cached: 1 / 50, uncached: 1, output: 4 },
}
export const USD_PER_UNIT = 0.15e-6

export type Budget = { why: string; tokens: number; calls: number; counts: Counting }
export const BUDGETS = {
  product: { why: "The limits of the product", tokens: 60_000, calls: 10, counts: Counting.Raw },
  adjusted: { why: "The limits of the product, with a cached token as a fiftieth", tokens: 60_000, calls: 10, counts: Counting.Adjusted },
  // What 95 of 100 groups of `together@product` cost at most in the first batch: 1.725 cents.
  money: { why: "The same economic allowance for every group, counted by price. Calls stop only a run that got out of hand", tokens: 115_000, calls: 24, counts: Counting.Price },
  calls: { why: "The same calls for every group. Tokens stop only a run that got out of hand", tokens: 400_000, calls: 10, counts: Counting.Raw },
  wide: { why: "Generous for everybody, and still bounded", tokens: 400_000, calls: 24, counts: Counting.Raw },
} satisfies Record<string, Budget>
export type BudgetName = keyof typeof BUDGETS

export const countedAs = (usage: ModelUsage, counts: Counting): number => {
  const cached = usage.cachedInputTokens ?? 0
  const weight = WEIGHT[counts]
  return Math.round(cached * weight.cached + (usage.inputTokens - cached) * weight.uncached + usage.outputTokens * weight.output)
}

// What an answer to one Seed usually takes, as `pacing.ts` assumes it.
const ANSWER = { base: 1_000, perSeed: 1_500 }
// A conversation that goes on is mostly in the cache of the vendor, and a part of it is not.
const REREAD = { raw: 1, adjusted: 0.05, price: 0.05 }

export type Used = { calls: number; tokens: number; refused: number; withoutUsage: number }
export function createGroupAllowance({ tokens: limit, calls: mostCalls, counts }: Budget, hard: RunAllowance) {
  const used: Used = { calls: 0, tokens: 0, refused: 0, withoutUsage: 0 }
  let held = 0
  const left = () => ({ tokens: Math.max(0, Math.min(limit - used.tokens - held, hard.remaining().tokens)), modelCalls: Math.max(0, Math.min(mostCalls - used.calls, hard.remaining().modelCalls)) })
  const allowanceFor = (estimate: number): RunAllowance => ({
    remaining: left,
    startCall() {
      const { tokens, modelCalls } = left()
      if (tokens === 0 || modelCalls === 0 || !hard.startCall()) {
        used.refused += 1
        return false
      }
      used.calls += 1
      held += estimate
      return true
    },
    recordUsage(usage) {
      hard.recordUsage(usage)
      held -= estimate
      if (usage) used.tokens += countedAs(usage, counts)
      else used.withoutUsage += 1
    },
  })
  return {
    used,
    whole: allowanceFor(0),
    // For one of several answers at the same time, which read `input` tokens again.
    shareFor: (input: number) => allowanceFor(Math.round(input * REREAD[counts] + (ANSWER.base + ANSWER.perSeed) * WEIGHT[counts].output)),
    // What the exploration has to leave besides what `pacing.ts` already reserves before each round: that round, one answer to
    // all Seeds and its repair, with every token as one. So a request for the results after the model said that it is done
    // needs nothing more: that word was the round.
    beyondPacing: ({ input, answers, seeds }: { input: number; answers: number; seeds: number }) => ({
      calls: answers - 1,
      tokens: Math.round(
        input * REREAD[counts] * (answers - 1) +
          (WEIGHT[counts].output - 1) * (ANSWER.base + ANSWER.perSeed * seeds) +
          (answers - 1) * ANSWER.base * WEIGHT[counts].output,
      ),
    }),
  }
}

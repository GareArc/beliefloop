import { z } from "zod"
import type { ModelUsage } from "@beliefloop/contracts"

const Usd = z.number().nonnegative()
// US dollars for a million tokens, as an Admin entered them. `cachedInput` is null if the provider asks no other price for
// what it takes from its cache.
export const ModelPrice = z.strictObject({ input: Usd, cachedInput: Usd.nullable(), output: Usd })
export type ModelPrice = z.infer<typeof ModelPrice>
// By the name of the model with its provider in front, as a call records it.
export const ModelPrices = z.record(z.string(), ModelPrice)
export type ModelPrices = z.infer<typeof ModelPrices>

const PRICED_TOKENS = 1_000_000
// Keeps the noise of binary fractions out of the record. No price is as exact as this.
const DECIMALS = 12

// What a call cost by this price, or undefined if that cannot be told. The number of cached tokens only matters if they have
// a price of their own, and then it is not guessed.
export function estimateCost(price: ModelPrice | null, usage: ModelUsage | null): number | undefined {
  if (!price || !usage) return undefined
  const { input, output, cachedInput } = price
  const cached = cachedInput === null || cachedInput === input ? 0 : usage.cachedInputTokens
  if (cached === null) return undefined
  const total = (usage.inputTokens - cached) * input + cached * (cachedInput ?? 0) + usage.outputTokens * output
  return Number((total / PRICED_TOKENS).toFixed(DECIMALS))
}

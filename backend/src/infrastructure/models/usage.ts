import { z } from "zod"
import { ModelUsage } from "@beliefloop/contracts"

const Count = z.int().nonnegative()
const VendorUsage = z.object({
  prompt_tokens: Count,
  completion_tokens: Count,
  total_tokens: Count.nullish(),
  prompt_cache_hit_tokens: Count.nullish(),
  prompt_tokens_details: z.object({ cached_tokens: Count.nullish() }).nullish(),
  completion_tokens_details: z.object({ reasoning_tokens: Count.nullish() }).nullish(),
})

// Reads the vendor's own counters, because the SDK turns a missing one into zero. Counters that do not add up are
// unknown usage.
export function normalizeUsage(raw: unknown): ModelUsage | null {
  const vendor = VendorUsage.safeParse(raw)
  if (!vendor.success) return null
  const { prompt_tokens, completion_tokens, total_tokens, ...details } = vendor.data
  const usage = ModelUsage.safeParse({
    inputTokens: prompt_tokens,
    cachedInputTokens: details.prompt_cache_hit_tokens ?? details.prompt_tokens_details?.cached_tokens ?? null,
    outputTokens: completion_tokens,
    reasoningTokens: details.completion_tokens_details?.reasoning_tokens ?? null,
    totalTokens: total_tokens ?? prompt_tokens + completion_tokens,
  })
  return usage.success ? usage.data : null
}

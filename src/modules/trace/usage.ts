import { type Id, type ModelCharge, type ModelUsage, type RunUsage, type TraceEvent, TraceEventName } from "../../../contracts"
import { dataOf } from "./links"

const sum = (counts: number[]) => counts.reduce((total, count) => total + count, 0)

// One unknown part makes the total unknown.
function sumKnown(counts: (number | null)[]): number | null {
  const known = counts.filter(count => count !== null)
  return known.length === counts.length ? sum(known) : null
}

function total(usages: (ModelUsage | null)[]): ModelUsage | null {
  const known = usages.filter(usage => usage !== null)
  if (known.length < usages.length) return null
  return {
    inputTokens: sum(known.map(usage => usage.inputTokens)),
    cachedInputTokens: sumKnown(known.map(usage => usage.cachedInputTokens)),
    outputTokens: sum(known.map(usage => usage.outputTokens)),
    reasoningTokens: sumKnown(known.map(usage => usage.reasoningTokens)),
    totalTokens: sum(known.map(usage => usage.totalTokens)),
  }
}

// A call whose end was recorded twice, for example after an uncertain write, is still one call.
export function usageOf(runId: Id, events: TraceEvent[]): RunUsage[] {
  const charges = new Map<Id, ModelCharge>()
  for (const { callId, model } of dataOf(events, TraceEventName.CallEnded)) {
    if (model && !charges.has(callId)) charges.set(callId, model)
  }
  return [...Map.groupBy(charges.values(), ({ model }) => model)].map(([model, calls]) => {
    const estimatedCost = sumKnown(calls.map(call => call.estimatedCost ?? null))
    return {
      runId,
      model,
      calls: calls.length,
      usage: total(calls.map(({ usage }) => usage)),
      ...(estimatedCost !== null && { estimatedCost }),
    }
  })
}

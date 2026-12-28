import type { Id, ModelPurpose, ModelUsage, RunUsage, TraceEvent } from "@beliefloop/contracts"
import { joinCalls, type RecordedCall } from "./calls"

// `known` adds up what was reported. `unknownCalls` says how many calls reported nothing, so a gap never looks like zero.
export type UsageCounter = { known: number; unknownCalls: number }

const sum = (counts: number[]) => counts.reduce((total, count) => total + count, 0)

export function count(reported: (number | null | undefined)[]): UsageCounter {
  const known = reported.filter(value => value !== null && value !== undefined)
  return { known: sum(known), unknownCalls: reported.length - known.length }
}

export const countTokens = (usages: (ModelUsage | null | undefined)[]): Record<keyof ModelUsage, UsageCounter> => ({
  inputTokens: count(usages.map(usage => usage?.inputTokens)),
  cachedInputTokens: count(usages.map(usage => usage?.cachedInputTokens)),
  outputTokens: count(usages.map(usage => usage?.outputTokens)),
  reasoningTokens: count(usages.map(usage => usage?.reasoningTokens)),
  totalTokens: count(usages.map(usage => usage?.totalTokens)),
})

const complete = ({ known, unknownCalls }: UsageCounter) => (unknownCalls === 0 ? known : null)

function totalOf(usages: (ModelUsage | null)[]): ModelUsage | null {
  if (usages.includes(null)) return null
  const tokens = countTokens(usages)
  return {
    inputTokens: tokens.inputTokens.known,
    cachedInputTokens: complete(tokens.cachedInputTokens),
    outputTokens: tokens.outputTokens.known,
    reasoningTokens: complete(tokens.reasoningTokens),
    totalTokens: tokens.totalTokens.known,
  }
}

export function usageOf(runId: Id, events: TraceEvent[]): RunUsage[] {
  const charges = joinCalls(events).flatMap(({ end }) => end?.data.model ?? [])
  return [...Map.groupBy(charges, ({ model }) => model)].map(([model, calls]) => {
    const estimatedCost = complete(count(calls.map(call => call.estimatedCost)))
    return {
      runId,
      model,
      calls: calls.length,
      usage: totalOf(calls.map(({ usage }) => usage)),
      ...(estimatedCost !== null && { estimatedCost }),
    }
  })
}

export type UsageLine = {
  // The model that ran, or the one that was asked for if no end says which ran.
  model: string
  // Null if the start of the call was lost. Its purpose is then unknown too.
  operation: string | null
  // Null if nobody stated it.
  purpose: ModelPurpose | null
  calls: number
  failed: number
  unfinished: number
  retries: UsageCounter
  tokens: Record<keyof ModelUsage, UsageCounter>
  // Left out if no call has an estimate.
  estimatedCost?: UsageCounter
}

// Splits the model calls of recorded events by model, operation and purpose, in a fixed order. Pass the events of one run
// or of a whole resolution. A call counts once, however many Tickets or Beliefs lead to it. Where everything is known, the
// lines of a run add up to its `usage`.
export function breakDownUsage(events: TraceEvent[]): UsageLine[] {
  const groups = new Map<string, { line: Pick<UsageLine, "model" | "operation" | "purpose">; calls: RecordedCall[] }>()
  for (const call of joinCalls(events)) {
    const started = call.start?.data
    const model = call.end?.data.model?.model ?? started?.model?.model
    if (model === undefined) continue
    const line = { model, operation: started?.operation ?? null, purpose: started?.model?.purpose ?? null }
    const key = JSON.stringify(Object.values(line))
    const group = groups.get(key) ?? { line, calls: [] }
    groups.set(key, group)
    group.calls.push(call)
  }
  return [...groups]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, { line, calls }]) => {
      const charges = calls.map(({ end }) => end?.data.model)
      const attempts = calls.map(({ start }) => start?.data.model?.attempt)
      const estimatedCost = count(charges.map(charge => charge?.estimatedCost))
      return {
        ...line,
        calls: calls.length,
        failed: calls.filter(({ end }) => end?.data.failure).length,
        unfinished: calls.filter(({ end }) => !end).length,
        retries: count(attempts.map(attempt => attempt && Number(attempt > 1))),
        tokens: countTokens(charges.map(charge => charge?.usage)),
        ...(estimatedCost.unknownCalls < calls.length && { estimatedCost }),
      }
    })
}

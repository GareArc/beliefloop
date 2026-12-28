import type { CanonicalReader, Id, LifecycleManager, ModelGateway, TraceEvent } from "@beliefloop/contracts"
import { createIngestion, type IngestionPorts } from "../src/modules/ingestion"
import { createTraceRecorder, type TraceStore } from "../src/modules/trace"
import { createRunner } from "../src/runtime/runner"
import { systemClock } from "../src/shared/clock"
import type { ScriptedStep } from "./doubles/model"
import { ScriptedModel } from "./doubles/model"

export type Lifecycle = LifecycleManager & CanonicalReader

// The real Ingestion module, Runner and trace recorder over the given Lifecycle, store and model.
export function ingestionHarness(
  { lifecycle, gateway, store }: { lifecycle: Lifecycle; gateway: ModelGateway; store: TraceStore },
  overrides: Partial<IngestionPorts> = {},
) {
  const runner = createRunner({
    clock: systemClock,
    log: () => {},
    graceMs: 1_000,
    recorderOf: run => createTraceRecorder({ store }, run),
  })
  const ingestion = createIngestion({ lifecycle, gateway, runner, retryDelayMs: 0, ...overrides })
  async function eventsOf(operationId: Id): Promise<TraceEvent[]> {
    const runs = await store.runsOf(operationId)
    const events = await Promise.all(runs.map(async runId => (await store.findRun(runId))?.events ?? []))
    return events.flat()
  }
  return { ingestion, eventsOf }
}

// The operations of the calls that a run recorded, in order, such as `model.generate` and `lifecycle.commit`.
export const operationsIn = (events: TraceEvent[]) =>
  events.flatMap(({ name, data }) => (name === "call.started" ? [(data as { operation: string }).operation] : []))

const USAGE = { inputTokens: 120, cachedInputTokens: null, outputTokens: 40, reasoningTokens: null, totalTokens: 160 }

// SIMULATED. One extracted Belief as the model would answer it. A test writes it; it is not cognition.
export function extracted(overrides: Record<string, unknown> = {}) {
  return {
    subject: "Widget export",
    aspect: "File format",
    claim: "Exports are written as CSV",
    scope: "docs/export.md at v1, the captured section only. Other formats are unknown.",
    kind: "asserted",
    confidence: "high",
    evidence: [{ lines: "L1", quote: "Exports are written as CSV." }],
    reason: "The line states the format",
    ...overrides,
  }
}

export const answer = (...beliefs: object[]): ScriptedStep => ({ output: { beliefs }, usage: USAGE })

// SIMULATED. A repair answer for grounding problems: the corrected Belief, or null to withdraw it, by its number.
export const corrected = (...entries: [number, object | null][]): ScriptedStep => ({
  output: { corrections: entries.map(([belief, replacement]) => ({ belief, replacement })) },
  usage: USAGE,
})

// SIMULATED. Sends each request to the scripted model whose marker its first message contains, so that concurrent
// deliveries get their own scripts whatever order they call in.
export function routedModel(routes: Record<string, ScriptedStep[]>): ModelGateway {
  const models = Object.entries(routes).map(([marker, steps]) => [marker, new ScriptedModel(steps)] as const)
  return {
    generate(request, context) {
      const first = request.messages[0]
      const text = first?.role === "user" ? first.content : ""
      const found = models.find(([marker]) => text.includes(marker))
      if (!found) throw new Error("No scripted model for this request")
      return found[1].generate(request, context)
    },
  }
}

// One sanitized line per recorded diagnostic run: what was found, what was decided, what it cost. No model, no database.
//   bun scripts/diagnose-summary.ts <run.json>...         Prints JSON
import { basename } from "node:path"
import { type TraceEvent, TraceEventName } from "../contracts"
import { chainOf } from "../evals/investigator/diagnostics/chains"
import { materialOf } from "../evals/investigator/diagnostics/material"
import { reconstruct } from "../evals/investigator/diagnostics/trace"
import { CorpusIndex, loadLabels, type RunRecord, scoreRun } from "../evals/investigator/evaluation"

// Generation only. The local embedding model reports no tokens.
function usageOf(events: TraceEvent[], ms: number) {
  const each = events.flatMap(({ name, data }) => (name === TraceEventName.CallEnded ? ((data as any).model?.usage ?? []) : []))
  const sum = (field: string) => each.reduce((total, usage) => total + (usage[field] ?? 0), 0)
  return { calls: each.length, input: sum("inputTokens"), cached: sum("cachedInputTokens"), output: sum("outputTokens"), reasoning: sum("reasoningTokens"), total: sum("totalTokens"), ms }
}

const labels = await loadLabels()
const lines = []
for (const path of Bun.argv.slice(2)) {
  const record = (await Bun.file(path).json()) as RunRecord & { experiment: string; injected: number; commit: string }
  const { whole } = await materialOf(record.experiment.split("/")[0]!)
  const index = new CorpusIndex(whole, record.refs)
  const [unit] = record.units
  const chain = chainOf(record.scenario)
  const found = chain && reconstruct(record, whole, chain)
  const judged = unit!.events.find(({ name }) => name === TraceEventName.JudgmentRecorded)?.data as { judgment?: { results: any[] }; results?: any[] } | undefined
  const results = judged?.judgment?.results ?? judged?.results ?? []
  let score = null
  try {
    score = scoreRun(record, whole, labels).expectations.map(({ topic, expected, outcome, notes }) => ({ topic, expected, outcome, notes }))
  } catch {} // Diagnostic scenarios have no labels.
  const stage = (name: string) => found && { retrieved: found.stages[name]?.retrieved, opened: found.stages[name]?.opened?.by ?? null, visible: found.stages[name]?.firstVisible ?? null }
  lines.push({
    file: basename(path), experiment: record.experiment, repeat: record.repeat + 1, commit: record.commit, injected: record.injected, error: unit!.error,
    runId: found?.run.runId ?? null,
    link: chain && stage(chain.link), rule: chain && stage(chain.rule),
    hops: found?.hopQueries.filter(({ origin }) => origin === "agent").map(({ input }) => input) ?? null,
    rounds: found?.outcome?.rounds ?? null, stop: found?.outcome?.limit ?? null, repaired: found?.outcome?.repaired ?? null,
    results: results.map((result: any) => ({
      seed: index.nameOf(result.seed), status: result.status, comparison: found && found.focal === index.nameOf(result.seed) ? found.outcome?.comparison : undefined,
      outputs: result.outputs.map((output: any) => ({
        type: output.type, claim: output.draft?.claim, confidence: output.draft?.confidence, question: output.intent?.question ?? undefined, reason: output.intent?.reason ?? undefined, delivery: output.intent?.delivery,
        premises: ((output.basis ?? output.draft?.basis)?.premise_refs ?? []).map((ref: any) => index.nameOf(ref)),
      })),
    })),
    aside: found?.outcome?.evidence?.filter(({ why }: any) => why).map(({ name, why }: any) => ({ name, why })) ?? null,
    rationale: found?.outcome?.rationale ?? null, unknown: found?.proposals.at(-1)?.entry.unknown ?? null,
    lost: found?.proposals.filter(({ entry }: any) => entry.inferences?.length || entry.questions?.length).map(({ call, entry }: any) => ({ call, comparison: entry.comparison, claims: (entry.inferences ?? []).map((each: any) => ({ claim: each.claim, ask: each.ask?.question ?? null })), questions: entry.questions })) ?? null,
    score, usage: usageOf(unit!.events, unit!.ms), moved: record.moved,
  })
}
console.log(JSON.stringify(lines, null, 1))

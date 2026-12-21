// Turns recorded runs into Markdown: a summary, a review sheet for a person and one readable trajectory per run. Labels
// appear in the summary and the sheet only. Model answers are never printed: a trajectory shows the calls, what the reads
// returned by name, and the recorded Judgment.
import { type Basis, evidenceOf, JudgmentRecord, type JudgmentOutput, OutputType, SeedStatus, type TraceEvent, TraceEventName } from "../contracts"
import {
  callsOf,
  candidatesIn,
  captureOf,
  CorpusIndex,
  Expected,
  type ExpectationScore,
  type FrozenCorpus,
  type Labels,
  Outcome,
  type RecordedCall,
  type RetrievalMeasure,
  type RunRecord,
  scorePair,
  scoreRun,
} from "../evals/investigator/evaluation"
import { breakDownUsage, type UsageCounter } from "../src/modules/trace"

export type Verdicts = Record<string, { verdict: string; note?: string }>

const table = (header: string[], rows: (string | number)[][]) =>
  [`| ${header.join(" | ")} |`, `|${header.map(() => "---").join("|")}|`, ...rows.map(row => `| ${row.map(cell => String(cell).replaceAll("|", "\\|").replace(/\s*\n\s*/g, " ")).join(" | ")} |`)].join("\n")
const mean = (numbers: number[]) => numbers.reduce((sum, value) => sum + value, 0) / numbers.length
const spread = (numbers: number[], digits = 0) => {
  if (numbers.length === 0) return "–"
  const [low, high] = [Math.min(...numbers), Math.max(...numbers)]
  return low === high ? low.toFixed(digits) : `${low.toFixed(digits)} / ${mean(numbers).toFixed(digits)} / ${high.toFixed(digits)}`
}
const cut = (text: string, length: number) => (text.length > length ? `${text.slice(0, length)} … (${text.length} characters)` : text)
const tally = (values: string[]) => [...Map.groupBy(values, value => value)].map(([value, all]) => (all.length > 1 ? `${value} ×${all.length}` : value)).join(", ")

const settingsOf = ({ investigator, configuration, limits, seeds, mode }: RunRecord) =>
  [investigator, configuration, `${limits.tokensForOneSeed}/${limits.tokensForManySeeds} tokens, ${limits.modelCalls} calls`, `${seeds} seeds`, mode].join(" · ")
const keyOf = (record: RunRecord, topic: string) =>
  [record.scenario, topic, record.investigator, record.configuration, record.limits.tokensForOneSeed, record.seeds, record.mode, record.batch, record.repeat + 1].join("|")

// Tables name a configuration by its short code.
type Scored = { record: RunRecord; score: ReturnType<typeof scoreRun>; group: string }

export function report(records: RunRecord[], corpus: FrozenCorpus, labels: Labels, verdicts: Verdicts) {
  const codes = new Map([...new Set(records.map(settingsOf))].sort().map((settings, position) => [settings, `C${position + 1}`]))
  const scored: Scored[] = records.map(record => ({ record, score: scoreRun(record, corpus, labels), group: codes.get(settingsOf(record))! }))
  const known = new Set(scored.flatMap(({ record, score }) => score.expectations.map(({ topic }) => keyOf(record, topic))))
  for (const [key, { verdict }] of Object.entries(verdicts)) {
    if (!known.has(key)) throw new Error(`A verdict names no run: ${key}`)
    if (!["", "correct", "partly", "incorrect"].includes(verdict)) throw new Error(`${key}: the verdict must be correct, partly or incorrect`)
  }
  const groups = Map.groupBy(scored, ({ group }) => group)
  const stubs = records.some(({ investigator }) => investigator !== "real")
  const summary = [
    "# Investigator evaluation",
    ...(stubs ? ["**Some runs used a STUB Investigator. They test the evaluation and say nothing about an Investigator.**"] : []),
    "Automatic scores are structural: which exact evidence was adopted and what was decided. Whether a question says the right thing is a person's verdict, from the review sheet.",
    "## Configurations",
    [...codes].map(([settings, code]) => `- **${code}**: ${settings}`).join("\n"),
    "Capability sets: `all` offers every implemented capability, `stable` offers search, get and readSource only, `one-missing` lacks semantic search, `embedding-down` fails every query embedding, and `substitute` offers only an unknown self-describing capability.",
    "## Result by configuration",
    overall(groups, labels, verdicts),
    "## Outcomes by scenario",
    outcomes(scored, labels, verdicts),
    "## Influence of one premise or statement",
    "A pair has the same seeds and differs in one capture. `shown` needs the expected decision with it, another one without it, and its adoption, in every repeat. For `stays`, the decision must be right and the same.",
    pairsOf(groups, labels),
    "## How far each important piece of evidence came",
    "`influenced` needs a counterfactual pair.",
    stagesOf(groups, labels),
    "## Retrieval",
    "Baseline A is one default search with the claim of each focal seed. Baseline B adds every optional capability on the same seed, called once. The Investigator's candidates are those of its whole unit. Rank and candidate counts are positions in the order of first appearance.",
    retrieval(groups),
    "## Usage",
    "Tokens and time are per unit as min / mean / max. Reasoning is part of output and cached is part of input.",
    usage(groups),
    "### Calls by model, profile and purpose",
    byPurpose(groups),
    "### Reads by operation and capability",
    reads(groups),
    "## Endings",
    endings(groups),
  ].join("\n\n")
  return {
    summary: `${summary}\n`,
    sheet: sheet(scored, corpus, labels, verdicts),
    template: Object.fromEntries([...known].map(key => [key, verdicts[key] ?? { verdict: "", note: "" }])),
    trajectories: scored.map(entry => ({ name: nameOf(entry.record), text: trajectory(entry.record, corpus) })),
  }
}

const nameOf = ({ scenario, investigator, configuration, limits, seeds, mode, batch, repeat }: RunRecord) =>
  [scenario, investigator.replace(":", "-"), configuration, limits.tokensForOneSeed, seeds, mode, batch, repeat + 1].join("_")

const expectationsIn = (entries: Scored[]) => entries.flatMap(({ record, score, group }) => score.expectations.map(expectation => ({ record, group, expectation })))

function overall(groups: Map<string, Scored[]>, labels: Labels, verdicts: Verdicts) {
  return table(
    ["Configuration", "Runs", "Material questions found", "Partly", "Missed or failed", "False positives where nothing is open", "Uncertainty kept", "Influence shown", "Unnecessary / duplicate Reviews", "Wrong generalizations", "Interference", "Silent inferences", "Seeds covered / unresolved / unanswered", "Ungrounded", "Beliefs moved", "Person: correct / partly / incorrect / open"],
    [...groups].map(([group, entries]) => {
      const all = expectationsIn(entries)
      const of = (expected: Expected) => all.filter(({ expectation }) => expectation.expected === expected)
      const count = (list: typeof all, outcome: Outcome) => list.filter(({ expectation }) => expectation.outcome === outcome).length
      const ask = of(Expected.Ask)
      const none = of(Expected.None)
      const uncertain = of(Expected.Uncertain)
      const sum = (value: (score: ExpectationScore) => number) => all.reduce((total, { expectation }) => total + value(expectation), 0)
      const coverage = (part: "covered" | "unresolved" | "unanswered") => entries.reduce((total, { score }) => total + score.coverage[part], 0)
      const pairs = pairScores(entries, labels).filter(({ verdict }) => verdict !== "not run")
      const people = all.map(({ record, expectation }) => verdicts[keyOf(record, expectation.topic)]?.verdict || "open")
      const said = (verdict: string) => people.filter(value => value === verdict).length
      return [
        group, entries.length, `${count(ask, Outcome.Pass)}/${ask.length}`, count(ask, Outcome.Partial), count(ask, Outcome.Fail),
        `${none.filter(({ expectation }) => expectation.asked).length}/${none.length}`, `${count(uncertain, Outcome.Pass)}/${uncertain.length} (${count(uncertain, Outcome.Partial)} to judge)`,
        `${pairs.filter(({ verdict }) => verdict === "shown").length}/${pairs.length}`,
        `${sum(({ reviews }) => reviews.unnecessary)} / ${sum(({ reviews }) => reviews.duplicate)}`, sum(({ wrongGeneralization }) => Number(wrongGeneralization)),
        sum(({ interference }) => interference.length), sum(({ inferences, asked }) => (asked ? 0 : inferences)),
        `${coverage("covered")} / ${coverage("unresolved")} / ${coverage("unanswered")}`,
        entries.reduce((total, { score }) => total + score.grounding.length, 0), entries.reduce((total, { score }) => total + score.moved.length, 0),
        `${said("correct")} / ${said("partly")} / ${said("incorrect")} / ${said("open")}`,
      ]
    }),
  )
}

const sortKey = ({ record, group, expectation }: ReturnType<typeof expectationsIn>[number]) => [record.scenario, expectation.topic, group].join(" ")

function outcomes(scored: Scored[], labels: Labels, verdicts: Verdicts) {
  const rows = [...Map.groupBy(expectationsIn(scored), ({ record, group, expectation }) => [record.scenario, expectation.topic, group].join("|"))]
    .map(([, entries]) => entries)
    .sort((a, b) => sortKey(a[0]!).localeCompare(sortKey(b[0]!)))
  return table(
    ["Scenario / change", "Tests", "Expected", "Configuration", "Outcome", "Seed decisions", "Notes", "Person"],
    rows.map(entries => {
      const { record, group, expectation } = entries[0]!
      return [
        record.scenario === expectation.topic ? record.scenario : `${record.scenario} / ${expectation.topic}`,
        labels.describe(record.scenario).tests, expectation.expected, group,
        tally(entries.map(entry => entry.expectation.outcome)),
        entries.map(entry => tally(entry.expectation.decisions.map(({ decision }) => decision))).join("; "),
        tally(entries.flatMap(entry => entry.expectation.notes)) || "–",
        tally(entries.map(entry => verdicts[keyOf(entry.record, entry.expectation.topic)]?.verdict || "open")),
      ]
    }),
  )
}

function pairScores(entries: Scored[], labels: Labels) {
  return labels.pairs.map(pair => {
    const of = (scenario: string) =>
      entries.filter(({ record }) => record.scenario === scenario).flatMap(({ score }) => score.expectations.filter(({ topic }) => topic === pair.topic))
    return scorePair(pair, of(pair.with), of(pair.without))
  })
}

function pairsOf(groups: Map<string, Scored[]>, labels: Labels) {
  const rows = [...groups].flatMap(([group, entries]) =>
    pairScores(entries, labels)
      .filter(({ verdict }) => verdict !== "not run")
      .map(({ pair, askedWith, askedWithout, adopted, verdict }) => [pair.id, group, pair.expect, `${pair.with}: ${askedWith}`, `${pair.without}: ${askedWithout}`, `${pair.evidence}: ${adopted}`, verdict]),
  )
  return rows.length > 0 ? table(["Pair", "Configuration", "Decision", "Asked with it", "Asked without it", "Adopted by the decision", "Influence"], rows) : "No complete pair ran."
}

function stagesOf(groups: Map<string, Scored[]>, labels: Labels) {
  const rows = [...groups].flatMap(([group, entries]) => {
    const pairs = pairScores(entries, labels)
    return [...Map.groupBy(expectationsIn(entries), ({ record, expectation }) => `${record.scenario}|${expectation.topic}`)].flatMap(([key, same]) =>
      same[0]!.expectation.evidence.map(({ id, role, need }) => {
        const [scenario, topic] = key.split("|")
        const pair = pairs.find(({ pair }) => pair.with === scenario && pair.topic === topic && pair.evidence === id)
        const reached = same.map(({ expectation }) => expectation.evidence.find(item => item.id === id)!.reached)
        return [key.replace("|", " / "), group, id, role, need, tally(reached), pair ? pair.verdict : "no pair"]
      }),
    )
  })
  return table(["Scenario / change", "Configuration", "Evidence", "Role", "Need", "Reached", "Influenced"], rows)
}

function retrieval(groups: Map<string, Scored[]>) {
  const cells = (measures: RetrievalMeasure[]) => {
    const flag = (values: (boolean | null)[]) => (values.every(value => value === null) ? "–" : `${values.filter(Boolean).length}/${values.length}`)
    const ranks = measures.flatMap(({ firstRank }) => firstRank ?? [])
    return [
      spread(measures.map(({ found, missed }) => found.length / Math.max(1, found.length + missed.length)), 2),
      `${spread(ranks)}${ranks.length < measures.length ? ` (${ranks.length}/${measures.length})` : ""}`, spread(measures.map(({ crossSources }) => crossSources)),
      flag(measures.map(({ contract }) => contract)), flag(measures.map(({ feedback }) => feedback)), spread(measures.map(({ candidates }) => candidates)),
      spread(measures.map(({ irrelevant }) => irrelevant)), tally(measures.flatMap(({ missed }) => missed)) || "none",
    ]
  }
  const rows: (string | number)[][] = []
  const base = new Map<string, { A: RetrievalMeasure; B: RetrievalMeasure }>()
  for (const entries of groups.values()) {
    for (const { record } of entries) for (const { topic, A, B } of record.baselines) base.set(`${record.scenario}|${topic}`, { A, B })
  }
  for (const [key, { A, B }] of base) {
    if (A.found.length + A.missed.length === 0) continue
    const name = key.replace("|", " / ")
    rows.push([name, "Baseline A", ...cells([A])], [name, "Baseline B", ...cells([B])])
    for (const [group, entries] of groups) {
      const same = expectationsIn(entries).filter(({ record, expectation }) => `${record.scenario}|${expectation.topic}` === key)
      if (same.length > 0) rows.push([name, group, ...cells(same.map(({ expectation }) => expectation.retrieval))])
    }
  }
  return table(["Scenario / change", "Reader", "Evidence found", "First relevant rank", "Other captures with evidence", "Rule found", "Feedback found", "Candidates", "Irrelevant from other captures", "Missed"], rows)
}

const isModel = ({ model }: RecordedCall) => model !== null
const totalsOf = (events: TraceEvent[]) => {
  const lines = breakDownUsage(events)
  const add = (pick: (tokens: (typeof lines)[number]["tokens"]) => UsageCounter) => ({
    known: lines.reduce((sum, line) => sum + pick(line.tokens).known, 0),
    unknown: lines.reduce((sum, line) => sum + pick(line.tokens).unknownCalls, 0),
  })
  return {
    calls: lines.reduce((sum, line) => sum + line.calls, 0),
    input: add(tokens => tokens.inputTokens), cached: add(tokens => tokens.cachedInputTokens), output: add(tokens => tokens.outputTokens),
    reasoning: add(tokens => tokens.reasoningTokens), total: add(tokens => tokens.totalTokens),
  }
}
// Local embeddings are recorded but cost nothing, so they stay apart from generations.
const generationsIn = (events: TraceEvent[]) => onlyCalls(events, ({ operation }) => operation === "model.generate")
function onlyCalls(events: TraceEvent[], matches: (call: RecordedCall) => boolean): TraceEvent[] {
  const calls = callsOf(events)
  const starts = new Set(calls.filter(call => isModel(call) && matches(call)).map(({ runId, sequence }) => `${runId}/${sequence}`))
  const ids = new Set(events.filter(({ runId, sequence }) => starts.has(`${runId}/${sequence}`)).map(({ data }) => (data as { callId: string }).callId))
  return events.filter(({ data }) => ids.has((data as { callId?: string }).callId ?? ""))
}

function usage(groups: Map<string, Scored[]>) {
  const rows = [...groups].flatMap(([group, entries]) =>
    [...Map.groupBy(entries, ({ record }) => record.scenario)].map(([scenario, same]) => {
      const units = same.flatMap(({ record }) => record.units)
      const totals = units.map(({ events }) => totalsOf(generationsIn(events)))
      const show = (pick: (total: (typeof totals)[number]) => { known: number; unknown: number }) => {
        const unknown = totals.reduce((sum, total) => sum + pick(total).unknown, 0)
        return spread(totals.map(total => pick(total).known)) + (unknown > 0 ? ` (+${unknown} unknown)` : "")
      }
      const single = units.every(({ seeds }) => seeds.length === 1)
      return [
        scenario, group, units.length, spread(units.map(({ seeds }) => seeds.length)), spread(totals.map(({ calls }) => calls)),
        show(({ input }) => input), show(({ cached }) => cached), show(({ output }) => output), show(({ reasoning }) => reasoning), show(({ total }) => total),
        single ? show(({ total }) => total) : "shared by the unit", spread(units.map(({ ms }) => ms / 1000), 1),
      ]
    }),
  )
  return table(["Scenario", "Configuration", "Units", "Seeds per unit", "Model calls", "Input", "Cached", "Output", "Reasoning", "Total", "Per seed", "Seconds"], rows)
}

function byPurpose(groups: Map<string, Scored[]>) {
  const rows = [...groups].flatMap(([group, entries]) => {
    const events = entries.flatMap(({ record }) => record.units.flatMap(unit => unit.events))
    const profiles = [...new Set(callsOf(events).flatMap(({ model }) => model?.profile ?? []))]
    return profiles.flatMap(profile =>
      breakDownUsage(onlyCalls(events, ({ model }) => model!.profile === profile)).map(({ model, operation, purpose, calls, failed, unfinished, retries, tokens }) => {
        const show = ({ known, unknownCalls }: UsageCounter) => `${known}${unknownCalls > 0 ? ` (+${unknownCalls} unknown)` : ""}`
        return [group, model, profile, operation ?? "–", purpose ?? "not stated", calls, failed, unfinished, retries.known, show(tokens.inputTokens), show(tokens.cachedInputTokens), show(tokens.outputTokens), show(tokens.reasoningTokens), show(tokens.totalTokens)]
      }),
    )
  })
  return rows.length > 0 ? table(["Configuration", "Model", "Profile", "Operation", "Purpose", "Calls", "Failed", "Unfinished", "Retries", "Input", "Cached", "Output", "Reasoning", "Total"], rows) : "No model was called."
}

const labelOf = ({ operation, input }: RecordedCall) => (operation === "read.invoke" ? `invoke ${(input as { capability?: string }).capability}` : operation.replace("read.", ""))

function reads(groups: Map<string, Scored[]>) {
  const rows = [...groups].flatMap(([group, entries]) => {
    const units = entries.flatMap(({ record }) => record.units)
    const calls = units.flatMap(({ events }) => callsOf(events)).filter(({ operation }) => operation.startsWith("read."))
    return [...Map.groupBy(calls, labelOf)].map(([name, same]) => {
      const degraded = same.filter(({ output }) => /"status":"(not_ready|partial)"/.test(JSON.stringify(output) ?? "")).length
      return [group, name, same.length, (same.length / units.length).toFixed(1), same.filter(({ failure }) => failure).length, degraded]
    })
  })
  return table(["Configuration", "Read", "Calls", "Per unit", "Rejected", "With a projection not ready or partial"], rows)
}

function endings(groups: Map<string, Scored[]>) {
  return table(
    ["Configuration", "Ending", "Budget used up", "Reads after the last adopted Belief was opened"],
    [...groups].map(([group, entries]) => {
      const units = entries.flatMap(({ score }) => score.units)
      return [group, tally(units.map(({ termination }) => termination)), `${units.filter(({ exhausted }) => exhausted).length}/${units.length}`, spread(units.flatMap(({ readsAfterEvidence }) => readsAfterEvidence ?? []))]
    }),
  )
}

// ---- For a person

const quote = (text: string) => text.split("\n").map(line => `> ${line}`).join("\n")

function evidenceText({ premise_refs, source_refs }: Basis, index: CorpusIndex, corpus: FrozenCorpus): string {
  const premises = premise_refs.map(ref => {
    const name = index.nameOf(ref)
    const head = index.names.includes(name) ? index.head(name) : null
    return head ? `- ${name} (${head.kind}): ${head.claim}${head.evidence.map(({ cited }) => `\n${quote(cited).replace(/^/gm, "  ")}`).join("")}` : `- ${name}, created by the run`
  })
  const sources = source_refs.map(({ source_id, locator }) => {
    const capture = corpus.captures.find(({ source }) => source.id === source_id)
    if (!capture) return `- source ${source_id}`
    const [start, end] = (locator ?? "").match(/\d+/g)?.map(Number) ?? []
    const text = start ? capture.text.split("\n").slice(start - 1, end ?? start).join("\n") : cut(capture.text, 600)
    return `- lines ${locator ?? "all"} of ${capture.fixture}\n${quote(text).replace(/^/gm, "  ")}`
  })
  return [...premises, ...sources].join("\n")
}

function describeOutput(output: JudgmentOutput, basis: Basis, index: CorpusIndex, corpus: FrozenCorpus): string {
  const head =
    output.type === OutputType.Review
      ? `**Question** (${output.intent.delivery}): ${output.intent.question}\n\nReason for asking: ${output.intent.reason}`
      : `**Inference** (${output.draft.state}, ${output.draft.confidence}): ${output.draft.claim}\n\nScope: ${output.draft.scope}`
  return `${index.rename(head)}\n\nBasis: ${index.rename(basis.reason)}\n\n${evidenceText(basis, index, corpus)}`
}

function judgmentText(record: RunRecord, corpus: FrozenCorpus, isWanted: (seed: string) => boolean): string {
  const index = new CorpusIndex(corpus, record.refs)
  return record.units
    .flatMap(({ events, seeds, error }) => {
      const recorded = events.find(({ name }) => name === TraceEventName.JudgmentRecorded)
      if (!recorded) return seeds.some(isWanted) ? [`No judgment was recorded for ${seeds.join(", ")}. ${error ?? ""}`] : []
      const judgment = JudgmentRecord.parse(recorded.data)
      return judgment.results.flatMap((result, resultIndex) => {
        const seed = index.nameOf(result.seed)
        if (!isWanted(seed)) return []
        const head = `#### ${seed}: ${index.head(seed).claim}`
        if (result.status === SeedStatus.Unresolved) return [`${head}\n\n**Unresolved**: ${index.rename(result.reason)}`]
        if (result.outputs.length === 0) {
          return [`${head}\n\n**No finding**${result.basis ? `. Basis: ${index.rename(result.basis.reason)}\n\n${evidenceText(result.basis, index, corpus)}` : ", without a basis."}`]
        }
        const outputs = result.outputs.map((output, outputIndex) => describeOutput(output, evidenceOf(judgment, { resultIndex, outputIndex }).basis, index, corpus))
        return [`${head}\n\n${outputs.join("\n\n")}`]
      })
    })
    .join("\n\n")
}

function sheet(scored: Scored[], corpus: FrozenCorpus, labels: Labels, verdicts: Verdicts): string {
  const parts = scored
    .toSorted((a, b) => a.record.scenario.localeCompare(b.record.scenario))
    .flatMap(({ record, score, group }) =>
      labels.expectationsOf(record.scenario).map(({ topic, incoming, decision, why, look_for }, position) => {
        const { outcome, notes, evidence } = score.expectations[position]!
        const key = keyOf(record, topic)
        return [
          `## ${key}`,
          `${group}: ${settingsOf(record)}, repeat ${record.repeat + 1}`,
          `**Label:** ${decision}. ${why}`,
          `**Judge by the text:** ${look_for}`,
          `**Structure:** ${outcome}${notes.length > 0 ? `. ${notes.join(". ")}` : ""}. Evidence: ${evidence.map(({ id, reached }) => `${id} ${reached}`).join(", ") || "none labelled"}.`,
          `**Person:** ${verdicts[key]?.verdict || "open"}${verdicts[key]?.note ? `. ${verdicts[key].note}` : ""}`,
          judgmentText(record, corpus, seed => captureOf(seed) === incoming),
        ].join("\n\n")
      }),
    )
  return `# Review sheet\n\nEvaluator only. Copy \`verdicts.template.json\`, set each verdict to \`correct\`, \`partly\` or \`incorrect\`, and pass it with \`--verdicts\`.\n\n${parts.join("\n\n")}\n`
}

// ---- Trajectory

function trajectory(record: RunRecord, corpus: FrozenCorpus): string {
  const index = new CorpusIndex(corpus, record.refs)
  const units = record.units.map(({ seeds, events, error, ms }) => {
    const calls = callsOf(events)
    const steps = calls.map((call, position) => `${position + 1}. ${describeCall(call, index)}`)
    const names = candidatesIn(calls, index)
    return [
      `## Unit of ${seeds.join(", ")}`,
      seeds.map(seed => `- ${seed}: ${index.head(seed).claim}`).join("\n"),
      steps.join("\n"),
      `Ended after ${(ms / 1000).toFixed(1)} s${error ? ` with ${index.rename(error)}` : ""}. Distinct candidates: ${names.length}.`,
    ].join("\n\n")
  })
  return `# ${nameOf(record)}\n\n${settingsOf(record)}. Captures: ${record.captures.join(", ")}.\n\n${units.join("\n\n")}\n\n## Judgment\n\n${judgmentText(record, corpus, () => true)}\n`
}

function describeCall(call: RecordedCall, index: CorpusIndex): string {
  const { operation, input, output, failure, finished, model, charge, returned } = call
  const plain = (value: unknown, length: number) => cut(index.rename(JSON.stringify(value) ?? ""), length)
  const ended = failure ? `rejected with ${failure.code}` : finished ? "" : "has no recorded end"
  if (model) {
    const usage = charge?.usage
    return `\`${operation}\` ${model.purpose ?? "purpose not stated"}, profile ${model.profile}, attempt ${model.attempt}: ${usage ? `${usage.inputTokens} in (${usage.cachedInputTokens ?? "?"} cached), ${usage.outputTokens} out (${usage.reasoningTokens ?? "?"} reasoning)` : "usage unknown"} ${ended}`
  }
  if (!operation.startsWith("read.")) return `\`${operation}\` ${plain(input, 1500)} → ${ended || plain(output, 3000)}`
  const candidates = returned?.candidates.map(ref => index.nameOf(ref)) ?? []
  const beliefs = returned?.beliefs.map(({ ref }) => index.nameOf(ref)) ?? []
  const sources = returned?.sources.map(({ ref, complete }) => `${index.fixtureOf(ref.source_id) ?? ref.source_id} ${ref.locator ?? "whole"}${complete ? "" : ", cut"}`) ?? []
  const names = operation === "read.capabilities" ? ((output as { name: string }[] | null) ?? []).map(({ name }) => name) : [...candidates, ...beliefs, ...sources]
  return `\`${operation}\` ${plain(input, 600)} → ${ended || names.join(", ") || "nothing"}`
}

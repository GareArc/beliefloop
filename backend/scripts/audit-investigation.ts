// Turns recorded runs of the Investigator evaluation into a cost, context, retrieval and failure audit.
//
//   bun run audit:investigation --in <dir>[,<dir>] --out <file without extension> [--version 3] [--reviews <file>] [--cases <folder>]
//
// `--in` takes directories that `bun run eval:investigator run` wrote. Writes <out>.json and <out>.md. Neither holds a
// prompt, an answer or a query, so both can be committed. Needs no key and no database.
// `--reviews` adds what a reader made of the answers. It is printed apart from what the record shows.
import { readdir } from "node:fs/promises"
import { resolve } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { auditUnit, costOf, lossesOf, CallOutcome, Observed, type ModelCall, type Part, PART_NAMES, Phase, PriceList, ReviewFile, total, type UnitAudit } from "./audit-investigation-units"
import { checkIdentities, CorpusIndex, DEFAULT_VERSION, loadCorpus, loadLabels, Outcome, pairKeyOf, parseVersion, runIdOf, type RunRecord, scoreRun } from "../evals/investigator/evaluation"

const { values } = parseArgs({ options: { in: { type: "string" }, out: { type: "string" }, version: { type: "string", default: String(DEFAULT_VERSION) }, reviews: { type: "string" }, cases: { type: "string" } } })
if (!values.in || !values.out) throw new Error("--in <dir>[,<dir>] and --out <file> are required")
if (values.cases) values.cases = resolve(values.cases)

const file = async (name: string): Promise<unknown> => Bun.file(new URL(`../evals/investigator/${name}`, import.meta.url)).json()
const OpenLabel = z.object({ topic: z.string(), status: z.string(), why: z.string() })
const Suite = z.object({ cases: z.array(z.object({ scenario: z.string(), split: z.string(), categories: z.array(z.string()), open_labels: z.array(OpenLabel).default([]) })) })
const added = values.cases ? Suite.parse(await Bun.file(`${values.cases}/suite.json`).json()).cases : []
const suite = new Map([...Suite.parse(await file("suite.json")).cases, ...added].map(entry => [entry.scenario, entry]))
const reviews = values.reviews ? ReviewFile.parse(await Bun.file(values.reviews).json()) : null
const prices = PriceList.parse(await file("prices.json"))
const version = parseVersion(values.version)
const [corpus, labels] = [await loadCorpus(version, values.cases), await loadLabels(version, values.cases)]

// ---- Numbers

const add = (numbers: number[]) => numbers.reduce((sum, value) => sum + value, 0)
function describe(numbers: number[]) {
  if (numbers.length === 0) return null
  const sorted = numbers.toSorted((a, b) => a - b)
  const mean = add(sorted) / sorted.length
  // Nearest rank, so every value is one that was measured.
  const at = (share: number) => sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)]!
  const middle = sorted.length / 2
  const median = Number.isInteger(middle) ? (sorted[middle - 1]! + sorted[middle]!) / 2 : at(0.5)
  const deviation = sorted.length > 1 ? Math.sqrt(add(sorted.map(value => (value - mean) ** 2)) / (sorted.length - 1)) : null
  return { n: sorted.length, mean, median, min: sorted[0]!, max: sorted.at(-1)!, deviation, p95: at(0.95) }
}
export type Described = ReturnType<typeof describe>
const share = (part: number, whole: number) => (whole === 0 ? null : part / whole)
const tally = (names: string[]) => Object.fromEntries([...Map.groupBy(names, name => name)].map(([name, all]) => [name, all.length]).toSorted())

// ---- One group of runs with the same settings

const ORIGINS = ["initial", "plan", "agent", "answer", "repair"]
type Entry = { record: RunRecord; units: UnitAudit[] }
const isGenerated = ({ phase }: ModelCall) => phase !== Phase.Embedding
// What the call was for, from where, and how it ended if it failed.
const callName = ({ phase, hasTools, outcome }: ModelCall) => `${phase}${phase === Phase.Answer ? (hasTools ? ", same conversation" : ", fresh context") : ""}${outcome === CallOutcome.Success ? "" : `: ${outcome}`}`

function costsOf(calls: ModelCall[]) {
  const rates = [...new Set(Object.values(prices.models).flatMap(Object.keys))]
  return Object.fromEntries(
    rates.map(rate => {
      const costs = calls.map(({ model, usage }) => {
        const price = prices.models[model]?.[rate]
        return usage && price ? costOf(usage, price) : null
      })
      const known = costs.filter(cost => cost !== null)
      const parts = { cachedInput: add(known.map(cost => cost.cachedInput)), uncachedInput: add(known.map(cost => cost.uncachedInput)), output: add(known.map(cost => cost.output)) }
      return [rate, { ...parts, total: add(Object.values(parts)), callsWithoutCost: costs.length - known.length }]
    }),
  )
}

function usageOf(calls: ModelCall[]) {
  const known = calls.flatMap(({ usage }) => usage ?? [])
  const sum = (field: keyof (typeof known)[number]) => add(known.map(usage => usage[field] ?? 0))
  const [input, cached, output, reasoning] = [sum("inputTokens"), sum("cachedInputTokens"), sum("outputTokens"), sum("reasoningTokens")]
  return {
    calls: calls.length, retries: calls.filter(({ isRetry }) => isRetry).length, failed: calls.filter(({ failed }) => failed).length, cutOff: calls.filter(({ cutOff }) => cutOff).length,
    callsWithoutUsage: calls.length - known.length, callsWithoutCachedCount: known.filter(({ cachedInputTokens }) => cachedInputTokens === null).length,
    inputTokens: input, cachedInputTokens: cached, uncachedInputTokens: input - cached, outputTokens: output, reasoningTokens: reasoning,
    cost: costsOf(calls),
    latencyMs: describe(calls.flatMap(({ latencyMs }) => latencyMs ?? [])),
  }
}

// Reported input tokens spread over the parts of each request by characters. An estimate: parts differ in characters per token.
function compositionOf(calls: ModelCall[]) {
  const seen = calls.filter(call => call.parts && call.usage)
  const tokens = (weigh: (call: ModelCall) => number) => add(seen.map(call => (call.usage!.inputTokens * weigh(call)) / total(call.parts!)))
  const input = add(seen.map(({ usage }) => usage!.inputTokens))
  const line = (estimate: number) => ({ estimatedTokens: Math.round(estimate), share: share(estimate, input) })
  return {
    inputTokens: input,
    parts: Object.fromEntries(PART_NAMES.map((name: Part) => [name, line(tokens(({ parts }) => parts![name]))])),
    resentFromThePreviousRequest: line(tokens(({ resentChars }) => resentChars)),
  }
}

function groupOf(entries: Entry[]) {
  const units = entries.flatMap(({ units }) => units)
  const calls = units.flatMap(({ calls }) => calls)
  const generated = calls.filter(isGenerated)
  const perUnit = (value: (unit: UnitAudit) => number) => describe(units.map(value))
  const usage = (unit: UnitAudit, field: "inputTokens" | "cachedInputTokens" | "outputTokens" | "reasoningTokens") => add(unit.calls.map(call => call.usage?.[field] ?? 0))
  const counters = Object.keys(units[0]!.retrieval).filter(name => name !== "stepsByOrigin") as Exclude<keyof UnitAudit["retrieval"], "stepsByOrigin">[]
  const rounds = units.flatMap(({ calls }) => calls.filter(({ hasTools, outcome }) => hasTools && outcome === CallOutcome.Success).map((call, round) => ({ round: round + 1, call })))
  const sumOf = (field: keyof UnitAudit["evidence"]) => add(units.map(({ evidence }) => evidence[field]))
  const perSeed = (value: (unit: UnitAudit) => number) => describe(units.map(unit => value(unit) / unit.seeds))
  return {
    runs: entries.length, units: units.length, seeds: add(units.map(({ seeds }) => seeds)),
    unitsWithoutOutcome: units.filter(({ ending }) => ending === null).length,
    operations: Object.fromEntries([...Map.groupBy(calls, call => `${callName(call)} | ${call.model}`)].toSorted(([a], [b]) => a.localeCompare(b)).map(([name, own]) => [name, usageOf(own)])),
    total: usageOf(generated),
    perUnit: {
      calls: perUnit(unit => unit.calls.filter(isGenerated).length),
      inputTokens: perUnit(unit => usage(unit, "inputTokens")), cachedInputTokens: perUnit(unit => usage(unit, "cachedInputTokens")),
      outputTokens: perUnit(unit => usage(unit, "outputTokens")), reasoningTokens: perUnit(unit => usage(unit, "reasoningTokens")),
      costOffPeak: perUnit(unit => costsOf(unit.calls.filter(isGenerated))["off-peak"]?.total ?? 0),
      wallMs: perUnit(({ wallMs }) => wallMs), modelMs: perUnit(unit => add(unit.calls.filter(isGenerated).map(({ latencyMs }) => latencyMs ?? 0))), searchMs: perUnit(({ retrieval }) => retrieval.searchMs),
    },
    composition: { all: compositionOf(generated), byOperation: Object.fromEntries([...Map.groupBy(generated, callName)].map(([operation, own]) => [operation, compositionOf(own)])) },
    growth: [...Map.groupBy(rounds, ({ round }) => round)].map(([round, own]) => ({ round, inputTokens: describe(own.flatMap(({ call }) => call.usage?.inputTokens ?? [])), cachedShare: share(add(own.map(({ call }) => call.usage?.cachedInputTokens ?? 0)), add(own.map(({ call }) => call.usage?.inputTokens ?? 0))) })),
    retrieval: {
      totals: Object.fromEntries(counters.map(name => [name, add(units.map(({ retrieval }) => retrieval[name]))])),
      perUnit: Object.fromEntries(counters.map(name => [name, perUnit(({ retrieval }) => retrieval[name])])),
      stepsByOrigin: Object.fromEntries([...new Set(units.flatMap(({ retrieval }) => Object.keys(retrieval.stepsByOrigin)))].map(origin => [origin, add(units.map(({ retrieval }) => retrieval.stepsByOrigin[origin] ?? 0))])),
      queriesPerSeed: perSeed(({ retrieval }) => retrieval.queries),
    },
    evidence: {
      shown: sumOf("shown"), adopted: sumOf("adopted"), shared: sumOf("shared"),
      shownPerUnit: perUnit(({ evidence }) => evidence.shown), adoptedPerUnit: perUnit(({ evidence }) => evidence.adopted),
      adoptedShare: share(sumOf("adopted"), sumOf("shown")), sharedShare: share(sumOf("shared"), sumOf("shown")),
      cumulativeChars: sumOf("cumulativeChars"), distinctChars: sumOf("distinctChars"), adoptedChars: sumOf("adoptedChars"),
      repetition: share(sumOf("cumulativeChars"), sumOf("distinctChars")),
    },
    // What the token limit counts: input and output, cached or not.
    budget: Object.fromEntries([...Map.groupBy(units, ({ ending }) => ending?.limit ?? "no limit")].map(([limit, own]) => {
      const counted = usageOf(own.flatMap(({ calls }) => calls.filter(isGenerated)))
      return [limit, { units: own.length, tokensPerUnit: Math.round((counted.inputTokens + counted.outputTokens) / own.length), cachedShare: share(counted.cachedInputTokens, counted.inputTokens + counted.outputTokens) }]
    })),
    // Who first returned and first opened each Belief, and how many of them a result rests on in the end.
    origins: Object.fromEntries(ORIGINS.map(origin => {
      const count = (stage: "returned" | "opened", onlyAdopted: boolean) => add(units.map(({ origins, adoptedBeliefs }) => [...origins[stage]].filter(([belief, by]) => by === origin && (!onlyAdopted || adoptedBeliefs.has(belief))).length))
      return [origin, { firstReturned: count("returned", false), ofThemAdopted: count("returned", true), firstOpened: count("opened", false), openedAndAdopted: count("opened", true) }]
    })),
    verdicts: tally(units.flatMap(({ verdicts }) => verdicts)),
    endings: tally(units.map(({ ending }) => (ending ? `${ending.termination}, limit ${ending.limit ?? "none"}` : "no outcome"))),
    rounds: tally(units.map(({ ending }) => String(ending?.rounds ?? "unknown"))),
  }
}

// ---- Quality and losses

function resultsOf(entries: Entry[]) {
  return entries.flatMap(({ record, units }) => {
    const index = new CorpusIndex(corpus, record.refs)
    const expectations = labels.expectationsOf(record.scenario)
    // Several records can serve as the same evidence, and several units can find it. The earliest step counts.
    const firstBy = (stage: "returned" | "opened", names: string[], own: UnitAudit[]) =>
      ORIGINS.find(origin => own.some(({ origins }) => names.some(name => origins[stage].get(index.stored(name)) === origin))) ?? null
    return scoreRun(record, corpus, labels).expectations.map(score => {
      const expectation = expectations.find(({ topic }) => topic === score.topic)!
      const { evidence: labelled, focal } = expectation
      const run = runIdOf(record)
      const review = reviews?.reviews.find(review => review.run === run && review.topic === score.topic) ?? null
      const own = units.filter((_, position) => record.units[position]!.seeds.some(seed => focal.includes(seed)))
      const { evidence, ...losses } = lossesOf(score, own, expectation)
      return {
        run, pair: pairKeyOf(record), arm: record.comparison?.arm ?? null, scenario: record.scenario, topic: score.topic, mode: record.mode, repeat: record.repeat + 1, expected: score.expected, outcome: score.outcome, notes: score.notes,
        association: score.association?.finding ?? null, categories: suite.get(record.scenario)?.categories ?? [], split: suite.get(record.scenario)?.split ?? "not in the suite",
        // Why this expectation is no hard gate, or null if it is one.
        openLabel: suite.get(record.scenario)?.open_labels.find(({ topic }) => topic === score.topic)?.status ?? null,
        candidates: score.retrieval.candidates, firstRank: score.retrieval.firstRank, ...losses,
        evidence: evidence.map((entry, position) => ({ ...entry, role: labelled[position]!.role, returnedBy: firstBy("returned", labelled[position]!.any, own), openedBy: firstBy("opened", labelled[position]!.any, own) })),
        ...(reviews && losses.isMiss && { reading: review && { by: reviews.reader, ...review } }),
      }
    })
  })
}
type Result = ReturnType<typeof resultsOf>[number]
const quality = (results: Result[]) => {
  const labelled = results.flatMap(({ evidence }) => evidence)
  const of = (outcome: Outcome) => results.filter(result => result.outcome === outcome).length
  const lost = (...stages: Observed[]) => labelled.filter(({ loss }) => stages.some(stage => stage === loss)).length
  const neverReturned = lost(Observed.Unavailable, Observed.NotReturned)
  const associated = results.filter(({ association }) => association !== null)
  return {
    expectations: results.length, pass: of(Outcome.Pass), partial: of(Outcome.Partial), fail: of(Outcome.Fail), needsAReader: of(Outcome.Reader),
    associations: associated.length, associationsFound: associated.filter(({ association }) => association!.startsWith("found")).length,
    evidenceReturnedBy: tally(labelled.map(({ returnedBy }) => returnedBy ?? "nobody")), evidenceOpenedBy: tally(labelled.map(({ openedBy }) => openedBy ?? "nobody")),
    labelledEvidence: labelled.length, returned: labelled.length - neverReturned, shown: labelled.length - neverReturned - lost(Observed.NotOpened, Observed.NotShown, Observed.StageUnknown), adopted: labelled.filter(({ loss }) => loss === null).length,
  }
}
const by = (results: Result[], keys: (result: Result) => string[]) =>
  Object.fromEntries([...Map.groupBy(results.flatMap(result => keys(result).map(key => ({ key, result }))), ({ key }) => key)].toSorted(([a], [b]) => a.localeCompare(b)).map(([key, own]) => [key, quality(own.map(({ result }) => result))]))

// ---- Read, aggregate, write

const records: RunRecord[] = (
  await Promise.all(values.in.split(",").map(async dir => Promise.all((await readdir(`${dir}/runs`)).filter(name => name.endsWith(".json")).sort().map(name => Bun.file(`${dir}/runs/${name}`).json()))))
).flat()
checkIdentities(records)
const unlabelled = records.filter(({ scenario }) => !labels.has(scenario)).map(({ scenario }) => scenario)
if (unlabelled.length > 0) throw new Error(`Version ${version} has no labels for ${[...new Set(unlabelled)].join(", ")}`)
const entries: Entry[] = records.map(record => ({ record, units: record.units.map(auditUnit) }))
const nameOf = ({ configuration, limits, mode, seeds }: RunRecord) => `${mode}, ${configuration} capabilities, ${limits.tokensForOneSeed}/${limits.tokensForManySeeds} tokens, ${limits.modelCalls} calls, seeds ${seeds}`
const settings = [...Map.groupBy(entries, ({ record }) => nameOf(record))]

const audit = {
  note: "Written by scripts/audit-investigation.ts from recorded runs. Tokens are reported by the vendor. Costs are list prices applied to them. Tokens per part of a request are estimates from characters.",
  evaluationVersion: version,
  code: tally(records.map(({ provenance }) => (provenance ? `${provenance.commit}${provenance.dirty ? " with uncommitted changes" : ""}` : "unknown"))),
  // One entry for each batch: a resumed run starts another one and counts its repetitions anew.
  batches: Object.fromEntries([...Map.groupBy(records, ({ batch }) => batch)].map(([batch, own]) => [batch, { runs: own.length, comparison: own[0]!.comparison ?? null }])),
  reader: reviews && { by: reviews.reader, note: reviews.note },
  prices,
  groups: Object.fromEntries(
    settings.map(([name, own]) => {
      const results = resultsOf(own)
      const missed = results.filter(({ isMiss }) => isMiss)
      return [name, {
        ...groupOf(own),
        quality: { all: quality(results), byCategory: by(results, ({ categories }) => categories), bySplit: by(results, ({ split }) => [split]), byLabel: by(results, ({ openLabel }) => [openLabel ? `label open: ${openLabel}` : "label not in dispute"]), byScenario: by(results, ({ scenario, topic }) => [scenario === topic ? scenario : `${scenario} / ${topic}`]) },
        losses: {
          missed: missed.length, observed: tally(missed.flatMap(({ observed }) => observed)), withoutAnObservation: missed.filter(({ observed }) => observed.length === 0).length,
          paths: tally(missed.flatMap(({ traversal }) => traversal ?? [])),
          readings: reviews ? tally(missed.map(({ reading }) => reading?.reading ?? "not read")) : null,
        },
        results,
      }]
    }),
  ),
}
export type Audit = typeof audit

const { render } = await import("./audit-investigation-report")
await Bun.write(`${values.out}.json`, `${JSON.stringify(audit, (_, value) => (typeof value === "number" && !Number.isInteger(value) ? Number(value.toPrecision(5)) : value), 1)}\n`)
await Bun.write(`${values.out}.md`, render(audit))
console.log(`${records.length} runs, ${add(entries.map(({ units }) => units.length))} units -> ${values.out}.json, ${values.out}.md`)

// Compares the arms of recorded reasoning experiments. Neither output holds a prompt, an answer or a query.
//
//   bun scripts/experiment-report.ts --in <dir>[,<dir>] --out <file without extension> --reference <arm> [--experiment <name>] [--cases <folder>] [--aggregates]
//
// `--aggregates` leaves out everything that names a case, for a private set. Needs no key and no database.
import { readdir } from "node:fs/promises"
import { resolve } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { SeedStatus } from "../contracts"
import { checkIdentities, Expected, judgmentIn, loadCorpus, loadLabels, Outcome, type RunRecord, scoreRun, Trial } from "../evals/investigator/evaluation"
import { auditUnit, costOf, Operation, PriceList } from "./audit-investigation-units"

const { values } = parseArgs({ options: { in: { type: "string" }, out: { type: "string" }, reference: { type: "string" }, experiment: { type: "string" }, cases: { type: "string" }, aggregates: { type: "boolean", default: false } } })
if (!values.in || !values.out || !values.reference) throw new Error("--in, --out and --reference are required")
const cases = values.cases && resolve(values.cases)
const VERSION = 3
const home = new URL("../evals/investigator/", import.meta.url)
const Suite = z.object({ cases: z.array(z.object({ scenario: z.string(), split: z.string(), categories: z.array(z.string()), open_labels: z.array(z.object({ topic: z.string() })).default([]) })) })
const suite = new Map([...Suite.parse(await Bun.file(new URL("suite.json", home)).json()).cases, ...(cases ? Suite.parse(await Bun.file(`${cases}/suite.json`).json()).cases : [])].map(entry => [entry.scenario, entry]))
const price = PriceList.parse(await Bun.file(new URL("prices.json", home)).json()).models["deepseek/deepseek-flash"]!["off-peak"]!
const [corpus, labels] = [await loadCorpus(VERSION, cases), await loadLabels(VERSION, cases)]

const add = (numbers: number[]) => numbers.reduce((sum, value) => sum + value, 0)
export function describe(numbers: number[]) {
  const sorted = numbers.toSorted((a, b) => a - b)
  const { length: n } = sorted
  if (n === 0) return null
  const mean = add(sorted) / n
  const median = (sorted[Math.floor((n - 1) / 2)]! + sorted[Math.ceil((n - 1) / 2)]!) / 2
  const sd = n > 1 ? Math.sqrt(add(sorted.map(value => (value - mean) ** 2)) / (n - 1)) : null
  return { n, mean, median, min: sorted[0]!, max: sorted.at(-1)!, sd, p95: sorted[Math.ceil(0.95 * n) - 1]! }
}

// ---- One run

// What code writes for a Seed that got no valid answer. Anything else that is unresolved was the decision of the model.
const LOST = /^(The budget ran out|The model refused|The model gave no usable|No valid result)/

function measure(record: RunRecord) {
  const units = record.units.map(auditUnit)
  const calls = units.flatMap(({ calls }) => calls).filter(({ operation }) => operation !== Operation.Embedding)
  const usage = calls.flatMap(({ usage }) => usage ?? [])
  const sum = (field: "inputTokens" | "cachedInputTokens" | "outputTokens" | "reasoningTokens") => add(usage.map(entry => entry[field] ?? 0))
  const results = record.units.flatMap(({ events, seeds }) => {
    const judgment = judgmentIn(events)
    return seeds.map((_, position) => judgment?.results[position] ?? null)
  })
  const lost = results.filter(result => result === null || (result.status === SeedStatus.Unresolved && LOST.test(result.reason ?? ""))).length
  const outputs = results.flatMap(result => result?.outputs ?? [])
  const centsOf = (isCold: boolean) => 100 * add(usage.map(entry => add(Object.values(costOf(isCold ? { ...entry, cachedInputTokens: 0 } : entry, price) ?? {}))))
  return {
    scenario: record.scenario, repeat: record.repeat, seeds: results.length, units: record.units.length,
    calls: calls.length, retries: calls.filter(({ isRetry }) => isRetry).length, cutOff: calls.filter(({ cutOff }) => cutOff).length, repairs: calls.filter(({ operation }) => operation === Operation.Repair).length,
    withoutUsage: calls.length - usage.length, rounds: add(units.map(({ ending }) => ending?.rounds ?? 0)),
    input: sum("inputTokens"), cached: sum("cachedInputTokens"), uncached: sum("inputTokens") - sum("cachedInputTokens"), output: sum("outputTokens"), reasoning: sum("reasoningTokens"), visible: sum("outputTokens") - sum("reasoningTokens"), cents: centsOf(false),
    // As if the vendor had cached nothing, because arms of one experiment fill the cache for each other.
    coldCents: centsOf(true),
    // Units one after the other, and all at the same time.
    sequentialMs: add(record.units.map(({ ms }) => ms)), concurrentMs: Math.max(...record.units.map(({ ms }) => ms)), modelMs: add(calls.map(({ latencyMs }) => latencyMs ?? 0)),
    limit: units.filter(({ ending }) => ending?.limit === "tokens").length,
    lostSeeds: lost, isComplete: lost === 0, questions: outputs.filter(({ type }) => type === "review").length, inferences: outputs.filter(({ type }) => type === "inferred").length,
    // What code can see without a label: the answer needed a repair, was cut off, lost a Seed or left one open.
    isDoubtful: calls.some(({ operation, cutOff }) => operation === Operation.Repair || cutOff) || results.some(result => result === null || result.status === SeedStatus.Unresolved),
    evidence: (record as { evidence?: string[] }).evidence ?? [],
  }
}
type Measured = ReturnType<typeof measure>

function judge(record: RunRecord) {
  const entry = suite.get(record.scenario)
  return scoreRun(record, corpus, labels).expectations.map(score => {
    const required = score.evidence.filter(({ need }) => need === "required")
    return {
      scenario: record.scenario, repeat: record.repeat, topic: score.topic, expected: score.expected, outcome: score.outcome, trial: score.trial, asked: score.asked, decided: score.decided,
      isOpen: entry?.open_labels.some(({ topic }) => topic === score.topic) ?? false, categories: entry?.categories ?? [], split: entry?.split ?? "private",
      isPath: score.association !== null, finding: score.association?.finding ?? null, discovery: score.association?.discovery ?? null,
      required: required.length, requiredCited: required.filter(({ stages }) => stages.adopted).length, requiredOpened: required.filter(({ stages }) => stages.opened).length, labelled: score.evidence.length, cited: score.evidence.filter(({ stages }) => stages.adopted).length,
      unnecessary: score.reviews.unnecessary, duplicate: score.reviews.duplicate, interference: score.interference.length,
    }
  })
}
type Judged = ReturnType<typeof judge>[number]

// ---- One arm

const NUMBERS = ["calls", "input", "cached", "uncached", "output", "reasoning", "visible", "cents", "coldCents", "sequentialMs", "concurrentMs", "questions", "rounds"] as const
const count = <T>(items: T[], is: (item: T) => boolean) => items.filter(is).length
function qualityOf(all: Judged[]) {
  const asks = all.filter(({ expected }) => expected === Expected.Ask)
  const nones = all.filter(({ expected }) => expected === Expected.None)
  const open = all.filter(({ expected }) => expected === Expected.Uncertain)
  const paths = all.filter(({ isPath }) => isPath)
  return {
    expectations: all.length, pass: count(all, ({ outcome }) => outcome === Outcome.Pass), partial: count(all, ({ outcome }) => outcome === Outcome.Partial), fail: count(all, ({ outcome }) => outcome === Outcome.Fail), needsAReader: count(all, ({ outcome }) => outcome === Outcome.Reader),
    // The decision alone, whatever it cites.
    rightDecision: count(all, ({ trial }) => trial === Trial.Right), noJudgment: count(all, ({ decided }) => !decided),
    missedQuestions: `${count(asks, ({ asked }) => !asked)}/${asks.length}`, needlessQuestions: `${count(nones, ({ asked }) => asked)}/${nones.length}`, uncertainPassed: `${count(open, ({ outcome }) => outcome === Outcome.Pass || outcome === Outcome.Reader)}/${open.length}`,
    pathsFound: `${count(paths, ({ finding }) => finding?.startsWith("found") ?? false)}/${paths.length}`, pathsInPart: count(paths, ({ finding }) => finding?.startsWith("part") ?? false),
    requiredOpened: `${add(all.map(({ requiredOpened }) => requiredOpened))}/${add(all.map(({ required }) => required))}`,
    requiredCited: `${add(all.map(({ requiredCited }) => requiredCited))}/${add(all.map(({ required }) => required))}`,
    unnecessaryReviews: add(all.map(({ unnecessary }) => unnecessary)), interference: add(all.map(({ interference }) => interference)),
  }
}
const groupBy = (all: Judged[], keys: (item: Judged) => string[]) =>
  Object.fromEntries([...Map.groupBy(all.flatMap(item => keys(item).map(key => ({ key, item }))), ({ key }) => key)].toSorted(([a], [b]) => a.localeCompare(b)).map(([key, own]) => [key, qualityOf(own.map(({ item }) => item))]))

// ---- Pairs: the same case and repetition in two arms

const placeOf = ({ scenario, repeat }: { scenario: string; repeat: number }) => `${scenario} ${repeat}`
const RANK: Record<string, number> = { [Outcome.Fail]: 0, [Outcome.Partial]: 1, [Outcome.Reader]: 1, [Outcome.Pass]: 2 }
const DRAWS = 4_000
// Resamples whole cases, because repetitions of one case are no independent observations. Seeded, so a report can be repeated.
function intervalOf(pairs: { scenario: string; own: number; other: number }[]) {
  const byCase = [...Map.groupBy(pairs, ({ scenario }) => scenario).values()].map(own => ({ own: add(own.map(({ own }) => own)), other: add(own.map(({ other }) => other)) }))
  // Mulberry32. Every step stays within 32 bits, because a product beyond the exact integers makes the sequence repeat early.
  let state = 20261227
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
  const ratios = Array.from({ length: DRAWS }, () => {
    const drawn = byCase.map(() => byCase[Math.floor(next() * byCase.length)]!)
    return add(drawn.map(({ own }) => own)) / add(drawn.map(({ other }) => other))
  }).toSorted((a, b) => a - b)
  return { ratio: add(pairs.map(({ own }) => own)) / add(pairs.map(({ other }) => other)), low: ratios[Math.floor(DRAWS * 0.025)]!, high: ratios[Math.floor(DRAWS * 0.975)]! }
}
function compare(own: Arm, other: Arm) {
  const others = new Map(other.measured.map(run => [placeOf(run), run]))
  const matched = own.measured.flatMap(run => (others.has(placeOf(run)) ? [{ run, base: others.get(placeOf(run))! }] : []))
  // The order of equally ranked records follows their random IDs, so another batch replays the same searches into other evidence. Such a pair is no frozen comparison.
  // Only the first request counts. A repair adds a request, and leaving out repaired runs would choose by outcome.
  const pairs = matched.filter(({ run, base }) => run.evidence[0] === base.evidence[0])
  if (pairs.length === 0) return null
  const doubtful = new Set(pairs.filter(({ run }) => run.isDoubtful).map(({ run }) => placeOf(run)))
  const isPaired = new Set(pairs.map(({ run }) => placeOf(run)))
  const ratio = (field: (typeof NUMBERS)[number]) => intervalOf(pairs.map(({ run, base }) => ({ scenario: run.scenario, own: run[field], other: base[field] })))
  const outcomes = new Map(other.judged.map(item => [`${placeOf(item)} ${item.topic}`, item]))
  const both = own.judged.filter(item => isPaired.has(placeOf(item))).flatMap(item => (outcomes.has(`${placeOf(item)} ${item.topic}`) ? [{ item, base: outcomes.get(`${placeOf(item)} ${item.topic}`)! }] : []))
  const isBetter = ({ item, base }: (typeof both)[number]) => RANK[item.outcome]! > RANK[base.outcome]!
  const isWorse = ({ item, base }: (typeof both)[number]) => RANK[item.outcome]! < RANK[base.outcome]!
  const firm = both.filter(({ item }) => !item.isOpen)
  return {
    pairs: pairs.length, cases: new Set(pairs.map(({ run }) => run.scenario)).size, leftOut: matched.length - pairs.length,
    reasoning: ratio("reasoning"), output: ratio("output"), cost: ratio("cents"), coldCost: ratio("coldCents"), time: ratio("concurrentMs"),
    better: count(both, isBetter), worse: count(both, isWorse), betterWithoutOpenLabels: count(firm, isBetter), worseWithoutOpenLabels: count(firm, isWorse),
    // Computed, not run: this arm answers first, and the reference answers again from the same evidence if the first answer is doubtful.
    escalation: {
      doubtful: count(pairs, ({ run }) => run.isDoubtful), expectations: both.length,
      pass: count(both, ({ item, base }) => (doubtful.has(placeOf(item)) ? base : item).outcome === Outcome.Pass), passAlone: count(both, ({ item }) => item.outcome === Outcome.Pass), passOfTheReference: count(both, ({ base }) => base.outcome === Outcome.Pass),
      reasoning: intervalOf(pairs.map(({ run, base }) => ({ scenario: run.scenario, own: run.reasoning + (run.isDoubtful ? base.reasoning : 0), other: base.reasoning }))),
      coldCost: intervalOf(pairs.map(({ run, base }) => ({ scenario: run.scenario, own: run.coldCents + (run.isDoubtful ? base.coldCents : 0), other: base.coldCents }))),
    },
    ...(!values.aggregates && { worseIn: both.filter(isWorse).map(({ item, base }) => `${placeOf(item)} ${item.topic}: ${base.outcome} -> ${item.outcome}`) }),
  }
}

// ---- Read, aggregate, write

const recorded: RunRecord[] = (
  await Promise.all(values.in.split(",").map(async dir => Promise.all((await readdir(`${dir}/runs`)).filter(name => name.endsWith(".json")).sort().map(name => Bun.file(`${dir}/runs/${name}`).json()))))
).flat().filter(({ comparison }: RunRecord) => comparison && (!values.experiment || values.experiment.split(",").includes(comparison.experiment)))
checkIdentities(recorded)
// The database or the machine failed before the model was asked. That says nothing about an arm. Anything later counts.
const isBroken = ({ units }: RunRecord) => units.some(({ error, events }) => error?.startsWith("unavailable") && auditUnit({ seeds: [], ms: 0, events }).calls.every(({ operation }) => operation === Operation.Embedding))
const records = recorded.filter(record => !isBroken(record))

const arms = new Map([...Map.groupBy(records, ({ comparison }) => comparison!.arm)].map(([arm, own]) => [arm, { measured: own.map(measure), judged: own.flatMap(judge), errors: own.flatMap(({ units }) => units.flatMap(({ error }) => error ?? [])) }]))
type Arm = { measured: Measured[]; judged: Judged[]; errors: string[] }
const reference = arms.get(values.reference)
if (!reference) throw new Error(`There is no arm ${values.reference}`)

const summary = Object.fromEntries(
  [...arms].toSorted(([a], [b]) => Number(b === values.reference) - Number(a === values.reference) || a.localeCompare(b)).map(([name, arm]) => {
    const total = (field: keyof Pick<Measured, "lostSeeds" | "seeds" | "cutOff" | "repairs" | "retries" | "limit" | "units" | "withoutUsage" | "cents" | "questions">) => add(arm.measured.map(run => run[field]))
    return [name, {
      runs: arm.measured.length, cases: new Set(arm.measured.map(({ scenario }) => scenario)).size, failedUnits: arm.errors.length,
      completion: { runs: count(arm.measured, ({ isComplete }) => isComplete), seeds: total("seeds"), lostSeeds: total("lostSeeds"), cutOffAnswers: total("cutOff"), repairs: total("repairs"), retries: total("retries"), units: total("units"), unitsAtTheTokenLimit: total("limit"), callsWithoutUsage: total("withoutUsage") },
      quality: qualityOf(arm.judged), withoutOpenLabels: qualityOf(arm.judged.filter(({ isOpen }) => !isOpen)), byCategory: groupBy(arm.judged, ({ categories }) => categories),
      ...(!values.aggregates && { byCase: groupBy(arm.judged, ({ scenario, topic }) => [`${scenario} / ${topic}`]) }),
      centsPerPass: total("cents") / Math.max(1, count(arm.judged, ({ outcome }) => outcome === Outcome.Pass)),
      perRun: Object.fromEntries(NUMBERS.map(field => [field, describe(arm.measured.map(run => run[field]))])),
      againstReference: name === values.reference ? null : compare(arm, reference),
      ...(!values.aggregates && { runsOfThisArm: arm.measured }),
    }]
  }),
)
const report = { note: "Written by scripts/experiment-report.ts from recorded runs. Tokens are reported by the vendor, cost is the off-peak list price. Intervals are 95% bootstrap intervals over whole cases.", brokenBeforeTheFirstModelCall: recorded.length - records.length, experiment: [...new Set(records.map(({ comparison }) => comparison!.experiment))], reference: values.reference, code: [...new Set(records.map(({ provenance }) => provenance?.commit ?? "unknown"))], arms: summary }

const table = (header: string[], rows: (string | number)[][]) => [`| ${header.join(" | ")} |`, `|${header.map((_, column) => (column === 0 ? "---" : "---:")).join("|")}|`, ...rows.map(row => `| ${row.join(" | ")} |`)].join("\n")
const whole = (value: number) => Math.round(value).toLocaleString("en-US")
const entries = Object.entries(summary)
const mean = (arm: (typeof summary)[string], field: (typeof NUMBERS)[number]) => arm.perRun[field]!.mean
const spread = ({ ratio, low, high }: { ratio: number; low: number; high: number }) => `${ratio.toFixed(2)} (${low.toFixed(2)}–${high.toFixed(2)})`
const markdown = [
  `# ${report.experiment.join(", ")}`, report.note, `Code: ${report.code.join(", ")}. Reference: \`${values.reference}\`. Runs that broke before the first model call and are left out: ${report.brokenBeforeTheFirstModelCall}.`,
  "## Quality", table(["Arm", "Runs", "Pass", "Partial", "Fail", "Reader", "Right decision", "Missed questions", "Needless questions", "Paths found", "in part", "Required evidence opened", "cited", "Pass without open labels"],
    entries.map(([name, { runs, quality: q, withoutOpenLabels: w }]) => [name, runs, `${q.pass}/${q.expectations}`, q.partial, q.fail, q.needsAReader, q.rightDecision, q.missedQuestions, q.needlessQuestions, q.pathsFound, q.pathsInPart, q.requiredOpened, q.requiredCited, `${w.pass}/${w.expectations}`])),
  "## Tokens, cost and time per run", table(["Arm", "Calls", "Input", "of it cached", "Output", "Reasoning, mean", "median", "min", "max", "SD", "P95", "Visible", "Cost ¢, mean", "SD", "P95", "¢ without cache", "¢ per pass", "One after the other s", "At once s"],
    entries.map(([name, arm]) => { const r = arm.perRun.reasoning!; const c = arm.perRun.cents!; return [name, mean(arm, "calls").toFixed(1), whole(mean(arm, "input")), whole(mean(arm, "cached")), whole(mean(arm, "output")), whole(r.mean), whole(r.median), whole(r.min), whole(r.max), whole(r.sd ?? 0), whole(r.p95), whole(mean(arm, "visible")), c.mean.toFixed(3), (c.sd ?? 0).toFixed(3), c.p95.toFixed(3), mean(arm, "coldCents").toFixed(3), arm.centsPerPass.toFixed(3), (mean(arm, "sequentialMs") / 1000).toFixed(0), (mean(arm, "concurrentMs") / 1000).toFixed(0)] })),
  "## Completion", table(["Arm", "Complete runs", "Lost Seeds", "Answers cut off", "Repairs", "Units at the token limit", "Failed units", "Questions per run"],
    entries.map(([name, { completion: c, runs, failedUnits, perRun }]) => [name, `${c.runs}/${runs}`, `${c.lostSeeds}/${c.seeds}`, c.cutOffAnswers, c.repairs, `${c.unitsAtTheTokenLimit}/${c.units}`, failedUnits, perRun.questions!.mean.toFixed(1)])),
  `## Paired with \`${values.reference}\``, "Ratios below 1 are less than the reference.", table(["Arm", "Pairs", "Cases", "Left out, other evidence", "Reasoning", "Output", "Cost", "Cost without cache", "Time", "Better", "Worse", "Better, firm labels", "Worse, firm labels"],
    entries.flatMap(([name, { againstReference: p }]) => (p ? [[name, p.pairs, p.cases, p.leftOut, spread(p.reasoning), spread(p.output), spread(p.cost), spread(p.coldCost), spread(p.time), p.better, p.worse, p.betterWithoutOpenLabels, p.worseWithoutOpenLabels]] : []))),
  ...(recorded.every(record => (record as { evidence?: unknown }).evidence) ? [
    "## Escalation, computed from the pairs", `Each arm answers first. \`${values.reference}\` answers again if the first answer needed a repair, was cut off, lost a Seed or left one open. Nothing here was run in this order.`,
    table(["First answer", "Asked again", "Pass", "First answer alone", "Reference alone", "Reasoning", "Cost without cache"],
      entries.flatMap(([name, { againstReference: p }]) => (p ? [[name, `${p.escalation.doubtful}/${p.pairs}`, `${p.escalation.pass}/${p.escalation.expectations}`, p.escalation.passAlone, p.escalation.passOfTheReference, spread(p.escalation.reasoning), spread(p.escalation.coldCost)]] : []))),
  ] : []),
  "## Pass by category", table(["Category", ...entries.map(([name]) => name)], [...new Set(entries.flatMap(([, { byCategory }]) => Object.keys(byCategory)))].map(category => [category, ...entries.map(([, { byCategory }]) => (byCategory[category] ? `${byCategory[category].pass}/${byCategory[category].expectations}` : "–"))])),
].join("\n\n") + "\n"
await Bun.write(`${values.out}.json`, `${JSON.stringify(report, (_, value) => (typeof value === "number" && !Number.isInteger(value) ? Number(value.toPrecision(4)) : value), 1)}\n`)
await Bun.write(`${values.out}.md`, markdown)
console.log(markdown)

// What the arms of phase 0.6 were allowed, what they used, what each phase took, which calls failed and which required evidence
// got how far. scripts/experiment-report.ts compares the same runs in pairs.
//
//   bun scripts/experiment-separation-report.ts --in <dir>[,<dir>] --out <file without extension> --reference <arm> [--experiment <name>] [--cases <folder>] [--aggregates]
//
// `--aggregates` leaves out everything that names a case, for a private set. Needs no key and no database.
import { readdir } from "node:fs/promises"
import { resolve } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import { SeedStatus } from "@beliefloop/contracts"
import { checkIdentities, Expected, judgmentIn, loadCorpus, loadLabels, Outcome, type RunRecord, scoreRun } from "../evals/investigator/evaluation"
import { auditUnit, type CallOutcome, costOf, type ModelCall, Phase, PriceList } from "./audit-investigation-units"
import { byPhase, failuresIn, overspend, pathOf, PHASES, REFUSED } from "./experiment-accounting"
import { USD_PER_UNIT } from "./experiment-allowance"
import type { Separated } from "./experiment-separation"
import { add, type CaseCount, describe, intervalOf, leaveOneOut, weigh } from "./experiment-statistics"

const { values } = parseArgs({ options: { in: { type: "string" }, out: { type: "string" }, reference: { type: "string" }, experiment: { type: "string" }, cases: { type: "string" }, aggregates: { type: "boolean", default: false } } })
if (!values.in || !values.out || !values.reference) throw new Error("--in, --out and --reference are required")
const cases = values.cases && resolve(values.cases)
const VERSION = 3
const home = new URL("../evals/investigator/", import.meta.url)
const Suite = z.object({ cases: z.array(z.object({ scenario: z.string(), family: z.string().optional() })) })
const familyOf = new Map((cases ? Suite.parse(await Bun.file(`${cases}/suite.json`).json()).cases : []).map(({ scenario, family }) => [scenario, family ?? scenario]))
const price = PriceList.parse(await Bun.file(new URL("prices.json", home)).json()).models["deepseek/deepseek-flash"]!["off-peak"]!
const [corpus, labels] = [await loadCorpus(VERSION, cases), await loadLabels(VERSION, cases)]
const count = <T>(items: T[], is: (item: T) => boolean) => items.filter(is).length

// ---- One run

const LOST = /^(The budget ran out|The model refused|The model gave no usable|No valid result)/
function measure(record: RunRecord) {
  const units = record.units.map(auditUnit)
  const calls = units.flatMap(({ calls }) => calls).filter(({ phase }) => phase !== Phase.Embedding)
  const total = (own: ModelCall[], field: "inputTokens" | "cachedInputTokens" | "outputTokens" | "reasoningTokens") => add(own.map(({ usage }) => usage?.[field] ?? 0))
  const cents = (own: ModelCall[], isCold = false) => 100 * add(own.flatMap(({ usage }) => (usage ? [add(Object.values(costOf(isCold ? { ...usage, cachedInputTokens: 0 } : usage, price) ?? {}))] : [])))
  const results = record.units.flatMap(({ events, seeds }) => {
    const judgment = judgmentIn(events)
    return seeds.map((_, position) => judgment?.results[position] ?? null)
  })
  const lost = count(results, result => result === null || (result.status === SeedStatus.Unresolved && LOST.test(result.reason ?? "")))
  const [input, cached, output] = [total(calls, "inputTokens"), total(calls, "cachedInputTokens"), total(calls, "outputTokens")]
  const separated = (record as { separated?: Separated[] }).separated?.[0] ?? null
  const error = record.units.find(({ error }) => error)?.error ?? null
  const phases = byPhase(calls, price)
  const failures = failuresIn(calls)
  return {
    scenario: record.scenario, repeat: record.repeat, seeds: results.length, calls: calls.length, rounds: add(units.map(({ ending }) => ending?.rounds ?? 0)),
    input, cached, uncached: input - cached, output, reasoning: total(calls, "reasoningTokens"), visible: output - total(calls, "reasoningTokens"), raw: input + output, adjusted: input - cached + cached / 50 + output, priced: input - cached + cached / 50 + 4 * output,
    // The answers and their repairs. Calls that could have explored or answered are in neither.
    phases, exploringReasoning: phases[Phase.Exploration].reasoning, answerReasoning: phases[Phase.Answer].reasoning + phases[Phase.Repair].reasoning,
    failures, failedAt: pathOf(failures, separated?.used.refused ?? 0),
    cents: cents(calls), coldCents: cents(calls, true), seconds: Math.max(...record.units.map(({ ms }) => ms)) / 1000,
    withoutUsage: count(calls, ({ usage }) => usage === null), repairs: phases[Phase.Repair].calls, cutOff: count(calls, ({ cutOff }) => cutOff), retries: count(calls, ({ isRetry }) => isRetry),
    lost, completed: results.length - lost, unresolved: count(results, result => result?.status === SeedStatus.Unresolved) - count(results, result => result?.status === SeedStatus.Unresolved && LOST.test(result.reason ?? "")),
    questions: results.flatMap(result => result?.outputs ?? []).filter(({ type }) => type === "review").length,
    // Why the exploration ended, and what became of the whole.
    stopped: error ? `failed: ${error.split(":")[0]}` : (units[0]?.ending?.limit ?? "the model was done"), error, separated,
  }
}
type Measured = ReturnType<typeof measure>

function judge(record: RunRecord) {
  return scoreRun(record, corpus, labels).expectations.map(({ topic, expected, outcome, asked, decided, evidence, association, reviews, interference }) => ({
    scenario: record.scenario, repeat: record.repeat, topic, expected, outcome, asked, decided, isPath: association !== null, found: association?.finding.startsWith("found") ?? false, unnecessary: reviews.unnecessary, interference: interference.length,
    required: evidence.filter(({ need }) => need === "required").map(({ role, stages }) => ({ role, ...stages })),
  }))
}
type Item = ReturnType<typeof judge>[number]

// ---- One arm

function qualityOf(items: Item[]) {
  const required = items.flatMap(({ required }) => required)
  const paths = items.filter(({ isPath }) => isPath)
  const links = paths.filter(({ required }) => required.some(({ role }) => role === "link"))
  const isOpen = (item: Item, isLink: boolean) => item.required.filter(({ role }) => (role === "link") === isLink).every(({ opened }) => opened)
  const reached = links.filter(item => isOpen(item, true))
  const asks = items.filter(({ expected }) => expected === Expected.Ask)
  const nones = items.filter(({ expected }) => expected === Expected.None)
  const uncertain = items.filter(({ expected }) => expected === Expected.Uncertain)
  const whole = items.filter(({ required }) => required.length > 0)
  const complete = whole.filter(({ required }) => required.every(({ opened }) => opened))
  return {
    expectations: items.length, pass: count(items, ({ outcome }) => outcome === Outcome.Pass), partial: count(items, ({ outcome }) => outcome === Outcome.Partial), fail: count(items, ({ outcome }) => outcome === Outcome.Fail), reader: count(items, ({ outcome }) => outcome === Outcome.Reader), undecided: count(items, ({ decided }) => !decided),
    askPassed: `${count(asks, ({ outcome }) => outcome === Outcome.Pass)}/${asks.length}`, nonePassed: `${count(nones, ({ outcome }) => outcome === Outcome.Pass)}/${nones.length}`, uncertainPassed: `${count(uncertain, ({ outcome }) => outcome === Outcome.Pass)}/${uncertain.length}`, uncertainToReader: count(uncertain, ({ outcome }) => outcome === Outcome.Reader),
    missedQuestions: `${count(asks, ({ asked }) => !asked)}/${asks.length}`, needlessQuestions: `${count(nones, ({ asked }) => asked)}/${nones.length}`, unnecessary: add(items.map(({ unnecessary }) => unnecessary)), interference: add(items.map(({ interference }) => interference)),
    required: required.length, returned: count(required, ({ retrieved }) => retrieved), opened: count(required, ({ opened }) => opened), presented: count(required, ({ visible }) => visible === true), forItsSeed: count(required, ({ forItsSeeds }) => forItsSeeds === true), cited: count(required, ({ adopted }) => adopted),
    openedByModel: count(required, ({ openedBy }) => openedBy === "agent"),
    complete: `${complete.length}/${whole.length}`, passOfComplete: `${count(complete, ({ outcome }) => outcome === Outcome.Pass)}/${complete.length}`,
    paths: `${count(paths, ({ found }) => found)}/${paths.length}`, middleOpened: `${reached.length}/${links.length}`, endOpenedAfterMiddle: `${count(reached, item => isOpen(item, false))}/${reached.length}`,
  }
}

// What the cached share of the input has to be, so that this arm costs no more than the other one as billed. Null if no share
// is enough.
function sharesFor(own: Measured[], other: Measured[]) {
  const [input, output] = [add(own.map(({ input }) => input)), add(own.map(({ output }) => output))]
  const target = (add(other.map(({ cents }) => cents)) / other.length) * own.length
  // cents = 100 * (input * (share * cached + (1 - share) * uncached) + output * price) / 1e6
  const share = (input * price.uncachedInput + output * price.output - (target * 1e6) / 100) / (input * (price.uncachedInput - price.cachedInput))
  return share > 1 ? null : Math.max(0, share)
}

const recorded: RunRecord[] = (
  await Promise.all(values.in.split(",").map(async dir => Promise.all((await readdir(`${dir}/runs`)).filter(name => name.endsWith(".json")).sort().map(name => Bun.file(`${dir}/runs/${name}`).json()))))
).flat().filter(({ comparison }: RunRecord) => comparison && (!values.experiment || values.experiment.split(",").includes(comparison.experiment)))
checkIdentities(recorded)
const arms = new Map([...Map.groupBy(recorded, ({ comparison }) => comparison!.arm)].map(([arm, own]) => {
  return [arm, { measured: own.map(measure), items: own.flatMap(judge) }]
}))
const reference = arms.get(values.reference)
if (!reference) throw new Error(`There is no arm ${values.reference}`)
type Arm = typeof reference

const caseCounts = ({ items }: Arm): CaseCount[] => [...Map.groupBy(items, ({ scenario }) => scenario)].map(([scenario, own]) => ({ scenario, family: familyOf.get(scenario) ?? scenario, expectations: own.length, pass: count(own, ({ outcome }) => outcome === Outcome.Pass) }))
const NUMBERS = ["calls", "raw", "adjusted", "priced", "input", "cached", "uncached", "output", "reasoning", "visible", "exploringReasoning", "answerReasoning", "cents", "coldCents", "seconds", "rounds", "questions"] as const

// Failed calls by what they were for and how they ended.
function failuresOf(measured: Measured[]) {
  const all = measured.flatMap(run => run.failures.map(failure => ({ ...failure, run })))
  return [...Map.groupBy(all, ({ role, outcome }) => `${role}|${outcome}`)].map(([key, own]) => {
    const runs = [...new Set(own.map(({ run }) => run))]
    const [role, outcome] = key.split("|") as [string, CallOutcome]
    return { role, outcome, calls: own.length, withoutUsage: count(own, ({ hasUsage }) => !hasUsage), longestSeconds: Math.max(...own.map(({ seconds }) => seconds ?? 0)), runs: runs.length, runsWithLoss: count(runs, ({ lost }) => lost > 0) }
  }).toSorted((a, b) => b.calls - a.calls || a.role.localeCompare(b.role))
}

// Every run with a lost Seed once, by all that failed in it.
const lossesOf = (measured: Measured[]) =>
  [...Map.groupBy(measured.filter(({ lost }) => lost > 0), ({ failedAt }) => failedAt)].map(([failedAt, own]) => ({ failedAt, runs: own.length, lost: add(own.map(({ lost }) => lost)), seeds: add(own.map(({ seeds }) => seeds)) })).toSorted((a, b) => b.lost - a.lost || a.failedAt.localeCompare(b.failedAt))

const summary = Object.fromEntries([...arms].toSorted(([a], [b]) => Number(b === values.reference) - Number(a === values.reference) || a.localeCompare(b)).map(([name, arm]) => {
  const { measured, items } = arm
  const total = (field: { [K in keyof Measured]: Measured[K] extends number ? K : never }[keyof Measured]) => add(measured.map(run => run[field]))
  const quality = qualityOf(items)
  const configured = measured[0]!.separated?.configured ?? null
  const limitOf = (run: Measured) => (configured?.counts === "raw" ? run.raw : configured?.counts === "adjusted" ? run.adjusted : run.priced)
  const own = caseCounts(arm)
  const base = caseCounts(reference)
  const placesOf = (runs: Measured[]) => runs.map(({ scenario, repeat }) => `${scenario} ${repeat}`).toSorted().join()
  // Totals say something only over the same cases, each as often.
  const isComparable = placesOf(measured) === placesOf(reference.measured)
  const pairs = measured.flatMap(run => reference.measured.filter(({ scenario, repeat }) => scenario === run.scenario && repeat === run.repeat).map(other => ({ run, other })))
  const ratio = (field: "answerReasoning" | "exploringReasoning") => (name === values.reference || add(pairs.map(({ other }) => other[field])) === 0 ? null : intervalOf(pairs.map(({ run, other }) => ({ scenario: run.scenario, own: run[field], other: other[field] }))))
  return [name, {
    runs: measured.length, cases: own.length, configured, quality,
    // What the arm took of its own allowance, in the units that this allowance counts. Calls without usage are missing in it, so
    // for a run with one it is a lower bound.
    allowance: configured && { ...overspend(measured.map(limitOf), configured.tokens), refused: add(measured.map(({ separated }) => separated?.used.refused ?? 0)), runsWithRefusal: count(measured, ({ separated }) => (separated?.used.refused ?? 0) > 0), runsWithoutUsage: count(measured, ({ withoutUsage }) => withoutUsage > 0), cents: configured.counts === "price" ? overspend(measured.map(({ cents }) => cents), 100 * configured.tokens * USD_PER_UNIT) : null },
    phases: Object.fromEntries(PHASES.map(phase => [phase, Object.fromEntries((["calls", "withoutUsage", "input", "cached", "output", "reasoning", "cents"] as const).map(field => [field, add(measured.map(run => run.phases[phase][field]))]))])),
    failures: failuresOf(measured), losses: lossesOf(measured),
    ends: Object.fromEntries([...Map.groupBy(measured, ({ stopped }) => stopped)].map(([why, runs]) => [why, runs.length])),
    answersEnded: Object.fromEntries([...Map.groupBy(measured.flatMap(({ separated }) => separated?.answers ?? []), ({ ending }) => ending)].map(([why, all]) => [why, all.length])), repairsSkipped: count(measured, ({ separated }) => separated?.repairSkipped ?? false),
    completion: { seeds: total("seeds"), lost: total("lost"), runsWithLoss: count(measured, ({ lost }) => lost > 0), unresolved: total("unresolved"), cutOff: total("cutOff"), repairs: total("repairs"), retries: total("retries"), timeouts: count(measured, ({ error }) => error?.startsWith("timeout") ?? false), withoutUsage: total("withoutUsage") },
    cost: { cacheShare: total("cached") / total("input"), centsPerPass: total("cents") / Math.max(1, quality.pass), centsPerSeed: total("cents") / Math.max(1, total("completed")), shareToMatchReference: name === values.reference ? null : sharesFor(measured, reference.measured) },
    perRun: Object.fromEntries(NUMBERS.map(field => [field, describe(measured.map(run => run[field]))])),
    weighed: weigh(own), answerReasoning: ratio("answerReasoning"), exploringReasoning: ratio("exploringReasoning"),
    // The gain of the family that adds most, and what is left without it.
    ...(isComparable && name !== values.reference && (() => {
      const without = leaveOneOut(own, base)
      const gainOf = ({ own, other }: (typeof without)[number]) => own.pass - other.pass
      const [least, most] = [without.toSorted((a, b) => gainOf(a) - gainOf(b))[0]!, without.toSorted((a, b) => gainOf(b) - gainOf(a))[0]!]
      return { concentration: { gain: add(own.map(({ pass }) => pass)) - add(base.map(({ pass }) => pass)), withoutBestFamily: gainOf(least), withoutWorstFamily: gainOf(most), familiesBetter: count(base, entry => own.find(({ scenario }) => scenario === entry.scenario)!.pass > entry.pass), familiesWorse: count(base, entry => own.find(({ scenario }) => scenario === entry.scenario)!.pass < entry.pass) }, ...(!values.aggregates && { byFamily: without.map(({ family, own, other }) => ({ without: family, own: own.pass, reference: other.pass })) }) }
    })()),
    ...(!values.aggregates && { byCase: own, byTopic: Object.fromEntries([...Map.groupBy(items, ({ scenario, topic }) => `${scenario} / ${topic}`)].map(([key, all]) => [key, all.map(({ outcome }) => outcome)])), runsOfThisArm: measured }),
  }]
}))

// ---- Write

const table = (header: string[], rows: (string | number)[][]) => [`| ${header.join(" | ")} |`, `|${header.map((_, column) => (column === 0 ? "---" : "---:")).join("|")}|`, ...rows.map(row => `| ${row.join(" | ")} |`)].join("\n")
const whole = (value: number) => Math.round(value).toLocaleString("en-US")
const percent = (value: number) => `${(100 * value).toFixed(0)}%`
const spread = (interval: ReturnType<typeof intervalOf> | null) => (interval ? `${interval.ratio.toFixed(2)} (${interval.low.toFixed(2)}–${interval.high.toFixed(2)})` : "–")
const list = (counts: Record<string, number>) => Object.entries(counts).toSorted(([, a], [, b]) => b - a).map(([what, many]) => `${what} ${many}`).join(", ") || "–"
const entries = Object.entries(summary)
const rows = (row: (arm: (typeof summary)[string]) => (string | number)[]) => entries.map(([name, arm]) => [`\`${name}\``, ...row(arm)])
const at = (arm: (typeof summary)[string], field: (typeof NUMBERS)[number]) => arm.perRun[field]!
const markdown = [
  `# ${[...new Set(recorded.map(({ comparison }) => comparison!.experiment))].join(", ")}`,
  `Written by scripts/experiment-separation-report.ts. Reference: \`${values.reference}\`. Code: ${[...new Set(recorded.map(({ provenance }) => (provenance as { commit?: string }).commit?.slice(0, 7) ?? "unknown"))].join(", ")}. One run is one group of Seeds. Cost is the list price off-peak. Ratios have 95% bootstrap intervals over whole cases.`,
  "## Outcomes", table(["Arm", "Runs", "Pass", "Partial", "Fail", "Reader", "Ask", "None", "Uncertain", "Missed questions", "Needless questions", "By scenario", "By family", "Net gain", "without the best family", "Scenarios better, worse"],
    rows(({ runs, quality: q, weighed, ...rest }) => { const c = (rest as { concentration?: { gain: number; withoutBestFamily: number; familiesBetter: number; familiesWorse: number } }).concentration; return [runs, `${q.pass}/${q.expectations}`, q.partial, q.fail, q.reader, q.askPassed, q.nonePassed, q.uncertainPassed, q.missedQuestions, q.needlessQuestions, percent(weighed.byScenario), percent(weighed.byFamily), c?.gain ?? "–", c?.withoutBestFamily ?? "–", c ? `${c.familiesBetter}, ${c.familiesWorse}` : "–"] })),
  "## How far the required evidence got", table(["Arm", "Required", "Returned", "Opened", "by the model", "For its Seed", "Presented", "Cited", "All of it opened", "Pass of these", "Middle record opened", "End opened after it", "Paths found"],
    rows(({ quality: q }) => [q.required, q.returned, q.opened, q.openedByModel, q.forItsSeed, q.presented, q.cited, q.complete, q.passOfComplete, q.middleOpened, q.endOpenedAfterMiddle, q.paths])),
  "## Allowance and use, per group", "An allowance refuses a call once it is used up. A call that has started is never stopped by it, so a run can go beyond it: it is a soft admission budget and no ceiling. Units: raw counts every token as one, adjusted a cached one as a fiftieth, price also an output token as four.",
  table(["Arm", "Allowance", "Call limit", "Calls, mean", "max", "Used, mean", "median", "P95", "max", "Runs beyond it", "beyond, mean of these", "max", "all together", "Calls refused", "Runs with unknown usage"],
    rows(arm => { const a = arm.allowance; return a && arm.configured ? [`${whole(arm.configured.tokens)} ${arm.configured.counts}`, arm.configured.calls, at(arm, "calls").mean.toFixed(1), at(arm, "calls").max, whole(a.mean), whole(a.median), whole(a.p95), whole(a.max), `${a.over}/${a.runs}`, whole(a.meanOver), whole(a.maxOver), whole(a.totalOver), a.refused, a.runsWithoutUsage] : ["as named", "as named", at(arm, "calls").mean.toFixed(1), at(arm, "calls").max, ...Array(9).fill("–")] })),
  ...(entries.some(([, { allowance }]) => allowance?.cents) ? ["### The same in cents, where the allowance counts by price", table(["Arm", "Allowance", "Spent, mean", "median", "P95", "max", "Runs beyond it", "beyond, mean of these", "max", "all together", "share of all that was spent"],
    entries.flatMap(([name, { allowance, configured }]) => { const c = allowance?.cents; return c ? [[`\`${name}\``, (100 * configured!.tokens * USD_PER_UNIT).toFixed(3), c.mean.toFixed(3), c.median.toFixed(3), c.p95.toFixed(3), c.max.toFixed(3), `${c.over}/${c.runs} (${percent(c.over / c.runs)})`, c.meanOver.toFixed(3), c.maxOver.toFixed(3), c.totalOver.toFixed(2), `${(100 * c.totalOver / c.total).toFixed(1)}%`]] : [] }))] : []),
  "## Money and time, per group", table(["Arm", "¢, mean", "median", "min", "max", "SD", "P95", "¢ without cache", "Cached share of input", "¢ per pass", "¢ per completed Seed", "Cached share to match", "Seconds, mean", "P95", "max"],
    rows(arm => { const c = at(arm, "cents"); return [c.mean.toFixed(2), c.median.toFixed(2), c.min.toFixed(2), c.max.toFixed(2), (c.sd ?? 0).toFixed(2), c.p95.toFixed(2), at(arm, "coldCents").mean.toFixed(2), percent(arm.cost.cacheShare), arm.cost.centsPerPass.toFixed(2), arm.cost.centsPerSeed.toFixed(2), arm.cost.shareToMatchReference === null ? "–" : percent(arm.cost.shareToMatchReference), at(arm, "seconds").mean.toFixed(0), at(arm, "seconds").p95.toFixed(0), at(arm, "seconds").max.toFixed(0)] })),
  "## By phase, per group", "What a call was for, whether or not it succeeded. *Either* had tools and could have explored or answered, and failed before it showed which. The parts of every run add up to its whole.",
  table(["Arm", "Rounds", "Reasoning, all", ...PHASES, "Visible output"], rows(arm => [at(arm, "rounds").mean.toFixed(1), whole(at(arm, "reasoning").mean), ...PHASES.map(phase => whole(arm.phases[phase]!.reasoning! / arm.runs)), whole(at(arm, "visible").mean)])),
  table(["Arm", "¢, all", ...PHASES, "Ratio of reasoning, exploration", "answer and repair"], rows(arm => [at(arm, "cents").mean.toFixed(2), ...PHASES.map(phase => (arm.phases[phase]!.cents! / arm.runs).toFixed(2)), spread(arm.exploringReasoning), spread(arm.answerReasoning)])),
  "## How it ended", table(["Arm", "Exploration ended by", "Separate answers", "Lost Seeds", "Runs with a loss", "Left open by the model", "Cut off", "Repairs", "Repairs skipped", "Timeouts", "Calls without usage"],
    rows(({ ends, answersEnded, completion: c, repairsSkipped }) => [list(ends), list(answersEnded), `${c.lost}/${c.seeds}`, c.runsWithLoss, c.unresolved, c.cutOff, c.repairs, repairsSkipped, c.timeouts, c.withoutUsage])),
  "## Failed calls", "Where a call failed, not why. An answer to all Seeds is joint. A call that a budget refused never started and is not in here.",
  table(["Arm", "The call was for", "It ended as", "Calls", "without usage", "Longest, seconds", "Runs", "Runs that lost Seeds"], entries.flatMap(([name, { failures }]) => failures.map(f => [`\`${name}\``, f.role, f.outcome, f.calls, f.withoutUsage, f.longestSeconds.toFixed(0), f.runs, f.runsWithLoss]))),
  "## Lost Seeds by the failures of their run", `Each run with a loss once, with all its failures in the order in which the calls started. "${REFUSED}" stands last, because the record does not say when.`,
  table(["Arm", "Failures of the run", "Runs", "Lost Seeds"], entries.flatMap(([name, { losses }]) => losses.map(l => [`\`${name}\``, l.failedAt, l.runs, `${l.lost}/${l.seeds}`]))),
].join("\n\n") + "\n"
const report = { note: "Written by scripts/experiment-separation-report.ts from recorded runs. Tokens are reported by the vendor, cost is the off-peak list price.", reference: values.reference, arms: summary }
await Bun.write(`${values.out}.json`, `${JSON.stringify(report, (_, value) => (typeof value === "number" && !Number.isInteger(value) ? Number(value.toPrecision(4)) : value))}\n`)
await Bun.write(`${values.out}.md`, markdown)
console.log(markdown)

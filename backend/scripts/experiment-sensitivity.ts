// Reads a result of scripts/experiment-report.ts and shows what a total hides: which cases a gain comes from, what is left
// without one of them, and which resources each arm really used. Works from the committed file alone.
//
//   bun scripts/experiment-sensitivity.ts --in <report.json> --out <file without extension> [--arms <arm>,<arm>] [--families <case>+<case>,…]
//
// `--families` names cases that are variations of each other. Every other case is a family of its own.
import { parseArgs } from "node:util"
import { z } from "zod"
import { add, type CaseCount, leaveOneOut, weigh } from "./experiment-statistics"

const { values } = parseArgs({ options: { in: { type: "string" }, out: { type: "string" }, arms: { type: "string" }, families: { type: "string" } } })
if (!values.in || !values.out) throw new Error("--in and --out are required")
const Run = z.object({ scenario: z.string(), repeat: z.number(), calls: z.number(), cached: z.number(), uncached: z.number(), output: z.number(), reasoning: z.number(), cents: z.number(), coldCents: z.number(), concurrentMs: z.number() })
const Report = z.object({ reference: z.string(), arms: z.record(z.string(), z.object({ byCase: z.record(z.string(), z.object({ expectations: z.number(), pass: z.number() })), runsOfThisArm: Run.array() })) })
const { reference, arms } = Report.parse(await Bun.file(values.in).json())
const families = new Map((values.families?.split(",") ?? []).flatMap(family => family.split("+").map(name => [name, family] as const)))
const familyOf = (scenario: string) => families.get(scenario) ?? scenario

// The defaults of the product for one unit, from src/composition/options.ts.
const PRODUCT = { calls: 10, tokens: 60_000 }
// What a cached token counts for in the arms that weigh it. All other tokens count as one, so this is no price.
const CACHED_WEIGHT = 1 / 50

const rowsOf = (arm: string): (CaseCount & { topic: string })[] =>
  Object.entries(arms[arm]!.byCase).map(([key, { expectations, pass }]) => {
    const [scenario, topic] = key.split(" / ") as [string, string]
    return { scenario, topic, family: familyOf(scenario), expectations, pass }
  })
const byScenario = (arm: string): CaseCount[] =>
  [...Map.groupBy(rowsOf(arm), ({ scenario }) => scenario)].map(([scenario, own]) => ({ scenario, family: familyOf(scenario), expectations: add(own.map(({ expectations }) => expectations)), pass: add(own.map(({ pass }) => pass)) }))

const runsOf = (arm: string) => arms[arm]!.runsOfThisArm
// Only arms that ran every case as often as the reference can be compared by their totals.
const compared = (values.arms?.split(",") ?? Object.keys(arms)).filter(arm => arm !== reference && arms[arm] && runsOf(arm).length === runsOf(reference).length)
const ratio = (arm: string, field: "cents" | "coldCents" | "reasoning", without?: string) => {
  const totalOf = (name: string) => add(runsOf(name).filter(({ scenario }) => without === undefined || familyOf(scenario) !== without).map(run => run[field]))
  return totalOf(arm) / totalOf(reference)
}

const table = (header: string[], rows: (string | number)[][]) => [`| ${header.join(" | ")} |`, `|${header.map((_, column) => (column === 0 ? "---" : "---:")).join("|")}|`, ...rows.map(row => `| ${row.join(" | ")} |`)].join("\n")
const whole = (value: number) => Math.round(value).toLocaleString("en-US")
const mean = (numbers: number[]) => add(numbers) / numbers.length
const percent = (value: number) => `${(100 * value).toFixed(0)}%`
const points = (value: number) => `${value >= 0 ? "+" : "−"}${Math.abs(100 * value).toFixed(0)}`
const over = (numbers: number[], limit: number) => `${numbers.filter(number => number > limit).length}/${numbers.length}`

const resources = Object.keys(arms).map(arm => {
  const runs = runsOf(arm)
  const calls = runs.map(run => run.calls)
  const raw = runs.map(run => run.cached + run.uncached + run.output)
  const adjusted = runs.map(run => run.uncached + run.cached * CACHED_WEIGHT + run.output)
  return { arm, runs: runs.length, calls: { mean: mean(calls), max: Math.max(...calls), over: over(calls, PRODUCT.calls) }, raw: { mean: mean(raw), max: Math.max(...raw), over: over(raw, PRODUCT.tokens) }, adjusted: { mean: mean(adjusted), max: Math.max(...adjusted), over: over(adjusted, PRODUCT.tokens) }, cents: mean(runs.map(run => run.cents)), coldCents: mean(runs.map(run => run.coldCents)), seconds: mean(runs.map(run => run.concurrentMs)) / 1000 }
})
const sensitivity = compared.map(arm => {
  const [own, other] = [byScenario(arm), byScenario(reference)]
  const gains = other.map(base => ({ scenario: base.scenario, gain: own.find(({ scenario }) => scenario === base.scenario)!.pass - base.pass }))
  return {
    arm, own: weigh(own), reference: weigh(other), gains,
    topics: rowsOf(reference).map(base => ({ ...base, own: rowsOf(arm).find(row => row.scenario === base.scenario && row.topic === base.topic)!.pass })),
    without: leaveOneOut(own, other).map(row => ({ ...row, cost: ratio(arm, "cents", row.family), coldCost: ratio(arm, "coldCents", row.family), reasoning: ratio(arm, "reasoning", row.family) })),
  }
})

const markdown = [
  "# What the totals hide", `Written by scripts/experiment-sensitivity.ts from \`${values.in.split("/").at(-1)}\`. Reference: \`${reference}\`.`,
  "## Resources of one group of Seeds",
  "All calls and tokens of a run, whichever limit they counted against. The limits of the product for one unit are 10 calls and 60,000 tokens. *Adjusted* counts a cached token as a fiftieth, and every other token, also of output, as one. It is no price.",
  table(["Arm", "Runs", "Calls, mean", "max", "over 10", "Raw tokens, mean", "max", "over 60,000", "Adjusted, mean", "max", "over 60,000", "¢ billed", "¢ without cache", "Seconds"],
    resources.map(({ arm, runs, calls, raw, adjusted, cents, coldCents, seconds }) => [arm, runs, calls.mean.toFixed(1), calls.max, calls.over, whole(raw.mean), whole(raw.max), raw.over, whole(adjusted.mean), whole(adjusted.max), adjusted.over, cents.toFixed(2), coldCents.toFixed(2), seconds.toFixed(0)])),
  ...sensitivity.flatMap(({ arm, own, reference: base, gains, topics, without }) => [
    `## \`${arm}\` against \`${reference}\``,
    table(["Weighted by", "Independent units", `\`${reference}\``, `\`${arm}\``, "Points"], [
      ["Expectation", base.expectations, percent(base.byExpectation), percent(own.byExpectation), points(own.byExpectation - base.byExpectation)],
      ["Scenario", base.scenarios, percent(base.byScenario), percent(own.byScenario), points(own.byScenario - base.byScenario)],
      ["Family of scenarios", base.families, percent(base.byFamily), percent(own.byFamily), points(own.byFamily - base.byFamily)],
    ]),
    "An expectation counts once per run, so repetitions are in the first row and are no independent observations.",
    table(["Scenario", "Topic", `\`${reference}\``, `\`${arm}\``, "Gain"], topics.map(row => [row.scenario, row.topic, `${row.pass}/${row.expectations}`, `${row.own}/${row.expectations}`, row.own - row.pass])),
    `Net gain ${add(gains.map(({ gain }) => gain))}: ${gains.toSorted((a, b) => b.gain - a.gain).map(({ scenario, gain }) => `${scenario} ${gain}`).join(", ")}.`,
    table(["Without the family", `\`${reference}\``, `\`${arm}\``, "Net gain", "Points by scenario", "Billed cost", "Cost without cache", "Reasoning"],
      without.map(row => [row.family, `${row.other.pass}/${row.other.expectations}`, `${row.own.pass}/${row.own.expectations}`, row.own.pass - row.other.pass, points(row.own.byScenario - row.other.byScenario), row.cost.toFixed(2), row.coldCost.toFixed(2), row.reasoning.toFixed(2)])),
  ]),
].join("\n\n") + "\n"
const round = (_: string, value: unknown) => (typeof value === "number" && !Number.isInteger(value) ? Number(value.toPrecision(4)) : value)
await Bun.write(`${values.out}.json`, `${JSON.stringify({ from: values.in.split("/").at(-1), reference, resources, sensitivity }, round)}\n`)
await Bun.write(`${values.out}.md`, markdown)
console.log(markdown)

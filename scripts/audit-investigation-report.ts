// The readable form of the audit. It adds no number that the JSON lacks.
import type { Audit, Described } from "./audit-investigation"

const table = (header: string[], rows: (string | number)[][]) =>
  [`| ${header.join(" | ")} |`, `|${header.map((_, column) => (column === 0 ? "---" : "---:")).join("|")}|`, ...rows.map(row => `| ${row.map(cell => String(cell).replaceAll("|", "\\|")).join(" | ")} |`)].join("\n")
const whole = (value: number) => Math.round(value).toLocaleString("en-US")
const percent = (value: number | null) => (value === null ? "–" : `${(value * 100).toFixed(1)}%`)
const cents = (dollars: number) => `${(dollars * 100).toFixed(3)} ¢`
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`
const spread = (values: Described, format: (value: number) => string = whole) =>
  values ? [values.n, ...[values.mean, values.median, values.min, values.max].map(format), values.deviation === null ? "–" : format(values.deviation), format(values.p95)] : [0, "–", "–", "–", "–", "–", "–"]
const SPREAD = ["n", "mean", "median", "min", "max", "SD", "P95"]

type Group = Audit["groups"][string]

function renderGroup(name: string, group: Group, readBy: string): string {
  const { operations, total, perUnit, composition, growth, retrieval, evidence, quality, losses } = group
  const rates = Object.keys(total.cost)
  const row = (label: string, usage: Group["total"]) => [
    label, usage.calls, usage.retries, usage.failed, usage.cutOff, whole(usage.inputTokens), whole(usage.cachedInputTokens), whole(usage.uncachedInputTokens), whole(usage.outputTokens), whole(usage.reasoningTokens),
    ...rates.map(rate => cents(usage.cost[rate]!.total)), percent(usage.cost[rates[0]!]!.total / total.cost[rates[0]!]!.total), usage.latencyMs ? `${seconds(usage.latencyMs.median)} / ${seconds(usage.latencyMs.p95)}` : "–", usage.callsWithoutUsage,
  ]
  const local = Object.entries(operations).filter(([, { inputTokens, callsWithoutUsage, calls }]) => inputTokens === 0 && callsWithoutUsage === calls)
  const off = total.cost[rates[0]!]!
  const parts = Object.entries(composition.all.parts)
  const steps = Object.keys(composition.byOperation)
  const qualityRows = (groups: Record<string, Group["quality"]["all"]>) =>
    Object.entries(groups).map(([key, { expectations, pass, partial, fail, needsAReader, associations, associationsFound, labelledEvidence, returned, shown, adopted }]) => [
      key, expectations, pass, partial, fail, needsAReader, associations ? `${associationsFound}/${associations}` : "–", `${returned}/${labelledEvidence}`, `${shown}/${labelledEvidence}`, `${adopted}/${labelledEvidence}`,
    ])
  const QUALITY = ["Expectations", "Pass", "Partial", "Fail", "Needs a reader", "Associations found", "Evidence returned", "Evidence shown", "Evidence adopted"]
  return [
    `## ${name}`,
    `${group.runs} runs, ${group.units} units, ${group.seeds} Seeds. ${group.unitsWithoutOutcome} units have no recorded outcome.`,
    "### Tokens and cost by operation and model",
    table(["Operation | model", "Calls", "Retries", "Failed", "of them cut off", "Input", "of it cached", "uncached", "Output", "of it reasoning", ...rates.map(rate => `List cost, ${rate}`), "Share of cost", "Latency median / P95", "Calls without usage"], [
      ...Object.entries(operations).filter(entry => !local.some(([key]) => key === entry[0])).map(([key, usage]) => row(key, usage)), row("All generation", total),
    ]),
    local.length > 0 ? `Local models report no usage and have no price: ${local.map(([key, { calls, latencyMs }]) => `${key}, ${calls} calls, median ${latencyMs ? Math.round(latencyMs.median) : "–"} ms`).join("; ")}.` : "",
    `Of the list cost, ${rates[0]}: output ${percent(off.output / off.total)}, uncached input ${percent(off.uncachedInput / off.total)}, cached input ${percent(off.cachedInput / off.total)}.`,
    "### Per unit",
    table(["Measure", ...SPREAD], [
      ["Generative calls", ...spread(perUnit.calls, value => value.toFixed(1))], ["Input tokens", ...spread(perUnit.inputTokens)], ["Cached input tokens", ...spread(perUnit.cachedInputTokens)],
      ["Output tokens", ...spread(perUnit.outputTokens)], ["Reasoning tokens", ...spread(perUnit.reasoningTokens)], ["List cost, off-peak", ...spread(perUnit.costOffPeak, cents)],
      ["Wall time", ...spread(perUnit.wallMs, seconds)], ["Model time", ...spread(perUnit.modelMs, seconds)], ["Search time, summed", ...spread(perUnit.searchMs, seconds)],
    ]),
    "### What the requests are made of",
    "Estimated tokens: the reported input tokens of each request, spread by characters.",
    table(["Part", "Estimated tokens", "All", ...steps], [
      ...parts.map(([part, { estimatedTokens, share }]) => [part, whole(estimatedTokens), percent(share), ...steps.map(step => percent(composition.byOperation[step]!.parts[part]!.share))]),
      ["Sent before, by the previous request", whole(composition.all.resentFromThePreviousRequest.estimatedTokens), percent(composition.all.resentFromThePreviousRequest.share), ...steps.map(step => percent(composition.byOperation[step]!.resentFromThePreviousRequest.share))],
    ]),
    "### Growth of the exploration request",
    table(["Round", ...SPREAD, "Cached"], growth.map(({ round, inputTokens, cachedShare }) => [round, ...spread(inputTokens), percent(cachedShare)])),
    "### Retrieval",
    table(["Measure", "Total", ...SPREAD], [
      ...Object.entries(retrieval.perUnit).map(([key, values]) => [key, whole(retrieval.totals[key]!), ...spread(values, value => value.toFixed(1))]),
      ["queries per Seed", "–", ...spread(retrieval.queriesPerSeed, value => value.toFixed(1))],
    ]),
    `Steps by who asked: ${Object.entries(retrieval.stepsByOrigin).map(([origin, count]) => `${origin} ${count}`).join(", ")}.`,
    table(["First by", "Beliefs returned", "of them adopted", "Beliefs opened", "of them adopted", "Labelled evidence returned", "Labelled evidence opened"],
      Object.entries(group.origins).map(([origin, { firstReturned, ofThemAdopted, firstOpened, openedAndAdopted }]) => [origin, firstReturned, ofThemAdopted, firstOpened, openedAndAdopted, quality.all.evidenceReturnedBy[origin] ?? 0, quality.all.evidenceOpenedBy[origin] ?? 0])),
    "### Evidence in the context",
    table(["Measure", "Value"], [
      ["Distinct records shown, Seeds left out", whole(evidence.shown)], ["of them adopted", `${whole(evidence.adopted)} (${percent(evidence.adoptedShare)})`], ["of them opened for several Seeds", `${whole(evidence.shared)} (${percent(evidence.sharedShare)})`],
      ["Characters of all appearances", whole(evidence.cumulativeChars)], ["Characters of each record once", whole(evidence.distinctChars)], ["Characters of adopted records once", whole(evidence.adoptedChars)], ["Times a record was sent, by characters", evidence.repetition?.toFixed(2) ?? "–"],
    ]),
    "### Endings",
    table(["Ending", "Units"], Object.entries(group.endings)),
    table(["Limit reached", "Units", "Tokens counted per unit", "of them cached input"], Object.entries(group.budget).map(([limit, { units, tokensPerUnit, cachedShare }]) => [limit, units, whole(tokensPerUnit), percent(cachedShare)])),
    `Exploration rounds: ${Object.entries(group.rounds).map(([rounds, units]) => `${rounds} in ${units}`).join(", ")}.`,
    table(["Result of a Seed", "Seeds"], Object.entries(group.verdicts)),
    "### Quality by category",
    "A case can have several categories. An expectation whose label is open is no hard gate. *Shown* means that a recorded request held the evidence.",
    table(["Category", ...QUALITY], qualityRows({ "**all**": quality.all, ...quality.byLabel, ...quality.byCategory })),
    "### Quality by case",
    table(["Case", ...QUALITY], qualityRows(quality.byScenario)),
    "### Expectations that were not met",
    `${losses.missed} of ${quality.all.expectations} expectations were not met in full. The table holds what the record shows. Several lines can hold for one, none is a proven cause, and none says that the reasoning was wrong. ${losses.withoutAnObservation} have no line.`,
    table(["What the record shows", "Expectations"], Object.entries(losses.observed)),
    Object.keys(losses.paths).length > 0 ? `Labelled paths of these: ${Object.entries(losses.paths).map(([path, count]) => `${path} (${count})`).join(", ")}.` : "",
    losses.readings ? `How ${readBy} read the answers. This is an interpretation:` : "",
    losses.readings ? table(["Reading", "Expectations"], Object.entries(losses.readings)) : "",
  ].filter(text => text !== "").join("\n\n")
}

export const render = (audit: Audit) =>
  [
    "# Audit of recorded investigations", audit.note,
    `Evaluation version ${audit.evaluationVersion}. Code of the runs: ${Object.entries(audit.code).map(([commit, runs]) => `${commit} (${runs} runs)`).join(", ")}. Prices from ${audit.prices.source}, checked on ${audit.prices.checked}.`,
    `Batches: ${Object.entries(audit.batches).map(([batch, { runs, comparison }]) => `${batch} (${runs} runs${comparison ? `, ${comparison.experiment}, arm ${comparison.arm}` : ""})`).join(", ")}. Repetitions are counted within a batch. Runs without an experiment are not paired.`,
    ...Object.entries(audit.groups).map(([name, group]) => renderGroup(name, group, audit.reader?.by === "person" ? "a person" : "an agent, not a person,")),
  ].join("\n\n") + "\n"

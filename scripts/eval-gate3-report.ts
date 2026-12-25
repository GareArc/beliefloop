// Turns the scores of all repetitions into a machine-readable result and a Markdown report. Both hold every repetition
// and every failure. They hold no request to a model and no answer of one beyond what was recorded as cognition.
import type { ForwardedCall } from "./eval-gate3-forwarder"
import type { Plan, StateRecord } from "./eval-gate3-run"
import type { Check, RepetitionScore, Totals } from "./eval-gate3-score"

export type ForwardedCalls = { ms: number; calls: ForwardedCall[] }
type Scored = { repetition: string; startedAt: string; score: RepetitionScore; invalid: Record<string, string>; records: StateRecord[]; forwarded: ForwardedCalls | null }

const count = <T>(items: T[], isCounted: (item: T) => boolean) => items.filter(isCounted).length
const verdict = ({ passed }: Pick<Check, "passed">) => (passed === null ? "not checked" : passed ? "pass" : "**fail**")
// A check without an occasion is neither, and it still keeps a state from passing.
export function verdictOn(checks: Check[]): string {
  const [failed, open] = [count(checks, ({ passed }) => passed === false), count(checks, ({ passed }) => passed === null)]
  const parts = [...(failed > 0 ? [`**${failed} failed**`] : []), ...(open > 0 ? [`${open} not checked`] : [])]
  return parts.length === 0 ? "pass" : `${parts.join(", ")} of ${checks.length}`
}
const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("\n", " ")
const minutes = (ms: number) => `${(ms / 60_000).toFixed(1)} min`

// What reached the vendor. An answer that several states shared was paid for once.
function vendorTotals({ calls }: ForwardedCalls) {
  const paid = calls.filter(({ reused }) => !reused)
  return [...Map.groupBy(paid, ({ model }) => model ?? "unknown")].map(([model, own]) => ({
    model,
    calls: own.length,
    failed: count(own, ({ status }) => status !== 200),
    tokens: own.reduce((sum, { totalTokens }) => sum + (totalTokens ?? 0), 0),
    unknownCalls: count(own, ({ totalTokens }) => totalTokens === null),
  }))
}

const summaryOf = ({ repetition, startedAt, score, invalid, records, forwarded }: Scored) => ({
  repetition,
  startedAt,
  // The states that the provider or the end of the process cut off, with the reason.
  invalid,
  ...score,
  durationMs: forwarded?.ms ?? null,
  vendor: forwarded && vendorTotals(forwarded),
  reusedAnswers: forwarded && count(forwarded.calls, ({ reused }) => reused),
  runtime: records.map(({ name, databases, identity, origin, ms, steps, problems, error, feedback, chosen, candidates, restarts }) => ({
    name,
    databases,
    origin: origin?.name ?? null,
    identity: identity && { core: identity.core.hash, memory: identity.memory.hash, search: identity.search },
    ms,
    steps,
    problems,
    error,
    feedback: feedback && { entry: feedback.entry, status: feedback.admission?.status ?? "pending" },
    chosen,
    restarts: restarts.length,
    candidates: Object.fromEntries([...Map.groupBy(candidates, ({ state }) => state)].map(([state, own]) => [state, own.length])),
  })),
})
type Repetition = ReturnType<typeof summaryOf>

export function reportOf(plan: Plan, scored: Scored[]) {
  const repetitions = scored.map(summaryOf)
  return { result: { plan, repetitions }, markdown: markdownOf(plan, repetitions) }
}

function markdownOf(plan: Plan, repetitions: Repetition[]): string {
  const names = [...new Set(repetitions.flatMap(({ states }) => states.map(({ name }) => name)))]
  const rows = (cells: string[][]) => cells.map(row => `| ${row.map(cell).join(" | ")} |`).join("\n")
  const table = (head: string[], body: string[][]) => `${rows([head, head.map(() => "---")])}\n${rows(body)}`
  const overview = names.map(name => [
    name,
    ...repetitions.map(({ states, invalid }) => {
      const state = states.find(state => state.name === name)
      if (!state) return "no record"
      if (invalid[name]) return "invalid"
      return `${verdictOn(state.checks)} · judged ${state.judged ?? "nothing"} · ${state.published.length} Tickets`
    }),
  ])
  const failures = repetitions.flatMap(({ repetition, group, states }) =>
    [{ name: "group", checks: group }, ...states].flatMap(({ name, checks }) => checks.filter(({ passed }) => passed === false).map(({ name: check, detail }) => [repetition, name, check, detail])),
  )
  return `# Gate 3 evaluation, group \`${plan.group}\`

${plan.isLocked ? "The locked inputs." : "**DEVELOPMENT material. This is no evidence for Gate 3.**"} Commit \`${plan.sha}\`${plan.isClean ? "" : " with uncommitted changes"}. Models file \`${plan.modelsHash}\`.

Settings that differ from the defaults of the product: ${Object.entries(plan.changedSettings).map(([name, { default: standard, used }]) => `\`${name}\` ${standard} → ${used}`).join(", ") || "none"}. Providers use the same model through a profile of their own, so that every state of a repetition gets the same extraction.

Every repetition that was started is listed. ${count(repetitions, ({ invalid }) => Object.keys(invalid).length > 0)} of ${repetitions.length} were aborted, and what they could not finish is invalid: neither passed nor failed. Every failure of a valid state is in the table of failed checks. ${count(repetitions, ({ passed }) => passed)} passed every check.

${table(["State", ...repetitions.map(({ repetition }) => repetition)], [["group", ...repetitions.map(({ group }) => verdictOn(group))], ...overview])}

## Failed checks

${failures.length === 0 ? "None." : table(["Repetition", "State", "Check", "Detail"], failures)}

${repetitions.map(repetition => sectionOf(repetition, table)).join("\n\n")}
`
}

function sectionOf({ repetition, startedAt, invalid, group, states, usage, vendor, reusedAnswers, durationMs, runtime }: Repetition, table: (head: string[], body: string[][]) => string): string {
  const checks = (own: Check[]) => table(["Check", "Result", "Detail"], own.map(check => [check.name, verdict(check), check.detail]))
  const list = (title: string, items: string[]) => (items.length === 0 ? "" : `\n\n${title}\n\n${items.map(item => `- ${item.replaceAll("\n", " ")}`).join("\n")}`)
  const ofState = ({ name, judged, published, formed, adopted, reasons, checks: own }: RepetitionScore["states"][number]) =>
    `### ${repetition} · ${name}

The Investigator judged \`${judged ?? "nothing"}\`.

${checks(own)}${list("Formed from the feedback:", formed.map(({ kind, claim, scope }) => `${kind}: ${claim} (${scope})`))}${list("Adopted:", adopted)}${list("Reasons:", reasons)}${list(
      "Tickets after the incoming change:",
      published.map(({ proposer, classification, question, restsOnReply, restsOnIncoming }) => `${proposer}, ${classification}, rests on the feedback: ${restsOnReply ? "yes" : "no"}, on the change: ${restsOnIncoming ? "yes" : "no"}. ${question}`),
    )}`
  const tokens = ({ known, unknownCalls }: Totals["tokens"]["totalTokens"]) => `${known}${unknownCalls > 0 ? ` and ${unknownCalls} calls unknown` : ""}`
  return `## ${repetition}

Started ${startedAt}${durationMs === null ? ", never ended" : `, took ${minutes(durationMs)}`}.${list("Aborted. Invalid states:", Object.entries(invalid).map(([name, reason]) => `${name}: ${reason}`))}

${checks(group)}

Usage as each state recorded it. An extraction that several states shared counts in each of them.

${table(["Role", "Model", "Calls", "Failed", "Unfinished", "Input", "Cached input", "Output", "Reasoning", "Total"], usage.map(({ role, model, calls, failed, unfinished, tokens: own }) => [role, model, String(calls), String(failed), String(unfinished), tokens(own.inputTokens), tokens(own.cachedInputTokens), tokens(own.outputTokens), tokens(own.reasoningTokens), tokens(own.totalTokens)]))}

Calls that reached the vendor, without ${reusedAnswers ?? "unknown"} shared answers${vendor ? "" : ". The process was stopped before it could save them"}:

${table(["Model", "Calls", "Failed", "Total tokens", "Calls without usage"], (vendor ?? []).map(({ model, calls, failed, tokens: total, unknownCalls }) => [model, String(calls), String(failed), String(total), String(unknownCalls)]))}

${table(["State", "From", "Core database", "Core hash at the start", "Took", "Feedback", "Candidates", "Restarts"], runtime.map(({ name, origin, databases, identity, ms, feedback, candidates, restarts }) => [name, origin ?? "empty", databases.core, identity?.core.slice(0, 16) ?? "", minutes(ms), feedback ? `${feedback.entry}, ${feedback.status}` : "none", Object.entries(candidates).map(([state, own]) => `${own} ${state}`).join(", ") || "none", String(restarts)]))}

${states.map(ofState).join("\n\n")}`
}

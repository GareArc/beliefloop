// The summary of an offline evaluation, what differs between two of them, and the report for a person. It holds names of
// invented records, codes and texts of the cases. No time, run ID or generated Belief ID gets in, so the same code on the
// same cases gives the same file.
import { z } from "zod"

const FORMAT = "beliefloop.offline-evaluation"
const VERSION = 1

// What code can tell without judging what a text means. Each of them fails the command.
export const FailureKind = {
  RunFailed: "run_failed",
  CallCap: "call_cap",
  UncoveredSeed: "uncovered_seed",
  // An answer or a recorded decision names what the run did not open.
  InvalidReference: "invalid_reference",
  // Code did not accept an answer for any other reason.
  RefusedAnswer: "refused_answer",
  // No read returned any of the records that the labels name.
  RetrievalMiss: "retrieval_miss",
  // A search could not be answered, so whether something was missed is unknown.
  RetrievalUnavailable: "retrieval_unavailable",
  MissingCitation: "missing_citation",
  // The labels expect no such output.
  UnsupportedOutput: "unsupported_output",
} as const
const Failure = z.strictObject({ kind: z.enum(FailureKind), role: z.string(), detail: z.string() })
export type Failure = z.infer<typeof Failure>

const Count = z.int().nonnegative()
// `unknownCalls` reported nothing. They are never counted as zero.
const Counter = z.strictObject({ known: Count, unknownCalls: Count })
const Usage = z.strictObject({ model: z.string(), purpose: z.string().nullable(), calls: Count, failed: Count, unfinished: Count, tokens: z.record(z.string(), Counter) })
export const Role = z.strictObject({
  role: z.string(),
  // Null if nothing was recorded, which is not the same as a run that found nothing.
  retrieval: z
    .strictObject({
      searches: Count,
      unanswered: Count,
      // The best rank that any search gave the record. Null if it was opened without a search.
      records: z.array(z.strictObject({ record: z.string(), stage: z.string(), rank: Count.nullable() })),
      // Null if the labels name no record or a search could not be answered.
      missed: z.array(z.string()).nullable(),
    })
    .nullable(),
  usage: z.array(Usage),
})
export type Role = z.infer<typeof Role>
const Output = z.strictObject({ kind: z.string(), about: z.string(), text: z.string(), cites: z.array(z.string()) })
export type Output = z.infer<typeof Output>
const CaseReport = z.strictObject({
  suite: z.string(),
  case: z.string(),
  roles: z.array(Role),
  outputs: z.array(Output),
  failures: z.array(Failure),
  // Where the result is not what a person expects. That is for a reader and fails nothing.
  observations: z.array(z.string()),
})
export type CaseReport = z.infer<typeof CaseReport>
export const Summary = z.strictObject({
  format: z.literal(FORMAT),
  version: z.literal(VERSION),
  code: z.strictObject({ commit: z.string(), dirty: z.boolean() }),
  configuration: z.strictObject({ model: z.string(), retrieval: z.string(), limits: z.json(), fingerprint: z.string() }),
  // `inputs` identifies the files of the suite, and `score` is what the scorer of the suite says.
  suites: z.array(z.strictObject({ suite: z.string(), inputs: z.string(), cases: z.array(z.string()), score: z.json() })),
  cases: z.array(CaseReport),
})
export type Summary = z.infer<typeof Summary>

const text = (value: unknown) => JSON.stringify(value)
const sorted = <T>(items: T[]): T[] => items.toSorted((a, b) => (text(a) < text(b) ? -1 : 1))

// Puts everything whose order means nothing in one order.
export const normalize = (summary: Omit<Summary, "format" | "version">): Summary =>
  Summary.parse({
    format: FORMAT,
    version: VERSION,
    ...summary,
    cases: sorted(summary.cases).map(({ roles, outputs, failures, observations, ...own }) => ({
      ...own,
      roles: sorted(roles.map(({ retrieval, ...role }) => ({ ...role, retrieval: retrieval && { ...retrieval, records: sorted(retrieval.records) } }))),
      outputs: sorted(outputs),
      failures: sorted(failures),
      observations: sorted(observations),
    })),
  })

type Change<T> = { removed: T[]; added: T[] }
function changeOf<T>(before: T[], after: T[]): Change<T> {
  const [old, now] = [new Set(before.map(text)), new Set(after.map(text))]
  return { removed: before.filter(item => !now.has(text(item))), added: after.filter(item => !old.has(text(item))) }
}
const PARTS = ["failures", "observations", "retrieval", "outputs", "usage"] as const
const partsOf = ({ roles, failures, observations, outputs }: CaseReport): Record<(typeof PARTS)[number], unknown[]> => ({
  failures,
  observations,
  // A run without a record of its reads is one entry of its own, never an empty list.
  retrieval: roles.flatMap(({ role, retrieval }): unknown[] => {
    if (!retrieval) return [{ role, retrieval: "unavailable" }]
    const { records, ...counts } = retrieval
    return [{ role, ...counts }, ...records.map(record => ({ role, ...record }))]
  }),
  outputs,
  usage: roles.flatMap(({ role, usage }) => usage.map(line => ({ role, ...line }))),
})

export function compare(baseline: Summary, current: Summary) {
  const identityOf = ({ code, configuration, suites }: Summary): Record<string, unknown> => ({ ...code, ...configuration, inputs: suites.map(({ suite, inputs }) => ({ suite, inputs })) })
  const [before, after] = [identityOf(baseline), identityOf(current)]
  const keyOf = (report: CaseReport) => `${report.suite}/${report.case}`
  const [old, now] = [baseline, current].map(({ cases }) => new Map(cases.map(report => [keyOf(report), report]))) as [Map<string, CaseReport>, Map<string, CaseReport>]
  const cases = [...old].flatMap(([id, report]) => {
    const other = now.get(id)
    if (!other || text(report) === text(other)) return []
    const [from, to] = [partsOf(report), partsOf(other)]
    return [{ case: id, ...Object.fromEntries(PARTS.map(part => [part, changeOf(from[part], to[part])])) as Record<(typeof PARTS)[number], Change<unknown>> }]
  })
  return {
    format: `${FORMAT}.diff`,
    version: VERSION,
    // What was not the same about the two runs. Anything but the code makes a comparison of results doubtful.
    identity: Object.keys(before).flatMap(field => (text(before[field]) === text(after[field]) ? [] : [{ field, baseline: before[field], current: after[field] }])),
    onlyInBaseline: [...old.keys()].filter(id => !now.has(id)),
    onlyInCurrent: [...now.keys()].filter(id => !old.has(id)),
    unchanged: [...old.keys()].filter(id => now.has(id)).length - cases.length,
    cases,
  }
}
export type Diff = ReturnType<typeof compare>

// ---- For a person

// What null says in each place. It is never a zero.
const NOTHING: Record<string, string> = { rank: "none, opened without a search", missed: "unknown", purpose: "not stated" }

function describe(entry: unknown): string {
  if (typeof entry === "string") return entry
  const fields = Object.entries(entry as object).map(([name, value]) => {
    if (name === "tokens") return `tokens ${Object.entries(value as Record<string, z.infer<typeof Counter>>).map(([kind, count]) => `${kind} ${show(count)}`).join(", ")}`
    return `${name} ${typeof value === "string" ? value : value === null ? NOTHING[name] : text(value)}`
  })
  return fields.join(" · ")
}
const show = ({ known, unknownCalls }: z.infer<typeof Counter>) =>
  unknownCalls === 0 ? String(known) : known === 0 ? `unknown (${unknownCalls} calls)` : `${known} + unknown (${unknownCalls} calls)`

export function reportSummary({ code, configuration, suites, cases }: Summary): string {
  const failures = cases.flatMap(report => report.failures.map(failure => `- ${report.suite}/${report.case}: ${describe(failure)}`))
  const observations = cases.flatMap(report => report.observations.map(observation => `- ${report.suite}/${report.case}: ${observation}`))
  return [
    `# Offline evaluation of ${code.commit.slice(0, 7)}${code.dirty ? " with local changes" : ""}`,
    `Model ${configuration.model}, retrieval ${configuration.retrieval}, configuration ${configuration.fingerprint}. The model is a script that reads the labels, so nothing here measures cognition.`,
    suites.map(({ suite, cases }) => `- ${suite}: ${cases.length} cases`).join("\n"),
    `## Deterministic failures: ${failures.length}`,
    ...(failures.length > 0 ? [failures.join("\n")] : []),
    `## Observations for a reader: ${observations.length}`,
    ...(observations.length > 0 ? [observations.join("\n")] : []),
  ].join("\n\n")
}

export function reportDiff({ identity, onlyInBaseline, onlyInCurrent, unchanged, cases }: Diff): string {
  const isDoubtful = identity.some(({ field }) => field !== "commit" && field !== "dirty")
  const list = (title: string, ids: string[]) => (ids.length > 0 ? [`${title}: ${ids.join(", ")}`] : [])
  return [
    "# Comparison with the baseline",
    `${cases.length} cases changed, ${unchanged} did not.`,
    ...(identity.length > 0 ? [`Not the same: ${identity.map(({ field, baseline, current }) => `${field} (${describe(baseline)} → ${describe(current)})`).join(", ")}.`] : []),
    ...(isDoubtful ? ["**The two runs do not differ in the code alone, so a difference below can come from that.**"] : []),
    ...list("Only in the baseline", onlyInBaseline),
    ...list("Only in the current run", onlyInCurrent),
    ...cases.map(({ case: id, ...parts }) =>
      [`## ${id}`, ...PARTS.flatMap(part => [...parts[part].removed.map(entry => `- ${part}: − ${describe(entry)}`), ...parts[part].added.map(entry => `- ${part}: + ${describe(entry)}`)])].join("\n"),
    ),
  ].join("\n\n")
}

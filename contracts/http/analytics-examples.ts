import type { ANALYTICS_OPERATIONS, AnalyzedRole, RunTotals, TrendInterval, UsageSourceKind, UsageTotals } from "./analytics"
import { NOT_SHOWN } from "./entity"
import type { Examples, NamedExamples } from "./examples"
import { USAGE_EXCLUDES } from "./models"

type Names = keyof typeof ANALYTICS_OPERATIONS
type Usage = UsageTotals
type Period = { from: string; to: string; timeZone: string }

const at = (minute: number, day = 20) => new Date(Date.UTC(2026, 11, day, 9, minute)).toISOString()
// The days of the story in Berlin, where a day begins at 23:00 UTC in winter. The records begin at 9:00 UTC of the 20th.
const DAYS = ["2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21"].map(day => `${day}T23:00:00.000Z`) as [string, string, string, string]
const period: Period = { from: DAYS[0], to: DAYS[3], timeZone: "Europe/Berlin" }
const computedAt = at(0, 21)
const recordedSince = at(0)

const answerOf = (part: "tickets" | "beliefs" | "sources" | "topics" | "runs" | "usage") => ({
  period,
  computedAt,
  coverage: { recordedSince, incomplete: [{ part, reason: "not_recorded_yet" as const, from: period.from, to: recordedSince }] },
  notShown: NOT_SHOWN,
})
// The 19th is before the first record, the 20th has all events, and the 21st is not over.
const bucketsOf = <T>(before: T, story: T, after: T) => [before, story, after].map((counts, index) => ({ from: DAYS[index]!, to: DAYS[index + 1]!, isPartial: true, ...counts }))
const trend = (part: Parameters<typeof answerOf>[0]) => ({ ...answerOf(part), interval: "day" as TrendInterval })
const query = { ...period, interval: "day" as const }

// The calls that the numbers of the usage are added up from: two roles, two models, one model without a price and one call
// whose answer named no tokens. One investigation looked at Beliefs from both sources, and one had no cause.
type Source = { kind: UsageSourceKind; name: string }
type Call = { role: AnalyzedRole; profile: string; taskId: string; sources: Source[]; model: string; tokens: { input: number; cached: number; output: number } | null; cost: number | null }
const FLASH = "deepseek/deepseek-flash"
const PRO = "deepseek/deepseek-pro"
const RULES: Source = { kind: "document", name: "upload-rules.md" }
const GATEWAY: Source = { kind: "repository", name: "acme/gateway" }
export const SAMPLE_CALLS: Call[] = [
  { role: "provider", profile: "extraction", taskId: "document-upload-rules-1", sources: [RULES], model: FLASH, tokens: { input: 2100, cached: 0, output: 180 }, cost: 0.0004 },
  { role: "provider", profile: "extraction", taskId: "pull-request-gateway-41", sources: [GATEWAY], model: FLASH, tokens: { input: 1900, cached: 1024, output: 140 }, cost: 0.0003 },
  { role: "investigator", profile: "expert", taskId: "investigate-1-1", sources: [RULES, GATEWAY], model: PRO, tokens: { input: 9120, cached: 4096, output: 830 }, cost: null },
  { role: "investigator", profile: "expert", taskId: "investigate-1-1", sources: [RULES, GATEWAY], model: PRO, tokens: null, cost: null },
  { role: "investigator", profile: "standard", taskId: "explore-1-investigator-1", sources: [], model: FLASH, tokens: { input: 3000, cached: 2048, output: 250 }, cost: 0.0005 },
]
function usageOf(calls: Call[]): Usage {
  const measured = (values: (number | null)[]) => {
    const known = values.filter(value => value !== null)
    const sum = known.reduce((total, value) => total + value, 0)
    return { known: values.length > 0 && known.length === 0 ? null : Number(sum.toFixed(6)), unknownCalls: values.length - known.length }
  }
  const tokens = (count: (tokens: NonNullable<Call["tokens"]>) => number) => measured(calls.map(call => call.tokens && count(call.tokens)))
  return {
    calls: calls.length,
    failed: 0,
    inputTokens: tokens(({ input }) => input),
    cachedInputTokens: tokens(({ cached }) => cached),
    outputTokens: tokens(({ output }) => output),
    totalTokens: tokens(({ input, output }) => input + output),
    estimatedCostUsd: measured(calls.map(({ cost }) => cost)),
    reportedCostUsd: measured(calls.map(() => null)),
  }
}
const groups = <K extends "role" | "model" | "profile" | "taskId">(key: K) => [...new Set(SAMPLE_CALLS.map(call => call[key]))].map(value => ({ [key]: value, ...usageOf(SAMPLE_CALLS.filter(call => call[key] === value)) }) as Record<K, Call[K]> & Usage)
const callsOf = (isWanted: (sources: Source[]) => boolean) => usageOf(SAMPLE_CALLS.filter(({ sources }) => isWanted(sources)))
const splitOf = (
  tasks: Examples["getUsageStatistics"]["response"]["byTask"]["tasks"],
  sources: Examples["getUsageStatistics"]["response"]["bySource"]["sources"],
  shared = usageOf([]),
  unattributed = usageOf([]),
) => ({
  withoutRole: usageOf([]),
  byTask: { tasks, others: { tasks: 0, ...usageOf([]) } },
  bySource: { sources, others: { sources: 0, ...usageOf([]) }, shared, unattributed },
  excludes: [...USAGE_EXCLUDES],
})
const usage = {
  ...trend("usage"),
  buckets: bucketsOf(usageOf([]), usageOf(SAMPLE_CALLS), usageOf([])),
  totals: usageOf(SAMPLE_CALLS),
  byRole: groups("role"),
  byModel: groups("model").map(line => ({ ...line, isPaid: true })),
  byProfile: groups("profile"),
  ...splitOf(
    groups("taskId").map(line => ({ ...line, role: SAMPLE_CALLS.find(({ taskId }) => taskId === line.taskId)!.role })),
    [RULES, GATEWAY].map(source => ({ ...source, ...callsOf(([first, second]) => first === source && !second), sharedCalls: 2 })),
    callsOf(({ length }) => length > 1),
    callsOf(({ length }) => length === 0),
  ),
}

const runs: RunTotals = { runs: 5, completed: 4, failed: 1, cancelled: 0, unfinished: 0, duration: { medianMs: 21_000, p95Ms: 118_000, longestMs: 120_000 } }
const noRuns: RunTotals = { runs: 0, completed: 0, failed: 0, cancelled: 0, unfinished: 0, duration: null }
const none = { observed: 0, asserted: 0, inferred: 0 }
const found = (fields: object) => ({ found: 0, admitted: 0, empty: 0, failed: 0, pending: 0, ...fields })

const overview: Examples["getAnalyticsOverview"]["response"] = {
  ...answerOf("runs"),
  now: { tickets: { open: 2, resolved: 1 }, beliefs: { active: 5, retired: 1 }, repositories: 1, documents: 1, topics: 1, members: 2 },
  inPeriod: { ticketsPublished: 3, ticketsResolved: 1, beliefsRecorded: 6, beliefsRetired: 1, sourcesAdmitted: 2, judgments: 3, runs, usage: usage.totals },
}

export const ANALYTICS_EXAMPLES: Pick<Examples, Names> = {
  getAnalyticsOverview: { query: period, response: overview },
  getTicketTrends: {
    query,
    response: {
      ...trend("tickets"),
      buckets: bucketsOf({ published: 0, resolved: 0, openAtEnd: 0 }, { published: 3, resolved: 1, openAtEnd: 2 }, { published: 0, resolved: 0, openAtEnd: 2 }),
      totals: { published: 3, resolved: 1, byClassification: { difference: 1, open_question: 2 }, byDelivery: { notify: 2, board: 1 } },
    },
  },
  getBeliefTrends: {
    query,
    response: {
      ...trend("beliefs"),
      buckets: bucketsOf({ recorded: none, retired: 0, activeAtEnd: 0 }, { recorded: { observed: 2, asserted: 2, inferred: 2 }, retired: 1, activeAtEnd: 5 }, { recorded: none, retired: 0, activeAtEnd: 5 }),
      totals: { recorded: { observed: 2, asserted: 2, inferred: 2 }, retired: 1, replaced: 1 },
    },
  },
  getSourceStatistics: {
    query,
    response: {
      ...trend("sources"),
      buckets: bucketsOf({ admitted: 0, empty: 0, failed: 0 }, { admitted: 2, empty: 0, failed: 0 }, { admitted: 0, empty: 0, failed: 0 }),
      repositories: [{ repository: "acme/gateway", lastSyncedAt: at(58), pullRequests: found({ found: 1, admitted: 1 }), beliefsRecorded: 1 }],
      documents: { lastAddedAt: at(0), versions: found({ found: 1, admitted: 1 }), beliefsRecorded: 1 },
    },
  },
  getTopicDistribution: {
    query: period,
    response: { ...answerOf("topics"), topics: [{ topic: { id: "topic-upload-limits", name: "Upload limits" }, published: 2, open: 1 }], untagged: 1, total: 3 },
  },
  getRunStatistics: {
    query,
    response: {
      ...trend("runs"),
      buckets: bucketsOf({ runs: 0, failed: 0 }, { runs: 5, failed: 1 }, { runs: 0, failed: 0 }),
      totals: runs,
      byRole: [
        { role: "provider", runs: 3, completed: 2, failed: 1, cancelled: 0, unfinished: 0, duration: { medianMs: 9000, p95Ms: 21_000, longestMs: 21_000 } },
        { role: "investigator", runs: 2, completed: 2, failed: 0, cancelled: 0, unfinished: 0, duration: { medianMs: 118_000, p95Ms: 120_000, longestMs: 120_000 } },
      ],
    },
  },
  getUsageStatistics: { query, response: usage },
}

// A workspace without a single record. Everything is counted, and there is nothing.
const EMPTY = { period, computedAt, coverage: { recordedSince: null, incomplete: [] }, notShown: NOT_SHOWN }
const emptyTrend = { ...EMPTY, interval: "day" as const }
const emptyBuckets = <T>(counts: T) => bucketsOf(counts, counts, counts)
// Three weeks in which the clocks change: the second one ends an hour later, in UTC, than the first one.
const WEEKS = ["2026-10-11T22:00:00.000Z", "2026-10-18T22:00:00.000Z", "2026-10-25T23:00:00.000Z", "2026-11-01T23:00:00.000Z"] as [string, string, string, string]
const FULL = { recordedSince: "2026-10-01T08:00:00.000Z", incomplete: [] }

export const ANALYTICS_NAMED: NamedExamples = {
  getAnalyticsOverview: {
    responses: {
      empty: {
        summary: "Nothing was ever recorded",
        value: {
          ...EMPTY,
          now: { tickets: { open: 0, resolved: 0 }, beliefs: { active: 0, retired: 0 }, repositories: 0, documents: 0, topics: 0, members: 1 },
          inPeriod: { ticketsPublished: 0, ticketsResolved: 0, beliefsRecorded: 0, beliefsRetired: 0, sourcesAdmitted: 0, judgments: 0, runs: noRuns, usage: usageOf([]) },
        },
      },
      partlyUnavailable: {
        summary: "The records of the runs could not be read. What is unknown is null and not 0",
        value: { ...overview, coverage: { recordedSince, incomplete: (["runs", "usage"] as const).map(part => ({ part, reason: "unavailable", from: period.from, to: period.to })) }, inPeriod: { ...overview.inPeriod, runs: null, usage: null } },
      },
    },
    failures: { invalid_input: { reversed: "query: to must be after `from`", unknownTimeZone: "query: timeZone must be an IANA time zone, such as Europe/Berlin" } },
  },
  getTicketTrends: {
    responses: {
      empty: { summary: "No Ticket at all. Every bucket is there", value: { ...emptyTrend, buckets: emptyBuckets({ published: 0, resolved: 0, openAtEnd: 0 }), totals: { published: 0, resolved: 0, byClassification: { difference: 0, open_question: 0 }, byDelivery: { notify: 0, board: 0 } } } },
      clockChange: {
        summary: "By week in Berlin, while the clocks go back on 25 October. Everything is counted",
        value: {
          period: { from: WEEKS[0], to: WEEKS[3], timeZone: "Europe/Berlin" },
          interval: "week",
          computedAt,
          coverage: FULL,
          notShown: NOT_SHOWN,
          buckets: [{ published: 3, resolved: 1, openAtEnd: 2 }, { published: 0, resolved: 0, openAtEnd: 2 }, { published: 1, resolved: 2, openAtEnd: 1 }].map((counts, index) => ({ from: WEEKS[index]!, to: WEEKS[index + 1]!, isPartial: false, ...counts })),
          totals: { published: 4, resolved: 3, byClassification: { difference: 3, open_question: 1 }, byDelivery: { notify: 2, board: 2 } },
        },
      },
    },
    failures: { invalid_input: { tooLong: "query: to is too far from `from` for this interval" } },
  },
  getSourceStatistics: {
    responses: { empty: { summary: "No repository and no document", value: { ...emptyTrend, buckets: emptyBuckets({ admitted: 0, empty: 0, failed: 0 }), repositories: [], documents: { lastAddedAt: null, versions: found({}), beliefsRecorded: 0 } } } },
  },
  getRunStatistics: {
    responses: {
      empty: { summary: "Nothing ran", value: { ...emptyTrend, buckets: emptyBuckets({ runs: 0, failed: 0 }), totals: noRuns, byRole: [] } },
      recordsMissing: {
        summary: "A run without a recorded end. The numbers are a lower limit",
        value: {
          ...trend("runs"),
          coverage: { recordedSince: "2026-12-01T08:00:00.000Z", incomplete: [{ part: "runs", reason: "records_missing", from: DAYS[1], to: DAYS[2] }] },
          buckets: bucketsOf({ runs: 0, failed: 0 }, { runs: 1, failed: 0 }, { runs: 0, failed: 0 }).map((bucket, index) => ({ ...bucket, isPartial: index === 2 })),
          totals: { ...noRuns, runs: 1, unfinished: 1 },
          byRole: [{ role: "dream", ...noRuns, runs: 1, unfinished: 1 }],
        },
      },
    },
  },
  getUsageStatistics: {
    responses: {
      empty: { summary: "No call. 0 is known here", value: { ...emptyTrend, buckets: emptyBuckets(usageOf([])), totals: usageOf([]), byRole: [], byModel: [], byProfile: [], ...splitOf([], []) } },
    },
  },
}

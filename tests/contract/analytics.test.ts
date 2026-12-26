import { describe, expect, test } from "bun:test"
import { ANALYTICS_OPERATIONS, NOT_SHOWN, PERIOD_LIMIT_DAYS, UsageTotals } from "../../contracts/http"
import { SAMPLE_CALLS } from "../../contracts/http/analytics-examples"
import { EXAMPLES, NAMED_EXAMPLES } from "../../contracts/http/examples"

type Name = keyof typeof ANALYTICS_OPERATIONS
const NAMES = Object.keys(ANALYTICS_OPERATIONS) as Name[]
type Answer = { period: { from: string; to: string; timeZone: string }; coverage: { recordedSince: string | null }; notShown: unknown; interval?: string; buckets?: { from: string; to: string; isPartial: boolean }[] }
const answersOf = (name: Name) => [EXAMPLES[name].response, ...Object.values(NAMED_EXAMPLES[name]?.responses ?? {}).map(({ value }) => value)] as unknown as Answer[]
const TRENDS = NAMES.filter(name => "buckets" in EXAMPLES[name].response)

// Midnight in the time zone, by the clock on the wall there.
const wall = (at: string, timeZone: string) => new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", day: "2-digit" }).format(new Date(at))

describe("a period", () => {
  test.each(TRENDS)("%s: the buckets fill it without a hole, and an empty one is there", name => {
    const { response } = ANALYTICS_OPERATIONS[name]
    for (const answer of answersOf(name)) {
      const buckets = answer.buckets!
      expect([buckets[0]!.from, buckets.at(-1)!.to]).toEqual([answer.period.from, answer.period.to])
      for (const [index, { from }] of buckets.entries()) if (index > 0) expect(from).toBe(buckets[index - 1]!.to)
      for (const { from } of buckets) expect(wall(from, answer.period.timeZone)).toContain("00:00")
      expect(response.safeParse({ ...answer, buckets: buckets.toSpliced(1, 1) }).success).toBe(false)
      expect(response.safeParse({ ...answer, buckets: [] }).success).toBe(false)
    }
  })

  test("a week begins on a Monday there, also in the week in which the clocks change", () => {
    const weekly = answersOf("getTicketTrends").find(({ interval }) => interval === "week")!
    for (const { from } of weekly.buckets!) expect(wall(from, "Europe/Berlin")).toContain("Mon")
    const hours = weekly.buckets!.map(({ from, to }) => (Date.parse(to) - Date.parse(from)) / 3_600_000)
    expect(hours).toEqual([168, 169, 168])
  })

  test.each(NAMES)("%s: refuses a reversed, an endless and a misplaced one", name => {
    const { query } = ANALYTICS_OPERATIONS[name]
    const [from, to] = ["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"]
    expect(query.parse({ from, to })).toMatchObject({ from, to, timeZone: "UTC" })
    const refused = [{}, { from }, { from, to: from }, { from: to, to: from }, { from, to: "2036-12-31T00:00:00.000Z" }, { from: "2026-01-01", to }, { from, to, timeZone: "Mars/Olympus" }, { from, to, timeZone: "+02:00" }]
    for (const value of refused) expect(query.safeParse(value).success, JSON.stringify(value)).toBe(false)
  })

  test("the longest one follows from the interval, so an answer has at most about 120 buckets", () => {
    const { query } = ANALYTICS_OPERATIONS.getUsageStatistics
    const from = "2020-01-01T00:00:00.000Z"
    const after = (days: number) => new Date(Date.parse(from) + days * 86_400_000).toISOString()
    for (const interval of ["day", "week", "month"] as const) {
      const days = PERIOD_LIMIT_DAYS[interval]
      expect(query.safeParse({ from, to: after(days), interval }).success).toBe(true)
      expect(query.safeParse({ from, to: after(days + 1), interval }).success).toBe(false)
    }
  })
})

describe("what is not known", () => {
  const usage = EXAMPLES.getUsageStatistics.response

  test("tokens and a cost that nobody reported are null beside the number of calls, and never 0", () => {
    const pro = usage.byModel.find(({ model }) => model.endsWith("pro"))!
    expect(pro).toMatchObject({ calls: 2, inputTokens: { known: 9120, unknownCalls: 1 }, estimatedCostUsd: { known: null, unknownCalls: 2 } })
    expect(usage.totals.inputTokens).toEqual({ known: 16_120, unknownCalls: 1 })
    expect(usage.buckets[0]).toMatchObject({ calls: 0, inputTokens: { known: 0, unknownCalls: 0 }, estimatedCostUsd: { known: 0, unknownCalls: 0 } })
    expect(UsageTotals.safeParse({ ...usage.totals, estimatedCostUsd: null }).success).toBe(false)
  })

  // The examples show how the numbers relate: each split adds up to the total.
  test("the usage by role, by model and by time each add up to the calls", () => {
    for (const split of [usage.byRole, usage.byModel, usage.buckets]) {
      expect(split.reduce((sum, { calls }) => sum + calls, 0)).toBe(SAMPLE_CALLS.length)
      for (const counter of ["inputTokens", "outputTokens", "totalTokens", "estimatedCostUsd"] as const) {
        const sum = split.reduce((total, part) => total + (part[counter].known ?? 0), 0)
        expect(sum, counter).toBeCloseTo(usage.totals[counter].known!, 9)
        expect(split.reduce((total, part) => total + part[counter].unknownCalls, 0)).toBe(usage.totals[counter].unknownCalls)
      }
    }
  })

  test("the runs of each role add up too, and every run ended somehow", () => {
    const { totals, byRole, buckets } = EXAMPLES.getRunStatistics.response
    for (const split of [byRole, buckets]) expect(split.reduce((sum, { runs }) => sum + runs, 0)).toBe(totals.runs)
    for (const { runs, completed, failed, cancelled, unfinished } of [totals, ...byRole]) expect(completed + failed + cancelled + unfinished).toBe(runs)
  })
})

test("no answer counts a private review, and each says so in the same words", () => {
  for (const name of NAMES) {
    for (const { notShown } of answersOf(name)) expect(notShown).toEqual(NOT_SHOWN)
    const { shape } = ANALYTICS_OPERATIONS[name].response as unknown as { shape: Record<string, unknown> }
    expect(Object.keys(shape)).toContain("notShown")
  }
  expect(JSON.stringify([NAMES.map(answersOf)])).not.toMatch(/challenge|"review"|dropped|pending_review/)
})

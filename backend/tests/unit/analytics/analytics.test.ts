import { expect, test } from "bun:test"
import { OperationError, OperationErrorCode } from "@beliefloop/contracts"
import { ANALYTICS_OPERATIONS } from "@beliefloop/contracts/http"
import { type AnalyticsRecords, createAnalyticsHandlers } from "../../../src/application/analytics"

const NOW = "2026-12-20T12:00:00.000Z"
const query = { from: "2026-12-19T00:00:00.000Z", to: "2026-12-21T00:00:00.000Z", timeZone: "UTC" }
const [first, lost] = ["2026-12-19T08:00:00.000Z", "2026-12-20T09:00:00.000Z"]
const unknown = { known: null, unknownCalls: 1 }
const found = { found: 0, admitted: 0, empty: 0, failed: 0, pending: 0 }
const call = { calls: 1, failed: 0, unfinished: 1, inputTokens: unknown, cachedInputTokens: unknown, outputTokens: unknown, reasoningTokens: unknown, totalTokens: unknown, estimatedCostUsd: unknown, reportedCostUsd: unknown }
const run = { runs: 1, completed: 0, failed: 0, cancelled: 0, duration: null }

// SIMULATED records: one run and one call, neither with an end. Each part can fail as a database does.
function handlersOver(failing: Partial<Record<keyof AnalyticsRecords, OperationErrorCode>> = {}, isLost = false) {
  const answer = <T>(name: keyof AnalyticsRecords, value: T) => async () => {
    if (failing[name]) throw new OperationError(failing[name], "simulated")
    return value
  }
  const at = isLost ? { from: lost, to: lost } : null
  const records: AnalyticsRecords = {
    firstOf: async parts => Object.fromEntries(parts.map(part => [part, part === "tickets" ? null : first])),
    now: answer("now", { tickets: { open: 0, resolved: 0 }, beliefs: { active: 0, retired: 0 }, repositories: 0, documents: 0 }),
    tickets: answer("tickets", { openBefore: 0, buckets: [], published: { difference: 0, open_question: 0, notify: 0, board: 0 } }),
    beliefs: answer("beliefs", { activeBefore: 0, buckets: [] }),
    intake: answer("intake", { buckets: [], repositories: [], documents: { lastAddedAt: null, versions: found, beliefsRecorded: 0 } }),
    topics: answer("topics", { topics: [], untagged: 0, total: 0 }),
    runs: answer("runs", { buckets: [{ bucket: 1, runs: 1, failed: 0 }], totals: run, byRole: [{ role: "dream", ...run }], lost: at }),
    judgments: answer("judgments", 0),
    usage: answer("usage", { totals: call, lost: at }),
    usageSplit: answer("usageSplit", { buckets: [], byRole: [], byModel: [], byProfile: [], tasks: [], otherTasks: null, sources: [], otherSources: null, shared: call, unattributed: call, totals: call, lost: at }),
  }
  const handlers = createAnalyticsHandlers({ records, topics: { activeOf: async () => [], activeIds: async () => [] }, people: { directory: async () => ({ members: [], historical: [], groups: [] }) }, isCharged: () => true, now: () => new Date(NOW) })
  const viewer = { viewerId: "robin" } as never
  return {
    overview: async () => ANALYTICS_OPERATIONS.getAnalyticsOverview.response.parse(await handlers.getAnalyticsOverview({ ...(viewer as object), query } as never)),
    runs: async () => ANALYTICS_OPERATIONS.getRunStatistics.response.parse(await handlers.getRunStatistics({ ...(viewer as object), query: { ...query, interval: "day" } } as never)),
  }
}

test("a part of the overview that cannot be read is null and named, and the rest is still there", async () => {
  for (const code of [OperationErrorCode.Unavailable, OperationErrorCode.Timeout]) {
    const { inPeriod, coverage } = await handlersOver({ usage: code }).overview()
    expect(inPeriod).toMatchObject({ usage: null, runs: { runs: 1, unfinished: 1, duration: null } })
    expect(coverage.incomplete.filter(({ reason }) => reason !== "not_recorded_yet")).toEqual([{ part: "usage", reason: "unavailable", from: query.from, to: query.to }])
  }
  const { inPeriod, coverage } = await handlersOver({ usage: OperationErrorCode.Unavailable, runs: OperationErrorCode.Timeout }).overview()
  expect(inPeriod).toMatchObject({ usage: null, runs: null, judgments: 0 })
  expect(coverage.incomplete.filter(({ reason }) => reason === "unavailable").map(({ part }) => part)).toEqual(["runs", "usage"])
})

test("a mistake is no gap, and neither is a failure of what the answer is about", async () => {
  await expect(handlersOver({ usage: OperationErrorCode.Misconfigured }).overview()).rejects.toMatchObject({ code: "misconfigured" })
  await expect(handlersOver({ tickets: OperationErrorCode.Unavailable }).overview()).rejects.toMatchObject({ code: "unavailable" })
  await expect(handlersOver({ runs: OperationErrorCode.Timeout }).runs()).rejects.toMatchObject({ code: "timeout" })
})

test("what has no end any more is told by its bucket, and what may still work is not", async () => {
  const early = { part: "runs", reason: "not_recorded_yet", from: query.from, to: first }
  expect((await handlersOver().runs()).coverage).toEqual({ recordedSince: first, incomplete: [early] as never })
  const { coverage, buckets, totals } = await handlersOver({}, true).runs()
  expect(coverage.incomplete).toEqual([early, { part: "runs", reason: "records_missing", from: "2026-12-20T00:00:00.000Z", to: query.to }] as never)
  expect(buckets.map(({ runs, isPartial }) => [runs, isPartial])).toEqual([[0, true], [1, true]])
  expect(totals).toMatchObject({ runs: 1, unfinished: 1 })
})

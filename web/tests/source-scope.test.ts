import { describe, expect, test } from "vitest"
import { blockerOf, describeScope, periodOf, progressParts, pullRequestCounts, pullRequestUrlError, type ScopeDraft } from "@/features/sources/source-scope"

const NOW = Date.parse("2026-12-29T10:00:00.000Z")
const scope = (choice: ScopeDraft["choice"], from = "", to = ""): ScopeDraft => ({ choice, from, to })
const counts = {
  accepted: 9,
  queued: 1,
  retrying: 1,
  awaitingModel: 1,
  awaitingAuthorization: 1,
  held: 1,
  processing: 1,
  admitted: 1,
  empty: 1,
  failed: 1,
  retryable: 1,
  beliefs: 3,
}

describe("the period of an import", () => {
  test("nothing of the past is no period", () => {
    expect(periodOf(scope("future"), NOW)).toEqual({ period: null, error: null })
  })

  test("a number of days counts back from now", () => {
    expect(periodOf(scope("30"), NOW).period).toEqual({ since: "2026-11-29T10:00:00.000Z" })
  })

  test("a custom range takes whole days, and one that reaches today ends now", () => {
    expect(periodOf(scope("custom", "2026-12-01", "2026-12-10"), NOW).period).toEqual({ since: "2026-12-01T00:00:00.000Z", until: "2026-12-10T23:59:59.999Z" })
    expect(periodOf(scope("custom", "2026-12-01", "2026-12-29"), NOW).period).toEqual({ since: "2026-12-01T00:00:00.000Z" })
    expect(describeScope(scope("custom", "2026-12-01"), NOW)).toBe("2026-12-01 until now (UTC)")
  })

  test.each([
    ["no first day", scope("custom"), /first day/],
    ["the wrong order", scope("custom", "2026-12-10", "2026-12-01"), /before the first day/],
    ["the future", scope("custom", "2026-12-30"), /future/],
  ])("%s is refused", (_, draft, message) => {
    expect(periodOf(draft, NOW)).toEqual({ period: null, error: expect.stringMatching(message) })
  })
})

test.each([
  ["https://github.com/example/project/pull/123", true],
  ["https://github.com/example/project/pull/123/files?w=1", true],
  ["https://github.com/example/project", false],
  ["https://github.com/example/project/issues/1", false],
  ["https://github.example.com/example/project/pull/1", false],
  ["http://github.com/example/project/pull/1", false],
  ["example/project#123", false],
])("the address %s of a pull request fits: %s", (url, fits) => {
  expect(pullRequestUrlError(url) === null).toBe(fits)
})

describe("the progress of what was accepted", () => {
  test("its parts are together everything that was accepted, and none is empty", () => {
    expect(progressParts(counts).reduce((sum, { count }) => sum + count, 0)).toBe(counts.accepted)
    expect(progressParts({ ...counts, failed: 0 }).map(({ key }) => key)).not.toContain("failed")
  })

  test("pull requests are the workspace without its documents", () => {
    expect(pullRequestCounts({ total: { ...counts, accepted: 10, queued: 2 }, documents: counts })).toMatchObject({
      accepted: 1,
      queued: 1,
      failed: 0,
      beliefs: 0,
    })
  })

  test("it names the first thing that an Admin has to do", () => {
    expect(blockerOf({ paidCalls: "awaiting_start", isModelReady: false })?.section).toBe("runtime")
    expect(blockerOf({ paidCalls: "allowed", isModelReady: false })?.section).toBe("models")
    expect(blockerOf({ paidCalls: "allowed", isModelReady: true })).toBeNull()
  })
})

import { describe, expect, test } from "vitest"
import { formatAbsoluteTime, formatShortCalendarDate, parseTimestamp, resolveRelativeTime, resolveSafeTimeZone } from "@/lib/time"

describe("time formatting and relative time resolution", () => {
  const NOW = Date.parse("2026-06-15T12:00:00.000Z")

  test("resolves valid IANA timezones and falls back on missing or invalid values", () => {
    expect(resolveSafeTimeZone("Asia/Shanghai", "UTC")).toBe("Asia/Shanghai")
    expect(resolveSafeTimeZone(null, "UTC")).toBe("UTC")
    expect(resolveSafeTimeZone(undefined, "UTC")).toBe("UTC")
    expect(resolveSafeTimeZone("Mars/Olympus", "UTC")).toBe("UTC")
  })

  test("parses valid timestamps and returns null for empty or invalid inputs", () => {
    expect(parseTimestamp(null)).toBeNull()
    expect(parseTimestamp(undefined)).toBeNull()
    expect(parseTimestamp("")).toBeNull()
    expect(parseTimestamp("invalid")).toBeNull()
    expect(parseTimestamp(Number.NaN)).toBeNull()

    expect(parseTimestamp("2026-06-15T12:00:00.000Z")).toEqual({
      ms: NOW,
      iso: "2026-06-15T12:00:00.000Z",
    })
    expect(parseTimestamp(new Date(NOW))).toEqual({
      ms: NOW,
      iso: "2026-06-15T12:00:00.000Z",
    })
  })

  test("formats short calendar dates with year only when different in the target timezone", () => {
    expect(formatShortCalendarDate(Date.parse("2026-03-04T10:00:00.000Z"), NOW, { timeZone: "UTC", locale: "en-US" })).toBe("Mar 4")
    expect(formatShortCalendarDate(Date.parse("2025-12-31T23:30:00.000Z"), NOW, { timeZone: "UTC", locale: "en-US" })).toBe("Dec 31, 2025")
    // 2025-12-31T23:30Z is already Jan 1, 2026 in Asia/Shanghai (UTC+8), so same year -> no year suffix.
    expect(formatShortCalendarDate(Date.parse("2025-12-31T23:30:00.000Z"), NOW, { timeZone: "Asia/Shanghai", locale: "en-US" })).toBe("Jan 1")
  })

  test("formats absolute time with timezone abbreviation", () => {
    const formatted = formatAbsoluteTime(NOW, { timeZone: "UTC", locale: "en-US" })
    expect(formatted).toContain("2026")
    expect(formatted).toContain("UTC")
  })

  test("resolves past relative times and exact nextChangeAt boundaries", () => {
    const opts = { timeZone: "UTC", locale: "en-US" }
    expect(resolveRelativeTime("bad", NOW, opts)).toBeNull()

    const justNow = resolveRelativeTime(NOW - 20_000, NOW, opts)
    expect(justNow?.label).toBe("Just now")
    expect(justNow?.nextChangeAt).toBe(NOW - 20_000 + 60_000)

    const minsAgo = resolveRelativeTime(NOW - 5 * 60_000 - 15_000, NOW, opts)
    expect(minsAgo?.label).toBe("5 minutes ago")
    expect(minsAgo?.nextChangeAt).toBe(NOW - 5 * 60_000 - 15_000 + 6 * 60_000)

    const compactMins = resolveRelativeTime(NOW - 5 * 60_000, NOW, { ...opts, compact: true })
    expect(compactMins?.label).toBe("5m ago")

    const hoursAgo = resolveRelativeTime(NOW - 3 * 3_600_000 - 1000, NOW, opts)
    expect(hoursAgo?.label).toBe("3 hours ago")
    expect(hoursAgo?.nextChangeAt).toBe(NOW - 3 * 3_600_000 - 1000 + 4 * 3_600_000)

    const older = resolveRelativeTime(NOW - 2 * 86_400_000, NOW, opts)
    expect(older?.label).toBe("Jun 13")
    expect(older?.nextChangeAt).toBeNull()
  })

  test("resolves future timestamps and calendar mode without unnecessary timers", () => {
    const opts = { timeZone: "UTC", locale: "en-US" }

    const inMins = resolveRelativeTime(NOW + 4 * 60_000 + 10_000, NOW, opts)
    expect(inMins?.label).toBe("in 5 minutes")
    expect(inMins?.nextChangeAt).toBe(NOW + 4 * 60_000 + 10_000 - 4 * 60_000)

    const inHours = resolveRelativeTime(NOW + 2 * 3_600_000 + 10_000, NOW, opts)
    expect(inHours?.label).toBe("in 3 hours")
    expect(inHours?.nextChangeAt).toBe(NOW + 2 * 3_600_000 + 10_000 - 2 * 3_600_000)

    const farFuture = resolveRelativeTime(NOW + 3 * 86_400_000, NOW, opts)
    expect(farFuture?.label).toBe("Jun 18")
    expect(farFuture?.nextChangeAt).toBeNull()

    const calendar = resolveRelativeTime(NOW - 30_000, NOW, { ...opts, mode: "calendar" })
    expect(calendar?.label).toBe("Jun 15")
    expect(calendar?.nextChangeAt).toBeNull()
  })
})

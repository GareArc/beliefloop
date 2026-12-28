import { describe, expect, test } from "bun:test"
import { TrendInterval } from "@beliefloop/contracts/http"
import { bucketsOf } from "../../../src/application/analytics/periods"

const HOUR_MS = 3_600_000
const period = (from: string, to: string, timeZone: string) => ({ from: new Date(from).toISOString(), to: new Date(to).toISOString(), timeZone })
const hoursOf = (...args: Parameters<typeof bucketsOf>) => bucketsOf(...args).map(({ from, to }) => (Date.parse(to) - Date.parse(from)) / HOUR_MS)

describe("a day lasts as long as it does in its time zone", () => {
  test.each([
    ["the clocks go back in Berlin", "2026-10-24T00:00+02:00", "2026-10-27T00:00+01:00", "Europe/Berlin", [24, 25, 24]],
    ["and forward", "2026-03-28T00:00+01:00", "2026-03-31T00:00+02:00", "Europe/Berlin", [24, 23, 24]],
    ["back in New York, a week later", "2026-10-31T00:00-04:00", "2026-11-03T00:00-05:00", "America/New_York", [24, 25, 24]],
    ["and forward, earlier", "2026-03-07T00:00-05:00", "2026-03-10T00:00-04:00", "America/New_York", [24, 23, 24]],
    ["at midnight, so that the day begins at one o'clock", "2018-11-03T00:00-03:00", "2018-11-06T00:00-02:00", "America/Sao_Paulo", [24, 23, 24]],
    ["by half an hour", "2026-04-04T00:00+11:00", "2026-04-06T00:00+10:30", "Australia/Lord_Howe", [24, 24.5]],
    ["a day that Samoa left out has no bucket", "2011-12-29T00:00-10:00", "2012-01-01T00:00+14:00", "Pacific/Apia", [24, 24]],
    ["never in Kathmandu, which is at a quarter of an hour", "2026-10-24T00:00+05:45", "2026-10-26T00:00+05:45", "Asia/Kathmandu", [24, 24]],
  ])("%s", (_, from, to, timeZone, hours) => {
    const buckets = bucketsOf(period(from, to, timeZone), TrendInterval.Day)
    expect(hoursOf(period(from, to, timeZone))).toEqual(hours)
    expect(buckets.every(({ isCut }) => !isCut)).toBe(true)
  })
})

test("a week begins on Monday and a month on its first day, and the period cuts the first and the last one", () => {
  // Thursday to Tuesday.
  const weeks = bucketsOf(period("2026-10-01T00:00+02:00", "2026-10-13T12:00+02:00", "Europe/Berlin"), TrendInterval.Week)
  expect(weeks).toEqual([
    { from: "2026-09-30T22:00:00.000Z", to: "2026-10-04T22:00:00.000Z", isCut: true },
    { from: "2026-10-04T22:00:00.000Z", to: "2026-10-11T22:00:00.000Z", isCut: false },
    { from: "2026-10-11T22:00:00.000Z", to: "2026-10-13T10:00:00.000Z", isCut: true },
  ])
  expect(hoursOf(period("2026-02-01T00:00Z", "2026-05-01T00:00Z", "UTC"), TrendInterval.Month)).toEqual([28 * 24, 31 * 24, 30 * 24])
  expect(bucketsOf(period("2026-12-31T23:59:59.999Z", "2027-01-01T00:00:00.001Z", "UTC"), TrendInterval.Month).map(({ from }) => from)).toEqual(["2026-12-31T23:59:59.999Z", "2027-01-01T00:00:00.000Z"])
})

test("the longest periods follow each other without a hole and stay few", () => {
  for (const [days, interval, most] of [[93, TrendInterval.Day, 95], [735, TrendInterval.Week, 107], [3660, TrendInterval.Month, 122]] as const) {
    const from = Date.parse("2020-02-27T13:37:00Z")
    const whole = { from: new Date(from).toISOString(), to: new Date(from + days * 24 * HOUR_MS).toISOString(), timeZone: "America/New_York" }
    const buckets = bucketsOf(whole, interval)
    expect(buckets.length).toBeLessThanOrEqual(most)
    expect([buckets[0]!.from, buckets.at(-1)!.to]).toEqual([whole.from, whole.to])
    expect(buckets.slice(1).every(({ from }, index) => from === buckets[index]!.to)).toBe(true)
  }
})

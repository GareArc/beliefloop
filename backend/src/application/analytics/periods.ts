import type { Timestamp } from "@beliefloop/contracts"
import { TrendInterval } from "@beliefloop/contracts/http"

export type Bounds = { from: Timestamp; to: Timestamp }
export type Bucket = Bounds & {
  // Whether the period holds less than the whole day, week or month.
  isCut: boolean
}

const { Day, Week, Month } = TrendInterval
const DAY_MS = 86_400_000
// Farther than any time zone is from UTC.
const FARTHEST_ZONE_MS = 16 * 3_600_000

// `Date.UTC` takes a year before 100 for one of the last century.
const midnightOf = (year: number, month: number, day: number) => new Date(0).setUTCFullYear(year, month, day)

// The day on the calendar of the time zone, as the midnight in UTC that begins the same day there.
function calendarIn(timeZone: string): (at: number) => number {
  const format = new Intl.DateTimeFormat("en-US", { timeZone, calendar: "gregory", year: "numeric", month: "numeric", day: "numeric" })
  return at => {
    const parts = Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, Number(value)]))
    return midnightOf(parts.year!, parts.month! - 1, parts.day!)
  }
}

// The first instant of a day in the time zone. It is found by the calendar alone, so it is also right where the clocks change
// at midnight and the day begins at one o'clock.
function startOf(day: number, dayAt: (at: number) => number): number {
  let [before, start] = [day - FARTHEST_ZONE_MS, day + FARTHEST_ZONE_MS]
  while (start - before > 1) {
    const middle = Math.floor((before + start) / 2)
    if (dayAt(middle) >= day) start = middle
    else before = middle
  }
  return start
}

// The first day of the day, week or month that holds this day, and of the next one. A week begins on Monday.
function unitOf(day: number, interval: TrendInterval): [first: number, next: number] {
  const date = new Date(day)
  if (interval === Month) return [midnightOf(date.getUTCFullYear(), date.getUTCMonth(), 1), midnightOf(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)]
  const first = interval === Week ? day - ((date.getUTCDay() + 6) % 7) * DAY_MS : day
  return [first, first + (interval === Week ? 7 : 1) * DAY_MS]
}

// The buckets that fill a period, computed once for every question about it. A day that the time zone left out has none.
export function bucketsOf({ from, to, timeZone }: Bounds & { timeZone: string }, interval: TrendInterval = Day): Bucket[] {
  const dayAt = calendarIn(timeZone)
  const [begin, end] = [Date.parse(from), Date.parse(to)]
  const iso = (at: number) => new Date(at).toISOString()
  const buckets: Bucket[] = []
  let [first, next] = unitOf(dayAt(begin), interval)
  let start = startOf(first, dayAt)
  while (start < end) {
    const following = startOf(next, dayAt)
    const [cutFrom, cutTo] = [Math.max(start, begin), Math.min(following, end)]
    if (cutTo > cutFrom) buckets.push({ from: iso(cutFrom), to: iso(cutTo), isCut: cutFrom !== start || cutTo !== following })
    ;[first, next] = unitOf(next, interval)
    start = following
  }
  return buckets
}

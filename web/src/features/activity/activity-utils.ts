import type { ActivityEvent } from "../../../../contracts/http"

export type ActivityDayGroup = {
  key: string
  label: string
  events: ActivityEvent[]
}

const MONTH_DAY_FORMAT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" })
const FULL_DATE_FORMAT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" })

function calendarKey(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

export function formatActivityDayLabel(isoTimestamp: string, now: Date = new Date()): { key: string; label: string } {
  const date = new Date(isoTimestamp)
  if (Number.isNaN(date.getTime())) {
    return { key: "unknown", label: "Earlier" }
  }
  const key = calendarKey(date)
  if (key === calendarKey(now)) return { key, label: "Today" }

  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (key === calendarKey(yesterday)) return { key, label: "Yesterday" }

  const label = date.getFullYear() === now.getFullYear() ? MONTH_DAY_FORMAT.format(date) : FULL_DATE_FORMAT.format(date)
  return { key, label }
}

export function groupActivityByDay(events: readonly ActivityEvent[], now: Date = new Date()): ActivityDayGroup[] {
  const groups: ActivityDayGroup[] = []
  for (const event of events) {
    const { key, label } = formatActivityDayLabel(event.at, now)
    const last = groups.at(-1)
    if (last && last.key === key) {
      last.events.push(event)
    } else {
      groups.push({ key, label, events: [event] })
    }
  }
  return groups
}

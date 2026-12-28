import { describe, expect, test } from "bun:test"
import { type ActivityEvent, ActivityType } from "../../contracts/http"
import { formatActivityDayLabel, groupActivityByDay } from "../../web/src/features/activity/activity-utils"

function makeEvent(id: string, at: string): ActivityEvent {
  return {
    id,
    type: ActivityType.Publication,
    at,
    actor: { kind: "investigator", id: "investigator" },
    headline: `Event ${id}`,
    outcome: "published",
    judgmentId: null,
    ticketIds: [],
    beliefs: [],
    intake: null,
  }
}

describe("activity-utils", () => {
  const now = new Date(2026, 11, 28, 14, 0, 0)

  test("formats Today, Yesterday, same-year, and prior-year labels", () => {
    expect(formatActivityDayLabel(new Date(2026, 11, 28, 9, 30).toISOString(), now).label).toBe("Today")
    expect(formatActivityDayLabel(new Date(2026, 11, 27, 18, 0).toISOString(), now).label).toBe("Yesterday")
    expect(formatActivityDayLabel(new Date(2026, 11, 20, 12, 0).toISOString(), now).label).toBe("Dec 20")
    expect(formatActivityDayLabel(new Date(2025, 11, 20, 12, 0).toISOString(), now).label).toBe("Dec 20, 2025")
  })

  test("groups consecutive events by calendar day preserving order", () => {
    const events = [
      makeEvent("e1", new Date(2026, 11, 28, 11, 0).toISOString()),
      makeEvent("e2", new Date(2026, 11, 28, 9, 0).toISOString()),
      makeEvent("e3", new Date(2026, 11, 27, 16, 0).toISOString()),
      makeEvent("e4", new Date(2026, 11, 20, 10, 0).toISOString()),
    ]
    const groups = groupActivityByDay(events, now)
    expect(groups.map(g => ({ label: g.label, ids: g.events.map(e => e.id) }))).toEqual([
      { label: "Today", ids: ["e1", "e2"] },
      { label: "Yesterday", ids: ["e3"] },
      { label: "Dec 20", ids: ["e4"] },
    ])
  })
})

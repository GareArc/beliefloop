import type { ActivityEvent, ActivityType } from "../../contracts/http"

// The recorded events of one type. An event is stable: asking again gives the same ID and time. A source that cannot
// answer rejects, so that the activity says so and never leaves its events out silently.
export type ActivitySource = {
  type: ActivityType
  count(): Promise<number>
  // The last ones first. Events of the same moment are in descending order of their ID.
  latest(limit: number): Promise<ActivityEvent[]>
}

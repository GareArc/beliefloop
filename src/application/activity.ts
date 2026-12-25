import type { ActivityEvent, ActivityType } from "../../contracts/http"

// One owner of recorded events. `latest` gives the last ones first, with the ID as the tie-breaker, and `count` says how
// many there are in all. An event is stable: asking again gives the same ID, type and time.
export type ActivitySource = {
  types: readonly ActivityType[]
  count(type: ActivityType): Promise<number>
  latest(type: ActivityType, limit: number): Promise<ActivityEvent[]>
}

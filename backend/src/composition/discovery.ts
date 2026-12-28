import { createDiscoveryHandlers } from "../application/discovery"
import { createBeliefViews, createJudgmentViews } from "../application/evidence"
import { createRecordSearch } from "../infrastructure/postgres/record-search"
import type { Cognition } from "./cognition"
import type { Identified } from "./identity"
import type { Foundation } from "./platform"

export type DiscoveryParts = Pick<Foundation, "clock" | "log" | "database" | "stores" | "traces" | "memory"> & Pick<Cognition, "interaction" | "topics" | "sources"> & Pick<Identified, "people">

// The search over everything, suggestions and related records (#120). It keeps the index for meaning optional.
export function createDiscovery({ clock, log, database, stores: { catalog, log: feed }, traces, memory, interaction, topics, sources, people }: DiscoveryParts) {
  const judgments = createJudgmentViews({ traces, catalog, interaction, views: createBeliefViews(catalog) })
  return createDiscoveryHandlers({ catalog, records: createRecordSearch(database), interaction, topics, sources, judgments, people, memory: { read: memory.read, feed, clock }, log })
}

import { createDiscoveryHandlers } from "../application/discovery"
import { createBeliefViews, createJudgmentViews } from "../application/evidence"
import type { Cognition } from "./cognition"
import type { Identified } from "./identity"
import type { Foundation } from "./platform"

export type DiscoveryParts = Pick<Foundation, "clock" | "log" | "stores" | "traces" | "memory"> & Pick<Cognition, "interaction" | "topics" | "sources"> & Pick<Identified, "people">

// The search over everything, suggestions and related records (#120). It keeps the index for meaning optional.
export function createDiscovery({ clock, log, stores: { catalog, log: feed }, traces, memory, interaction, topics, sources, people }: DiscoveryParts) {
  const judgments = createJudgmentViews({ traces, catalog, interaction, views: createBeliefViews(catalog) })
  return createDiscoveryHandlers({ catalog, interaction, topics, sources, judgments, people, memory: { read: memory.read, feed, clock }, log })
}

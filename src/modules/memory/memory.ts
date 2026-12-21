import type { CanonicalReader, CommitFeed, EmbeddingModel } from "../../../contracts"
import type { Clock } from "../../shared/clock"
import { CLUSTER_CAPABILITY, createClusters } from "./clusters"
import { createHybridProjection, NEIGHBORS_CAPABILITY } from "./hybrid"
import { createCognitiveInterface } from "./interface"
import type { CommunityDetection, ProjectionStore } from "./ports"
import { createProjectionSync } from "./sync"

export type MemoryPorts = {
  canonical: CanonicalReader & CommitFeed
  store: ProjectionStore
  // The configured embedding profile. Indexing and query encoding both use it.
  encoder: EmbeddingModel
  priorEncoders?: EmbeddingModel[]
  pageSize?: number
  clock?: Clock
  // Only for the Louvain method of cluster membership.
  communities?: CommunityDetection
}

// M3 as the application composes it: one hybrid projection behind the Cognitive Interface, optional cluster membership
// with its own checkpoint, and the sync that keeps the index in step with the Commit Log.
export function createMemory({ canonical, store, encoder, priorEncoders, pageSize, clock, communities }: MemoryPorts) {
  const hybrid = createHybridProjection({ store, encoder, priorEncoders, feed: canonical })
  const clusters = createClusters(store, communities)
  const read = createCognitiveInterface({
    canonical,
    projections: [hybrid.projection],
    disclosed: [clusters.disclosed],
    capabilities: [
      { descriptor: NEIGHBORS_CAPABILITY, invoke: input => hybrid.neighbors(input) },
      { descriptor: CLUSTER_CAPABILITY, invoke: input => clusters.invoke(input) },
    ],
    clock,
  })
  return { read, sync: createProjectionSync({ feed: canonical, store, encoder, pageSize }), clusters, hybrid }
}

export type Memory = ReturnType<typeof createMemory>

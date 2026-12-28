import { type CanonicalReader, type CommitFeed, type EmbeddingModel, OperationError, OperationErrorCode } from "@beliefloop/contracts"
import type { Clock } from "../../shared/clock"
import { CLUSTER_CAPABILITY, createClusters } from "./clusters"
import { createHybridProjection, LEXICAL_CAPABILITY, NEIGHBORS_CAPABILITY, SEMANTIC_CAPABILITY } from "./hybrid"
import { sameSpace, toEncoders } from "./documents"
import { type Capability, createCognitiveInterface } from "./interface"
import type { Encoders, ProjectionStore } from "./ports"
import { createProjectionSync } from "./sync"

// The optional capabilities M3 can offer beside search, get and readSource. Each describes itself through
// listCapabilities; a caller discovers them there and never needs a fixed list.
export const MEMORY_CAPABILITIES = [
  SEMANTIC_CAPABILITY.name,
  LEXICAL_CAPABILITY.name,
  NEIGHBORS_CAPABILITY.name,
  CLUSTER_CAPABILITY.name,
] as const

export type MemoryPorts = {
  canonical: CanonicalReader & CommitFeed
  store: ProjectionStore
  // The chosen model. Indexing and query encoding both use it.
  encoder: EmbeddingModel | Encoders
  priorEncoders?: EmbeddingModel[]
  pageSize?: number
  clock?: Clock
  // The optional capabilities to offer, by name. All of them unless given. Search does not depend on any of them.
  capabilities?: readonly string[]
}

// M3 as the application composes it: one hybrid projection behind the Cognitive Interface, optional cluster membership
// with its own checkpoint, and the sync that keeps the index in step with the Commit Log.
export function createMemory({ canonical, store, encoder: chosen, priorEncoders, pageSize, clock, capabilities }: MemoryPorts) {
  const encoder = toEncoders(chosen, priorEncoders)
  const hybrid = createHybridProjection({ store, encoder, feed: canonical })
  const clusters = createClusters(store)
  const offered: Capability[] = [
    { descriptor: SEMANTIC_CAPABILITY, invoke: (input, scope) => hybrid.semantic(input, scope) },
    { descriptor: LEXICAL_CAPABILITY, invoke: (input, scope) => hybrid.lexical(input, scope) },
    { descriptor: NEIGHBORS_CAPABILITY, invoke: input => hybrid.neighbors(input) },
    { descriptor: CLUSTER_CAPABILITY, invoke: input => clusters.invoke(input) },
  ]
  const wanted = capabilities ?? MEMORY_CAPABILITIES
  const unknown = wanted.filter(name => !offered.some(({ descriptor }) => descriptor.name === name))
  if (unknown.length > 0) throw new OperationError(OperationErrorCode.Misconfigured, `M3 offers no capability ${unknown.join(", ")}`)
  const read = createCognitiveInterface({
    canonical,
    projections: [hybrid.projection],
    disclosed: [clusters.disclosed],
    capabilities: offered.filter(({ descriptor }) => wanted.includes(descriptor.name)),
    clock,
  })
  // Whether the active index holds vectors of the chosen model.
  const isIndexed = async () => {
    const [{ space }, indexes] = await Promise.all([encoder.now(), store.indexes()])
    return indexes.some(index => index.active && sameSpace(index.space, space))
  }
  return { read, isIndexed, sync: createProjectionSync({ feed: canonical, store, encoder, pageSize, clock }), clusters, hybrid }
}

export type Memory = ReturnType<typeof createMemory>

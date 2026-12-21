import Graph from "graphology"
import louvain from "graphology-communities-louvain"
import type { CommunityDetection } from "../../modules/memory"

// Louvain of graphology on a weighted undirected graph. Seeded, so the same nodes and edges in the same order give the
// same partition.
export const louvainCommunities: CommunityDetection = (nodes, edges) => {
  const graph = new Graph({ type: "undirected" })
  for (const node of nodes) graph.addNode(node)
  for (const { a, b, weight } of edges) graph.addEdge(a, b, { weight })
  const community = louvain(graph, { getEdgeWeight: "weight", rng: seeded(1) })
  return new Map(nodes.map(node => [node, community[node]!]))
}

// Mulberry32.
function seeded(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

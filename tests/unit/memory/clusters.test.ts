import { describe, expect, test } from "bun:test"
import { type BeliefRef, CapabilityDescriptor, OperationErrorCode } from "../../../contracts"
import { CLUSTER_SCENARIOS, controlledVector } from "../../../evals/clusters/scenarios"
import { louvainCommunities } from "../../../src/infrastructure/graph/louvain"
import {
  CLUSTER_CAPABILITY,
  ClusterMethod,
  communities,
  components,
  createClusters,
  type IndexedDocument,
  LOUVAIN_DEFAULTS,
  NEIGHBORS_CAPABILITY,
  type ProjectionStore,
} from "../../../src/modules/memory"

type Links = { premises?: string[]; sources?: string[]; state?: IndexedDocument["state"]; vector?: number[] }
const belief = (id: string, links: Links = {}): IndexedDocument => ({
  ref: { belief_id: id, revision: 1 },
  state: links.state ?? "held",
  text: id,
  premises: (links.premises ?? []).map(premise => ({ belief_id: premise, revision: 1 })),
  sources: links.sources ?? [],
  // Unrelated to every other head unless a test gives one.
  vector: links.vector ?? controlledVector({ id, capture: "", text: id, topics: { [id]: 1 } }),
})
type Snapshot = { index: { id: string; space: never; checkpoint: number; active: boolean }; beliefs: IndexedDocument[] }
// Serves the same heads with or without vectors, as the projection store does.
const storeOf = (snapshot: () => Snapshot | null) =>
  ({ graph: (async () => snapshot()) as ProjectionStore["graph"] }) satisfies Pick<ProjectionStore, "graph">
const METHODS = [ClusterMethod.Components, ClusterMethod.Louvain]

test("clusters join premises and shared captures, leave retired heads out and number stably", () => {
  const { clusterOf, members } = components([
    belief("B-4", { sources: ["S-2"] }),
    belief("B-1", { sources: ["S-1"] }),
    belief("B-2", { premises: ["B-1"] }),
    belief("B-3", { sources: ["S-2"] }),
    belief("B-5", { premises: ["B-9"] }),
    belief("B-6", { sources: ["S-1"], state: "retired" }),
  ])
  expect(Object.fromEntries(clusterOf)).toEqual({ "B-1@1": 1, "B-2@1": 1, "B-3@1": 2, "B-4@1": 2, "B-5@1": 3 })
  expect(members.get(2)!.map(ref => ref.belief_id)).toEqual(["B-3", "B-4"])
})

test("membership is published with the checkpoint of the graph it came from, and is not ready before", async () => {
  let graph: Snapshot | null = null
  const clusters = createClusters(storeOf(() => graph))
  expect(clusters.progress()).toEqual({ projection: "memory.cluster", checkpoint: 0, status: "not_ready" })
  expect(await clusters.refresh()).toEqual({ projection: "memory.cluster", checkpoint: 0, status: "not_ready" })
  graph = { index: { id: "g", space: undefined as never, checkpoint: 7, active: true }, beliefs: [belief("B-1", { sources: ["S"] }), belief("B-2", { sources: ["S"] })] }
  expect(await clusters.refresh()).toEqual({ projection: "memory.cluster", checkpoint: 7, status: "ready" })
  graph.index.checkpoint = 9
  // Until the next refresh, what was published stays as it was.
  expect(clusters.progress().checkpoint).toBe(7)
  const members = await clusters.invoke({ ref: { belief_id: "B-1", revision: 1 } })
  expect(members).toMatchObject({ checkpoint: 7, hits: [{ belief_id: "B-2", revision: 1 }], native_context: { cluster: 1, size: 2 } })
  const described = await clusters.disclosed.describe([{ belief_id: "B-2", revision: 1 }, { belief_id: "B-3", revision: 1 }])
  expect(described).toMatchObject({ checkpoint: 7, hits: [], native_context: { labels: [{ ref: "B-2@1", cluster: 1 }] } })
})

test.each(METHODS)("%s labels and expansion follow the exact revision across a refresh", async method => {
  const old = belief("B-1", { sources: ["S-1"] })
  const next = { ...belief("B-1", { sources: ["S-2"] }), ref: { belief_id: "B-1", revision: 2 } }
  const a = belief("B-2", { sources: ["S-1"] })
  const b = belief("B-3", { sources: ["S-2"] })
  const graph = { index: { id: "g", space: undefined as never, checkpoint: 7, active: true }, beliefs: [old, a, b] }
  const clusters = createClusters(storeOf(() => graph), louvainCommunities)
  await clusters.refresh({ method })
  const refs = [old.ref, next.ref]
  expect(await clusters.disclosed.describe(refs)).toMatchObject({
    checkpoint: 7, native_context: { labels: [{ ref: "B-1@1", cluster: 1 }] },
  })
  expect((await clusters.invoke({ ref: old.ref })).hits).toEqual([a.ref])
  expect(await clusters.invoke({ ref: next.ref })).toMatchObject({ checkpoint: 7, hits: [], native_context: { method, cluster: null } })

  graph.index.checkpoint = 9
  graph.beliefs = [next, a, b]
  await clusters.refresh({ method })
  expect(await clusters.disclosed.describe(refs)).toMatchObject({
    checkpoint: 9, native_context: { labels: [{ ref: "B-1@2", cluster: 1 }] },
  })
  expect((await clusters.invoke({ ref: old.ref })).hits).toEqual([])
  expect((await clusters.invoke({ ref: next.ref })).hits).toEqual([b.ref])
})

test("both native capabilities describe themselves in the shared descriptor shape", () => {
  for (const descriptor of [CLUSTER_CAPABILITY, NEIGHBORS_CAPABILITY]) {
    expect(CapabilityDescriptor.parse(descriptor)).toEqual(descriptor)
    expect(descriptor.input_schema).toMatchObject({ type: "object", required: ["ref"] })
  }
})

// Controlled vectors (see evals/clusters/scenarios.ts): heads of one topic have a cosine of about 0.95, unrelated ones
// about 0. scripts/eval-clusters.ts reports the same scenarios with the real local encoder and the cost of each method.
describe.each(CLUSTER_SCENARIOS)("scenario $name", scenario => {
  const beliefs = scenario.heads.map(head =>
    belief(head.id, { sources: [head.capture], premises: head.premises, vector: controlledVector(head) }),
  )
  const expand = async (method: ClusterMethod) => {
    const snapshot = { index: { id: "g", space: undefined as never, checkpoint: 1, active: true }, beliefs }
    const clusters = createClusters(storeOf(() => snapshot), louvainCommunities)
    await clusters.refresh({ method })
    const found = new Map<string, string[]>()
    for (const { seed } of scenario.seeds) {
      const { hits } = await clusters.invoke({ ref: { belief_id: seed, revision: 1 }, limit: 10 })
      found.set(seed, hits.map(hit => hit.belief_id).sort())
    }
    return Object.fromEntries(found)
  }
  const EXPECTED: Record<string, { components: Record<string, string[]>; louvain: Record<string, string[]> }> = {
    // Components never join captures without a link; Louvain joins them by similarity.
    "cross-source": { components: { "C1-A": [] }, louvain: { "C1-A": ["C1-B", "C1-C"] } },
    // One premise link merges both groups into one component; Louvain keeps them apart.
    "weak-bridge": {
      components: { "C2-X1": ["C2-X2", "C2-X3", "C2-X4", "C2-Y1", "C2-Y2", "C2-Y3", "C2-Y4"], "C2-Y1": ["C2-X1", "C2-X2", "C2-X3", "C2-X4", "C2-Y2", "C2-Y3", "C2-Y4"] },
      louvain: { "C2-X1": ["C2-X2", "C2-X3", "C2-X4"], "C2-Y1": ["C2-Y2", "C2-Y3", "C2-Y4"] },
    },
    // A capture is one component whatever it covers; Louvain splits it by topic and adds the related head of elsewhere.
    "multi-topic-capture": {
      components: { "C3-M1": ["C3-M2", "C3-M3", "C3-M4"], "C3-M3": ["C3-M1", "C3-M2", "C3-M4"] },
      louvain: { "C3-M1": ["C3-M2", "C3-P"], "C3-M3": ["C3-M4", "C3-Q"] },
    },
    // The cost of similarity: a fact about another system that reads alike joins the cluster.
    "misleading-similarity": { components: { "C4-G": [] }, louvain: { "C4-G": ["C4-H", "C4-J"] } },
  }
  test.each(METHODS)("%s", async method => {
    expect(await expand(method)).toEqual(EXPECTED[scenario.name]![method])
  })
})

test("a Louvain expansion lists the members most tied to the seed first", async () => {
  const [, bridge] = CLUSTER_SCENARIOS
  const beliefs = bridge!.heads.map(head => belief(head.id, { sources: [head.capture], premises: head.premises, vector: controlledVector(head) }))
  const membership = communities(beliefs, louvainCommunities)
  const ties = membership.ties!.get("C2-X1@1")!
  const snapshot = { index: { id: "g", space: undefined as never, checkpoint: 1, active: true }, beliefs }
  const clusters = createClusters(storeOf(() => snapshot), louvainCommunities)
  await clusters.refresh({ method: ClusterMethod.Louvain })
  const { hits } = await clusters.invoke({ ref: { belief_id: "C2-X1", revision: 1 }, limit: 2 })
  const strongest = [...ties].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([key]) => key)
  expect(hits.map(hit => `${hit.belief_id}@${hit.revision}`)).toEqual(strongest)
})

test("Louvain is deterministic, leaves retired heads out and skips similarity above its bound", () => {
  const topic = { capture: "", text: "", topics: { shared: 1 } }
  const beliefs = ["B-1", "B-2", "B-3", "B-4"].map(id => belief(id, { vector: controlledVector({ ...topic, id }) }))
  beliefs.push(belief("B-5", { state: "retired", vector: controlledVector({ ...topic, id: "B-5" }) }))
  const first = communities(beliefs, louvainCommunities)
  expect(communities([...beliefs].reverse(), louvainCommunities)).toEqual(first)
  expect([...first.clusterOf.keys()]).toEqual(["B-1@1", "B-2@1", "B-3@1", "B-4@1"])
  expect(new Set(first.clusterOf.values()).size).toBe(1)
  expect(first.notes).toEqual([])

  const bounded = communities(beliefs, louvainCommunities, { ...LOUVAIN_DEFAULTS, maxSemanticHeads: 3 })
  expect(new Set(bounded.clusterOf.values()).size).toBe(4)
  expect(bounded.notes).toEqual(["No similarity edges: 4 heads exceed the bound of 3."])
})

test.each(METHODS)("%s: not ready before a refresh; a failed refresh keeps the last membership and its checkpoint", async method => {
  let snapshot: Snapshot | null = null
  let failing = false
  const clusters = createClusters(
    {
      graph: (async () => {
        if (failing) throw new Error("The database did not answer")
        return snapshot
      }) as ProjectionStore["graph"],
    },
    louvainCommunities,
  )
  const seed: BeliefRef = { belief_id: "B-1", revision: 1 }
  expect(await clusters.invoke({ ref: seed })).toMatchObject({ status: "not_ready", hits: [], limitations: ["Cluster membership is unavailable."] })
  // No active generation yet: nothing is published.
  expect(await clusters.refresh({ method })).toMatchObject({ checkpoint: 0, status: "not_ready" })
  snapshot = { index: { id: "g", space: undefined as never, checkpoint: 4, active: true }, beliefs: [belief("B-1", { sources: ["S"] }), belief("B-2", { sources: ["S"] })] }
  expect(await clusters.refresh({ method })).toEqual({ projection: "memory.cluster", checkpoint: 4, status: "ready" })
  failing = true
  await expect(clusters.refresh({ method })).rejects.toThrow("The database did not answer")
  expect(await clusters.invoke({ ref: seed })).toMatchObject({ checkpoint: 4, status: "ready", hits: [{ belief_id: "B-2", revision: 1 }] })
})

test("both methods run on the same snapshot, and Louvain without a community detection is misconfigured", async () => {
  const snapshot = { index: { id: "g", space: undefined as never, checkpoint: 2, active: true }, beliefs: [belief("B-1", { sources: ["S"] }), belief("B-2", { sources: ["S"] })] }
  const clusters = createClusters(storeOf(() => snapshot), louvainCommunities)
  const seed = { ref: { belief_id: "B-1", revision: 1 } }
  await clusters.refresh()
  expect(await clusters.invoke(seed)).toMatchObject({ native_context: { method: "components" } })
  await clusters.refresh({ method: ClusterMethod.Louvain })
  expect(await clusters.invoke(seed)).toMatchObject({ native_context: { method: "louvain" }, hits: [{ belief_id: "B-2" }] })
  expect(await clusters.disclosed.describe([seed.ref])).toMatchObject({ native_context: { method: "louvain", labels: [{ ref: "B-1@1" }] } })

  const unbound = createClusters(storeOf(() => snapshot))
  expect((await unbound.refresh({ method: ClusterMethod.Louvain }).catch(error => error)).code).toBe(OperationErrorCode.Misconfigured)
  expect(unbound.progress().status).toBe("not_ready")
})

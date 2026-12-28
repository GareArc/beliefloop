import { expect, test } from "bun:test"
import { CapabilityDescriptor } from "@beliefloop/contracts"
import { CLUSTER_CAPABILITY, components, createClusters, type IndexedBelief, NEIGHBORS_CAPABILITY } from "../../../src/modules/memory"

const belief = (id: string, links: { premises?: string[]; sources?: string[]; state?: IndexedBelief["state"] } = {}): IndexedBelief => ({
  ref: { belief_id: id },
  state: links.state ?? "active",
  text: id,
  premises: (links.premises ?? []).map(premise => ({ belief_id: premise })),
  sources: links.sources ?? [],
})

test("clusters join premises and shared captures, leave retired Beliefs out and number stably", () => {
  const { clusterOf, members } = components([
    belief("B-4", { sources: ["S-2"] }),
    belief("B-1", { sources: ["S-1"] }),
    belief("B-2", { premises: ["B-1"] }),
    belief("B-3", { sources: ["S-2"] }),
    belief("B-5", { premises: ["B-9"] }),
    belief("B-6", { sources: ["S-1"], state: "retired" }),
  ])
  expect(Object.fromEntries(clusterOf)).toEqual({ "B-1": 1, "B-2": 1, "B-3": 2, "B-4": 2, "B-5": 3 })
  expect(members.get(2)!.map(ref => ref.belief_id)).toEqual(["B-3", "B-4"])
})

test("a limit keeps the same members of a cluster, whatever their IDs are", async () => {
  const texts = ["Delta", "Alfa", "Charlie", "Bravo", "Echo"]
  const membersFor = async (idOf: (place: number) => string) => {
    const beliefs = texts.map((text, place): IndexedBelief => ({ ...belief(idOf(place), { sources: ["S"] }), text }))
    const clusters = createClusters({ graph: async () => ({ index: { id: "g", space: undefined as never, checkpoint: 1, active: true }, beliefs }) })
    await clusters.refresh()
    const { hits } = await clusters.invoke({ ref: beliefs[4]!.ref, limit: 2 })
    return hits.map(hit => beliefs.find(({ ref }) => ref.belief_id === hit.belief_id)!.text)
  }
  expect(await membersFor(place => `B-${place}`)).toEqual(["Alfa", "Bravo"])
  expect(await membersFor(place => `B-${9 - place}`)).toEqual(["Alfa", "Bravo"])
})

test("membership is published with the checkpoint of the graph it came from, and is not ready before", async () => {
  let graph: { index: { id: string; space: never; checkpoint: number; active: boolean }; beliefs: IndexedBelief[] } | null = null
  const clusters = createClusters({ graph: async () => graph })
  expect(clusters.progress()).toEqual({ projection: "memory.cluster", checkpoint: 0, status: "not_ready" })
  expect(await clusters.refresh()).toEqual({ projection: "memory.cluster", checkpoint: 0, status: "not_ready" })
  graph = { index: { id: "g", space: undefined as never, checkpoint: 7, active: true }, beliefs: [belief("B-1", { sources: ["S"] }), belief("B-2", { sources: ["S"] })] }
  expect(await clusters.refresh()).toEqual({ projection: "memory.cluster", checkpoint: 7, status: "ready" })
  graph.index.checkpoint = 9
  // Until the next refresh, what was published stays as it was.
  expect(clusters.progress().checkpoint).toBe(7)
  const members = await clusters.invoke({ ref: { belief_id: "B-1" } })
  expect(members).toMatchObject({ checkpoint: 7, hits: [{ belief_id: "B-2" }], native_context: { cluster: 1, size: 2 } })
  const described = await clusters.disclosed.describe([{ belief_id: "B-2" }, { belief_id: "B-3" }])
  expect(described).toMatchObject({ checkpoint: 7, hits: [], native_context: { labels: [{ ref: "B-2", cluster: 1 }] } })
})

test("cluster labels and expansion leave a Belief out once a refresh sees it retired", async () => {
  const [held, other] = [belief("B-1", { sources: ["S-1"] }), belief("B-2", { sources: ["S-1"] })]
  const graph = { index: { id: "g", space: undefined as never, checkpoint: 7, active: true }, beliefs: [held, other] }
  const clusters = createClusters({ graph: async () => graph })
  await clusters.refresh()
  const refs = [held.ref, other.ref]
  expect(await clusters.disclosed.describe(refs)).toMatchObject({ checkpoint: 7, native_context: { labels: [{ ref: "B-1", cluster: 1 }, { ref: "B-2", cluster: 1 }] } })
  expect((await clusters.invoke({ ref: held.ref })).hits).toEqual([other.ref])

  graph.index.checkpoint = 9
  graph.beliefs = [{ ...held, state: "retired" }, other]
  await clusters.refresh()
  expect((await clusters.disclosed.describe(refs)).native_context).toEqual({ index: "g", labels: [{ ref: "B-2", cluster: 1 }] })
  expect(await clusters.invoke({ ref: held.ref })).toMatchObject({ checkpoint: 9, hits: [], native_context: { cluster: null } })
  expect((await clusters.invoke({ ref: other.ref })).hits).toEqual([])
})

test("both native capabilities describe themselves in the shared descriptor shape", () => {
  for (const descriptor of [CLUSTER_CAPABILITY, NEIGHBORS_CAPABILITY]) {
    expect(CapabilityDescriptor.parse(descriptor)).toEqual(descriptor)
    expect(descriptor.input_schema).toMatchObject({ type: "object", required: ["ref"] })
  }
})

test("a failed refresh keeps the last membership and its checkpoint", async () => {
  type Graph = { index: { id: string; space: never; checkpoint: number; active: boolean }; beliefs: IndexedBelief[] }
  let failing = false
  const graph: Graph = { index: { id: "g", space: undefined as never, checkpoint: 4, active: true }, beliefs: [belief("B-1", { sources: ["S"] }), belief("B-2", { sources: ["S"] })] }
  const clusters = createClusters({
    graph: async () => {
      if (failing) throw new Error("The database did not answer")
      return graph
    },
  })
  expect(await clusters.refresh()).toEqual({ projection: "memory.cluster", checkpoint: 4, status: "ready" })
  failing = true
  await expect(clusters.refresh()).rejects.toThrow("The database did not answer")
  expect(await clusters.invoke({ ref: { belief_id: "B-1" } })).toMatchObject({
    checkpoint: 4,
    status: "ready",
    hits: [{ belief_id: "B-2" }],
  })
})

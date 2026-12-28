import { z } from "zod"
import {
  beliefKey,
  BeliefRef,
  BeliefState,
  type CapabilityDescriptor,
  type Id,
  type JsonValue,
  OperationError,
  OperationErrorCode,
  type ProjectionProgress,
  type ProjectionReadResult,
  ProjectionStatus,
  SEARCH_LIMIT,
} from "@beliefloop/contracts"
import { byContent } from "./documents"
import type { DisclosedProjection, IndexedBelief, ProjectionStore } from "./ports"

export const CLUSTER = "memory.cluster"

const ClusterInput = z.strictObject({
  ref: BeliefRef,
  limit: z.int().min(1).max(SEARCH_LIMIT.max).default(SEARCH_LIMIT.default),
})

export const CLUSTER_CAPABILITY: CapabilityDescriptor = {
  name: CLUSTER,
  description:
    "Other active Beliefs in the same reference cluster as the given Belief, as of the cluster checkpoint. " +
    "A cluster joins Beliefs whose bases are linked through premises or shared captures. Grouping, not evidence.",
  input_schema: z.toJSONSchema(ClusterInput, { io: "input" }) as CapabilityDescriptor["input_schema"],
}

type Published = { checkpoint: number; index: Id; clusterOf: Map<string, number>; members: Map<number, BeliefRef[]> }

// Optional cluster membership: connected components of the reference graph of active Beliefs, computed on one captured
// snapshot at W and published together with W. Its progress is its own and is never the core cursor. Kept in memory,
// so after a restart it is not ready until the first refresh.
export function createClusters(store: Pick<ProjectionStore, "graph">) {
  let published: Published | null = null

  const progress = (): ProjectionProgress =>
    published
      ? { projection: CLUSTER, checkpoint: published.checkpoint, status: ProjectionStatus.Ready }
      : { projection: CLUSTER, checkpoint: 0, status: ProjectionStatus.NotReady }

  const notYet = (): ProjectionReadResult => ({
    ...progress(),
    coverage: "Nothing: no cluster membership has been computed yet",
    limitations: ["Cluster membership is unavailable."],
    hits: [],
  })

  const disclosed: DisclosedProjection = {
    name: CLUSTER,
    progress: async () => progress(),
    async describe(hits) {
      if (!published) return notYet()
      const { clusterOf, checkpoint } = published
      const labels = hits.flatMap(ref => {
        const cluster = clusterOf.get(beliefKey(ref))
        return cluster === undefined ? [] : [{ ref: beliefKey(ref), cluster }]
      })
      return {
        ...progress(),
        coverage: `Cluster labels of the hits, computed on the active Beliefs as of commit ${checkpoint}`,
        limitations: ["Labels only. Only Beliefs active at the cluster checkpoint have labels."],
        hits: [],
        native_context: { index: published.index, labels },
      }
    },
  }

  return {
    disclosed,
    progress,
    // Captures the graph of the active generation at its checkpoint and publishes the components with it.
    async refresh(): Promise<ProjectionProgress> {
      const graph = await store.graph()
      if (graph) published = { ...components(graph.beliefs), checkpoint: graph.index.checkpoint!, index: graph.index.id }
      return progress()
    },
    async invoke(input: JsonValue): Promise<ProjectionReadResult> {
      const parsed = ClusterInput.safeParse(input)
      if (!parsed.success) throw new OperationError(OperationErrorCode.InvalidInput, z.prettifyError(parsed.error))
      if (!published) return notYet()
      const { ref, limit } = parsed.data
      const cluster = published.clusterOf.get(beliefKey(ref))
      const members = cluster === undefined ? [] : published.members.get(cluster)!
      const others = members.filter(member => member.belief_id !== ref.belief_id)
      return {
        ...progress(),
        coverage: `Active Beliefs as of commit ${published.checkpoint}`,
        limitations:
          cluster === undefined
            ? [`${beliefKey(ref)} was not an active Belief in the graph at commit ${published.checkpoint}.`]
            : ["Grouping only, not evidence. Members are the active Beliefs as of the cluster checkpoint."],
        hits: others.slice(0, limit),
        native_context: { index: published.index, cluster: cluster ?? null, size: members.length },
      }
    },
  }
}

export type Clusters = ReturnType<typeof createClusters>

// Union-find over premise links and shared captures. Retired Beliefs take no part.
export function components(beliefs: IndexedBelief[]) {
  const active = beliefs.filter(belief => belief.state === BeliefState.Active)
  const parent = new Map<string, string>()
  const find = (node: string): string => {
    const up = parent.get(node) ?? node
    if (up === node) return node
    const root = find(up)
    parent.set(node, root)
    return root
  }
  const join = (a: string, b: string) => {
    const [ra, rb] = [find(a), find(b)].sort()
    if (ra !== rb) parent.set(rb!, ra!)
  }
  const present = new Set(active.map(belief => belief.ref.belief_id))
  for (const belief of active) {
    const node = `b:${belief.ref.belief_id}`
    parent.set(node, parent.get(node) ?? node)
    for (const premise of belief.premises) if (present.has(premise.belief_id)) join(node, `b:${premise.belief_id}`)
    for (const source of belief.sources) join(node, `s:${source}`)
  }
  // Number clusters in order of their first member, so the labels do not depend on map order. A limit cuts the members in
  // this order too.
  const sorted = active.toSorted(byContent)
  const numbers = new Map<string, number>()
  const clusterOf = new Map<string, number>()
  const members = new Map<number, BeliefRef[]>()
  for (const belief of sorted) {
    const root = find(`b:${belief.ref.belief_id}`)
    if (!numbers.has(root)) numbers.set(root, numbers.size + 1)
    const cluster = numbers.get(root)!
    clusterOf.set(beliefKey(belief.ref), cluster)
    members.set(cluster, [...(members.get(cluster) ?? []), belief.ref])
  }
  return { clusterOf, members }
}

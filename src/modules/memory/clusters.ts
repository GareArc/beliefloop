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
} from "../../../contracts"
import type { CommunityDetection, DisclosedProjection, IndexedBelief, IndexedDocument, ProjectionStore } from "./ports"

export const CLUSTER = "memory.cluster"

const ClusterInput = z.strictObject({
  ref: BeliefRef,
  limit: z.int().min(1).max(SEARCH_LIMIT.max).default(SEARCH_LIMIT.default),
})

export const CLUSTER_CAPABILITY: CapabilityDescriptor = {
  name: CLUSTER,
  description:
    "Other active Belief heads in the same reference cluster as the given exact revision, as of the cluster checkpoint. " +
    "A cluster joins Beliefs whose bases are linked through premises or shared captures, and with the louvain method " +
    "also Beliefs whose stored vectors are near. native_context names the method. Grouping, not evidence.",
  input_schema: z.toJSONSchema(ClusterInput, { io: "input" }) as CapabilityDescriptor["input_schema"],
}

// How membership is computed. The application uses `components`. `louvain` is the evaluated alternative, selected per
// refresh so that an evaluation can run both on the same snapshot; see "Cluster membership" in docs/architecture.md.
export const ClusterMethod = {
  // Connected components over premise links and shared captures.
  Components: "components",
  // Louvain communities over weighted premise, shared-capture and bounded nearest-neighbor edges of the stored vectors.
  Louvain: "louvain",
} as const
export type ClusterMethod = (typeof ClusterMethod)[keyof typeof ClusterMethod]

export type LouvainSettings = {
  // Nearest neighbors per head, and the least cosine similarity that makes an edge.
  neighbors: number
  floor: number
  // Above this many heads the nearest-neighbor pass is skipped and only reference edges remain, so a refresh stays bounded.
  maxSemanticHeads: number
  weights: { premise: number; capture: number; semantic: number }
}

export const LOUVAIN_DEFAULTS: LouvainSettings = {
  neighbors: 5,
  floor: 0.85,
  maxSemanticHeads: 2_000,
  weights: { premise: 1, capture: 1, semantic: 1 },
}

export type ClusterRefresh = { method?: ClusterMethod; louvain?: Partial<LouvainSettings> }

// Membership of exact revisions. `ties` orders the other members of a head's cluster by its own edge weights, strongest
// first; without it they come in ID order.
export type Membership = {
  clusterOf: Map<string, number>
  members: Map<number, BeliefRef[]>
  ties?: Map<string, Map<string, number>>
  notes?: string[]
}

type Published = Membership & { checkpoint: number; index: Id; method: ClusterMethod }

// Optional cluster membership of the active heads, computed on one captured snapshot at W and published together with W.
// Its progress is its own and is never the core cursor. Kept in memory, so after a restart it is not ready until the
// first refresh. A failed refresh keeps the last publication. `detect` is needed for the Louvain method only.
export function createClusters(store: Pick<ProjectionStore, "graph">, detect?: CommunityDetection) {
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
      const { clusterOf, checkpoint, method } = published
      const labels = hits.flatMap(ref => {
        const cluster = clusterOf.get(beliefKey(ref))
        return cluster === undefined ? [] : [{ ref: beliefKey(ref), cluster }]
      })
      return {
        ...progress(),
        coverage: `Cluster labels of the hits, computed on the active heads as of commit ${checkpoint}`,
        limitations: ["Labels only. Only exact revisions active at the cluster checkpoint have labels."],
        hits: [],
        native_context: { index: published.index, method, labels },
      }
    },
  }

  return {
    disclosed,
    progress,
    // Captures the graph of the active generation at its checkpoint and publishes the membership with it.
    async refresh(options: ClusterRefresh = {}): Promise<ProjectionProgress> {
      const method = options.method ?? ClusterMethod.Components
      const at = <T extends { index: { id: Id; checkpoint: number | null } }>(graph: T) => ({
        checkpoint: graph.index.checkpoint!,
        index: graph.index.id,
        method,
      })
      if (method === ClusterMethod.Louvain) {
        if (!detect) throw new OperationError(OperationErrorCode.Misconfigured, "No community detection is bound")
        const graph = await store.graph({ vectors: true })
        if (graph) published = { ...communities(graph.beliefs, detect, { ...LOUVAIN_DEFAULTS, ...options.louvain }), ...at(graph) }
      } else {
        const graph = await store.graph()
        if (graph) published = { ...components(graph.beliefs), ...at(graph) }
      }
      return progress()
    },
    async invoke(input: JsonValue): Promise<ProjectionReadResult> {
      const parsed = ClusterInput.safeParse(input)
      if (!parsed.success) throw new OperationError(OperationErrorCode.InvalidInput, z.prettifyError(parsed.error))
      if (!published) return notYet()
      const { ref, limit } = parsed.data
      const key = beliefKey(ref)
      const cluster = published.clusterOf.get(key)
      const members = cluster === undefined ? [] : published.members.get(cluster)!
      const others = members.filter(member => member.belief_id !== ref.belief_id)
      const ties = published.ties?.get(key)
      if (ties) others.sort((a, b) => (ties.get(beliefKey(b)) ?? 0) - (ties.get(beliefKey(a)) ?? 0))
      return {
        ...progress(),
        coverage: `Active heads as of commit ${published.checkpoint}`,
        limitations:
          cluster === undefined
            ? [`${key} was not an active head in the graph at commit ${published.checkpoint}.`]
            : ["Grouping only, not evidence. Members are heads as of the cluster checkpoint.", ...(published.notes ?? [])],
        hits: others.slice(0, limit),
        native_context: { index: published.index, method: published.method, cluster: cluster ?? null, size: members.length },
      }
    },
  }
}

export type Clusters = ReturnType<typeof createClusters>

// Union-find over premise links and shared captures. Retired heads take no part.
export function components(beliefs: IndexedBelief[]): Membership {
  const active = beliefs.filter(belief => belief.state !== BeliefState.Retired)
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
  return numbered(active, belief => find(`b:${belief.ref.belief_id}`))
}

// Louvain communities of the active heads. A premise link weighs `premise`. The heads of one capture share `capture`
// spread over their pairs, so a large capture does not outweigh everything else. Each head links to its `neighbors`
// most similar heads at or above `floor`, weighted by how far above the floor they are. Exact cosine in memory over the
// stored vectors, at most `maxSemanticHeads`² pairs. Nodes and edges come in a fixed order, so the same snapshot gives
// the same membership.
export function communities(
  beliefs: IndexedDocument[],
  detect: CommunityDetection,
  settings: LouvainSettings = LOUVAIN_DEFAULTS,
): Membership {
  const active = beliefs
    .filter(belief => belief.state !== BeliefState.Retired)
    .sort((a, b) => a.ref.belief_id.localeCompare(b.ref.belief_id))
  const ids = active.map(belief => belief.ref.belief_id)
  const weights = new Map<string, number>()
  const add = (a: string, b: string, weight: number) => {
    if (a === b || weight <= 0) return
    const pair = a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`
    weights.set(pair, (weights.get(pair) ?? 0) + weight)
  }

  const present = new Set(ids)
  const byCapture = new Map<Id, string[]>()
  for (const belief of active) {
    for (const premise of belief.premises) {
      if (present.has(premise.belief_id)) add(belief.ref.belief_id, premise.belief_id, settings.weights.premise)
    }
    for (const source of new Set(belief.sources)) byCapture.set(source, [...(byCapture.get(source) ?? []), belief.ref.belief_id])
  }
  for (const heads of byCapture.values()) {
    const share = settings.weights.capture / Math.max(1, heads.length - 1)
    for (let i = 0; i < heads.length; i++) for (let j = i + 1; j < heads.length; j++) add(heads[i]!, heads[j]!, share)
  }

  const notes: string[] = []
  if (active.length > settings.maxSemanticHeads) {
    notes.push(`No similarity edges: ${active.length} heads exceed the bound of ${settings.maxSemanticHeads}.`)
  } else if (settings.neighbors > 0) {
    const unit = active.map(belief => normalized(belief.vector))
    const nearest = active.map(() => [] as { j: number; similarity: number }[])
    // Keeps each list sorted, most similar first, and at most `neighbors` long.
    const offer = (list: { j: number; similarity: number }[], j: number, similarity: number) => {
      if (list.length === settings.neighbors && list[list.length - 1]!.similarity >= similarity) return
      let at = list.length
      while (at > 0 && list[at - 1]!.similarity < similarity) at--
      list.splice(at, 0, { j, similarity })
      if (list.length > settings.neighbors) list.pop()
    }
    for (let i = 0; i < unit.length; i++) {
      for (let j = i + 1; j < unit.length; j++) {
        const similarity = dot(unit[i]!, unit[j]!)
        if (similarity < settings.floor) continue
        offer(nearest[i]!, j, similarity)
        offer(nearest[j]!, i, similarity)
      }
    }
    const span = Math.max(1e-9, 1 - settings.floor)
    nearest.forEach((list, i) => {
      for (const { j, similarity } of list) {
        // Halved, because a pair that is mutually nearest is added from both sides.
        add(ids[i]!, ids[j]!, (settings.weights.semantic * Math.max(1e-6, (similarity - settings.floor) / span)) / 2)
      }
    })
  }

  const edges = [...weights].map(([pair, weight]) => {
    const [a, b] = pair.split("\u0000") as [string, string]
    return { a, b, weight }
  })
  const community = detect(ids, edges)

  const keyOf = new Map(active.map(belief => [belief.ref.belief_id, beliefKey(belief.ref)]))
  const ties = new Map<string, Map<string, number>>()
  for (const { a, b, weight } of edges) {
    if (community.get(a) !== community.get(b)) continue
    for (const [from, to] of [[a, b], [b, a]] as const) {
      const own = ties.get(keyOf.get(from)!) ?? new Map<string, number>()
      own.set(keyOf.get(to)!, weight)
      ties.set(keyOf.get(from)!, own)
    }
  }
  return { ...numbered(active, belief => String(community.get(belief.ref.belief_id))), ties, notes }
}

// Numbers clusters in order of their first member, so the labels do not depend on map order.
function numbered(active: IndexedBelief[], groupOf: (belief: IndexedBelief) => string): Membership {
  const sorted = [...active].sort((a, b) => a.ref.belief_id.localeCompare(b.ref.belief_id))
  const numbers = new Map<string, number>()
  const clusterOf = new Map<string, number>()
  const members = new Map<number, BeliefRef[]>()
  for (const belief of sorted) {
    const group = groupOf(belief)
    if (!numbers.has(group)) numbers.set(group, numbers.size + 1)
    const cluster = numbers.get(group)!
    clusterOf.set(beliefKey(belief.ref), cluster)
    members.set(cluster, [...(members.get(cluster) ?? []), belief.ref])
  }
  return { clusterOf, members }
}

function normalized(vector: number[]): Float64Array {
  const unit = Float64Array.from(vector)
  const norm = Math.sqrt(dot(unit, unit))
  return norm > 0 ? unit.map(value => value / norm) : unit
}

function dot(a: Float64Array, b: Float64Array): number {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!
  return sum
}

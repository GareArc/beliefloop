import {
  type BeliefImpact,
  type BeliefReplacements,
  type EntityKey,
  EntityKind,
  type EvidenceGraph,
  type GraphEdge,
  GraphEdgeType,
  type GraphNode,
} from "../../../../contracts/http"

export type GraphLayerIndex = 0 | 1 | 2 | 3

export type GraphLayerSpec = {
  index: GraphLayerIndex
  code: string
  label: string
  y: number
}

export const GRAPH_LAYERS: readonly GraphLayerSpec[] = [
  { index: 0, code: "01", label: "SOURCES", y: -3.2 },
  { index: 1, code: "02", label: "FACTUAL BELIEFS", y: -1.05 },
  { index: 2, code: "03", label: "INFERENCES", y: 1.05 },
  { index: 3, code: "04", label: "FINDINGS & JUDGMENTS", y: 3.2 },
] as const

export type VisualNodeKind = "source" | "asserted" | "observed" | "inferred" | "ticket" | "judgment" | "gap"

export type Vec3 = [number, number, number]

export type PositionedNode = {
  id: EntityKey
  visualKind: VisualNodeKind
  layer: GraphLayerIndex
  position: Vec3
  displayId: string
  label: string
  subtitle: string
  isRoot: boolean
  isRetired: boolean
  isResolved: boolean
  impactDistance: number | null
  node: GraphNode | null
  gapReason: "missing" | "depth_limit" | "node_limit" | null
  gapBeliefId: string | null
}

export type PositionedEdge = {
  id: string
  type: GraphEdgeType | "replaced_by"
  fromId: EntityKey
  toId: EntityKey
  // Visual flow runs from supporting evidence (`sourcePosition`) up to what depends on it (`targetPosition`).
  sourcePosition: Vec3
  targetPosition: Vec3
  controlPosition: Vec3
  citationLabel: string | null
  reason: string | null
}

export type LayoutResult = {
  nodes: PositionedNode[]
  edges: PositionedEdge[]
  nodeById: Map<EntityKey, PositionedNode>
  layerBounds: { width: number; depth: number }
}

export function classifyNode(node: GraphNode): { visualKind: VisualNodeKind; layer: GraphLayerIndex } {
  switch (node.kind) {
    case EntityKind.Source:
      return { visualKind: "source", layer: 0 }
    case EntityKind.Belief:
      if (node.belief.kind === "inferred") return { visualKind: "inferred", layer: 2 }
      if (node.belief.kind === "observed") return { visualKind: "observed", layer: 1 }
      return { visualKind: "asserted", layer: 1 }
    case EntityKind.Ticket:
      return { visualKind: "ticket", layer: 3 }
    case EntityKind.Judgment:
      return { visualKind: "judgment", layer: 3 }
  }
}

function classifyGap(ref: EvidenceGraph["gaps"][number]["ref"]): { layer: GraphLayerIndex; beliefId: string | null } {
  switch (ref.kind) {
    case EntityKind.Source:
      return { layer: 0, beliefId: null }
    case EntityKind.Belief:
      return { layer: 1, beliefId: ref.belief.belief_id }
    case EntityKind.Ticket:
    case EntityKind.Judgment:
      return { layer: 3, beliefId: null }
    default:
      return { layer: 0, beliefId: null }
  }
}

function shortSourceTitle(location: string, fallback: string): string {
  if (location.startsWith("document:")) return location.slice("document:".length) || fallback
  if (location.startsWith("human:")) return "Resolution transcript"
  const prMatch = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/i.exec(location)
  if (prMatch) return `${prMatch[1]} #${prMatch[2]}`
  const last = location.split("/").findLast(Boolean)
  return last || fallback
}

function summarizeNode(node: GraphNode): { displayId: string; label: string; subtitle: string; isRetired: boolean; isResolved: boolean } {
  switch (node.kind) {
    case EntityKind.Source:
      return {
        displayId: node.displayId,
        label: shortSourceTitle(node.source.origin.location, node.displayId),
        subtitle:
          node.source.media_type === "text/x-diff" ? "Pull request diff" : node.source.media_type === "text/markdown" ? "Markdown document" : "Captured source",
        isRetired: false,
        isResolved: false,
      }
    case EntityKind.Belief:
      return {
        displayId: node.belief.displayId,
        label: node.belief.claim,
        subtitle: `${node.belief.subject} · ${node.belief.aspect}`,
        isRetired: node.belief.state === "retired",
        isResolved: false,
      }
    case EntityKind.Ticket:
      return {
        displayId: node.finding.displayId,
        label: node.finding.question,
        subtitle: node.finding.status === "resolved" ? "Resolved finding" : node.finding.delivery === "notify" ? "Priority finding" : "Open finding",
        isRetired: false,
        isResolved: node.finding.status === "resolved",
      }
    case EntityKind.Judgment:
      return {
        displayId: node.judgment.displayId,
        label: node.judgment.headline ?? `Analysis ${node.judgment.displayId}`,
        subtitle: `${node.judgment.seeds} checked · ${node.judgment.ticketIds.length} findings`,
        isRetired: false,
        isResolved: false,
      }
  }
}

export function buildImpactDistanceMap(impact: BeliefImpact | undefined): Map<EntityKey, number> {
  const map = new Map<EntityKey, number>()
  if (!impact) return map
  const beliefDistances = new Map<string, number>()
  for (const item of impact.beliefs) {
    beliefDistances.set(item.belief.ref.belief_id, item.distance)
    map.set(`belief:${item.belief.ref.belief_id}`, item.distance)
  }
  for (const item of impact.tickets) {
    let minHop = 1
    for (const via of item.via) {
      const dist = beliefDistances.get(via.belief_id)
      if (dist !== undefined) minHop = Math.max(minHop, dist + 1)
    }
    map.set(`ticket:${item.finding.id}`, minHop)
  }
  return map
}

// Compute a clean 3D layered layout with barycenter-sorted X/Z positions and curved upward evidence flow edges.
export function computeLayeredGraphLayout({
  graph,
  rootId,
  impact,
  replacements,
  showReplacements = true,
}: {
  graph: EvidenceGraph
  rootId: EntityKey
  impact?: BeliefImpact
  replacements?: BeliefReplacements
  showReplacements?: boolean
}): LayoutResult {
  const impactMap = buildImpactDistanceMap(impact)
  const rawNodes = new Map<EntityKey, GraphNode>(graph.nodes.map(n => [n.id, n]))

  // Merge replacement chain beliefs if requested and not already present in the subgraph.
  const replacementEdges: Array<{ id: string; fromId: EntityKey; toId: EntityKey; reason: string }> = []
  if (showReplacements && replacements) {
    for (const step of replacements.steps) {
      const retiredId: EntityKey = `belief:${step.retired.ref.belief_id}`
      if (!rawNodes.has(retiredId)) {
        rawNodes.set(retiredId, { id: retiredId, kind: EntityKind.Belief, ref: step.retired.ref, belief: step.retired })
      }
      if (step.replacedBy?.belief) {
        const nextId: EntityKey = `belief:${step.replacedBy.ref.belief_id}`
        if (!rawNodes.has(nextId)) {
          rawNodes.set(nextId, { id: nextId, kind: EntityKind.Belief, ref: step.replacedBy.ref, belief: step.replacedBy.belief })
        }
        replacementEdges.push({
          id: `replaced_by ${retiredId} > ${nextId}`,
          fromId: retiredId,
          toId: nextId,
          reason: step.reason,
        })
      }
    }
  }

  // Build neighbor map for barycenter sorting across adjacent strata.
  const neighbors = new Map<EntityKey, Set<EntityKey>>()
  const link = (a: EntityKey, b: EntityKey) => {
    if (!neighbors.has(a)) neighbors.set(a, new Set())
    if (!neighbors.has(b)) neighbors.set(b, new Set())
    neighbors.get(a)!.add(b)
    neighbors.get(b)!.add(a)
  }
  for (const edge of graph.edges) link(edge.from, edge.to)
  for (const edge of replacementEdges) link(edge.fromId, edge.toId)

  // Bucket every node & gap into its semantic stratum.
  const buckets: Array<
    Array<{
      id: EntityKey
      visualKind: VisualNodeKind
      layer: GraphLayerIndex
      displayId: string
      label: string
      subtitle: string
      isRoot: boolean
      isRetired: boolean
      isResolved: boolean
      node: GraphNode | null
      gapReason: "missing" | "depth_limit" | "node_limit" | null
      gapBeliefId: string | null
    }>
  > = [[], [], [], []]

  for (const node of rawNodes.values()) {
    const { visualKind, layer } = classifyNode(node)
    const meta = summarizeNode(node)
    buckets[layer]!.push({
      id: node.id,
      visualKind,
      layer,
      ...meta,
      isRoot: node.id === rootId,
      node,
      gapReason: null,
      gapBeliefId: null,
    })
  }

  for (const gap of graph.gaps) {
    if (rawNodes.has(gap.id)) continue
    const { layer, beliefId } = classifyGap(gap.ref)
    buckets[layer]!.push({
      id: gap.id,
      visualKind: "gap",
      layer,
      displayId: gap.reason === "missing" ? "Missing" : "+ Expand",
      label: gap.reason === "missing" ? `Unresolved reference (${gap.id})` : `More records beyond ${gap.reason.replace("_", " ")}`,
      subtitle: gap.reason === "missing" ? "Referenced record not found" : "Click to re-center and expand",
      isRoot: false,
      isRetired: false,
      isResolved: false,
      node: null,
      gapReason: gap.reason,
      gapBeliefId: beliefId,
    })
  }

  // Sort each bucket deterministically (root centered, then alphabetical).
  for (const bucket of buckets) {
    bucket.sort((a, b) => {
      if (a.isRoot !== b.isRoot) return a.isRoot ? -1 : 1
      return a.displayId.localeCompare(b.displayId)
    })
  }

  // Two-pass horizontal positioning: arrange nodes along a gentle curved arc in X/Z per layer.
  const xById = new Map<EntityKey, number>()
  const positionById = new Map<EntityKey, Vec3>()

  const barycenterOf = (id: EntityKey) => {
    const adj = neighbors.get(id)
    if (!adj || adj.size === 0) return 0
    let sum = 0
    let count = 0
    for (const other of adj) {
      const x = xById.get(other)
      if (x !== undefined) {
        sum += x
        count += 1
      }
    }
    return count > 0 ? sum / count : 0
  }

  const placeLayer = (layerIdx: GraphLayerIndex, useBarycenter: boolean) => {
    const bucket = buckets[layerIdx]!
    if (bucket.length === 0) return

    if (useBarycenter) {
      bucket.sort((a, b) => {
        const diff = barycenterOf(a.id) - barycenterOf(b.id)
        if (Math.abs(diff) > 0.05) return diff
        return a.displayId.localeCompare(b.displayId)
      })
    } else if (bucket.length > 2) {
      // Center the root node in the middle of its layer for balanced symmetry.
      const rootIdx = bucket.findIndex(item => item.isRoot)
      if (rootIdx > 0) {
        const [rootItem] = bucket.splice(rootIdx, 1)
        bucket.splice(Math.floor(bucket.length / 2), 0, rootItem!)
      } else if (rootIdx === 0) {
        const [rootItem] = bucket.splice(0, 1)
        bucket.splice(Math.floor(bucket.length / 2), 0, rootItem!)
      }
    }

    const y = GRAPH_LAYERS[layerIdx]!.y
    const count = bucket.length
    const maxPerRow = 6
    const spacingX = count <= 4 ? 3.2 : 2.65
    const spacingZ = 2.6

    bucket.forEach((item, idx) => {
      const row = Math.floor(idx / maxPerRow)
      const col = idx % maxPerRow
      const rowCount = Math.min(maxPerRow, count - row * maxPerRow)
      const totalRows = Math.ceil(count / maxPerRow)

      const x = (col - (rowCount - 1) / 2) * spacingX
      // Gentle horseshoe depth curve on single rows so adjacent nodes separate cleanly in 3D perspective.
      const norm = rowCount > 1 ? (col / (rowCount - 1)) * 2 - 1 : 0
      const arcZ = totalRows === 1 ? (norm * norm - 0.35) * 1.4 : (row - (totalRows - 1) / 2) * spacingZ
      // Slight per-layer depth stagger prevents strictly vertical edge occlusion.
      const layerOffsetZ = layerIdx === 0 ? 0.35 : layerIdx === 2 ? -0.25 : 0
      const z = item.isRoot ? 0 : arcZ + layerOffsetZ

      xById.set(item.id, x)
      positionById.set(item.id, [x, y, z])
    })
  }

  // Initial pass bottom-to-top, then barycenter refinement top-to-bottom and bottom-to-top.
  for (const idx of [0, 1, 2, 3] as const) placeLayer(idx, false)
  for (const idx of [2, 1, 0, 1, 2, 3] as const) placeLayer(idx, true)

  const nodes: PositionedNode[] = []
  const nodeById = new Map<EntityKey, PositionedNode>()
  let maxAbsX = 4.2
  let maxAbsZ = 2.4

  for (const bucket of buckets) {
    for (const item of bucket) {
      const pos = positionById.get(item.id) ?? [0, GRAPH_LAYERS[item.layer]!.y, 0]
      maxAbsX = Math.max(maxAbsX, Math.abs(pos[0]) + 2.1)
      maxAbsZ = Math.max(maxAbsZ, Math.abs(pos[2]) + 1.8)
      const positioned: PositionedNode = {
        ...item,
        position: pos,
        impactDistance: impactMap.get(item.id) ?? null,
      }
      nodes.push(positioned)
      nodeById.set(item.id, positioned)
    }
  }

  // Build curved 3D edges. In BeliefLoop, data edges go from dependent (`from`) -> evidence (`to`).
  // Visually, evidence particles flow from `to` (supporting evidence) -> `from` (dependent record),
  // except `answered_in` (resolution belief flows out of ticket) and `replaced_by` (retired -> replacement).
  const edges: PositionedEdge[] = []

  const makeEdge = (
    id: string,
    type: GraphEdgeType | "replaced_by",
    fromId: EntityKey,
    toId: EntityKey,
    citationLabel: string | null,
    reason: string | null,
    indexSeed: number,
  ) => {
    const fromNode = nodeById.get(fromId)
    const toNode = nodeById.get(toId)
    if (!fromNode || !toNode) return

    // Flow direction: supporting evidence -> dependent consumer.
    const reverseFlow = type !== "replaced_by" && type !== GraphEdgeType.AnsweredIn
    const sourcePos = reverseFlow ? toNode.position : fromNode.position
    const targetPos = reverseFlow ? fromNode.position : toNode.position

    const midX = (sourcePos[0] + targetPos[0]) / 2
    const midY = (sourcePos[1] + targetPos[1]) / 2
    const midZ = (sourcePos[2] + targetPos[2]) / 2
    const sameLayer = Math.abs(sourcePos[1] - targetPos[1]) < 0.2
    const bowDirection = indexSeed % 2 === 0 ? 1 : -1
    const controlPosition: Vec3 = sameLayer ? [midX, midY + 0.95, midZ + bowDirection * 0.7] : [midX + bowDirection * 0.22, midY, midZ + bowDirection * 0.45]

    edges.push({
      id,
      type,
      fromId,
      toId,
      sourcePosition: sourcePos,
      targetPosition: targetPos,
      controlPosition,
      citationLabel,
      reason,
    })
  }

  graph.edges.forEach((edge: GraphEdge, idx: number) => {
    const locators = edge.citations.map(c => c.locator).filter((loc): loc is string => Boolean(loc))
    const citationLabel = locators.length > 0 ? locators.join(", ") : null
    makeEdge(edge.id, edge.type, edge.from, edge.to, citationLabel, edge.reason, idx)
  })

  replacementEdges.forEach((edge, idx) => {
    makeEdge(edge.id, "replaced_by", edge.fromId, edge.toId, null, edge.reason, idx + 1)
  })

  return {
    nodes,
    edges,
    nodeById,
    layerBounds: {
      width: Math.min(22, Math.max(10.5, maxAbsX * 2)),
      depth: Math.min(13, Math.max(5.8, maxAbsZ * 2)),
    },
  }
}

// Compute the full connected focus neighborhood (node + transitive upstream & downstream paths) for spotlight dimming.
export function computeFocusSet(focusId: EntityKey | null, edges: readonly PositionedEdge[]): { nodes: Set<EntityKey>; edges: Set<string> } {
  const focusNodes = new Set<EntityKey>()
  const focusEdges = new Set<string>()
  if (!focusId) return { nodes: focusNodes, edges: focusEdges }

  focusNodes.add(focusId)

  // Walk upstream (from -> to) and downstream (to -> from) separately so we trace true causal chains without flooding unrelated siblings.
  const walk = (direction: "up" | "down") => {
    const queue: EntityKey[] = [focusId]
    const seen = new Set<EntityKey>([focusId])
    while (queue.length > 0) {
      const current = queue.shift()!
      for (const edge of edges) {
        const match = direction === "up" ? edge.fromId === current : edge.toId === current
        if (!match) continue
        const next = direction === "up" ? edge.toId : edge.fromId
        focusEdges.add(edge.id)
        focusNodes.add(next)
        if (!seen.has(next)) {
          seen.add(next)
          queue.push(next)
        }
      }
    }
  }

  walk("up")
  walk("down")
  return { nodes: focusNodes, edges: focusEdges }
}

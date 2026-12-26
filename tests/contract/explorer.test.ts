import { describe, expect, test } from "bun:test"
import { EvidenceGraph, edgeId, EXPLORER_OPERATIONS, findGraphProblem, GapReason, type GraphNode, HttpMethod, linksOf, toGraph } from "../../contracts/http"
import { EXAMPLES, NAMED_EXAMPLES } from "../../contracts/http/examples"

type Named = { root: string; graph: EvidenceGraph }
const named = (name: "getBeliefGraph" | "getTicketGraph") => Object.entries(NAMED_EXAMPLES[name]!.responses!).map(([example, { value }]) => [`${name}: ${example}`, value as Named] as const)
const GRAPHS: (readonly [string, Named])[] = [
  ["getBeliefGraph", EXAMPLES.getBeliefGraph.response],
  ["getTicketGraph", EXAMPLES.getTicketGraph.response],
  ...named("getBeliefGraph"),
  ...named("getTicketGraph"),
]
const graphOf = (example: string) => GRAPHS.find(([name]) => name.endsWith(example))![1].graph
const beliefNode = (graph: EvidenceGraph, id: string) => graph.nodes.find((node): node is Extract<GraphNode, { kind: "belief" }> => node.kind === "belief" && node.id === id)!

describe("a graph of evidence", () => {
  test.each(GRAPHS)("%s: every edge ends at a node or at a gap, and no ID comes twice", (_, { root, graph }) => {
    const ends = [...graph.nodes, ...graph.gaps].map(({ id }) => id)
    expect(new Set(ends).size).toBe(ends.length)
    expect(new Set(graph.edges.map(({ id }) => id)).size).toBe(graph.edges.length)
    expect(graph.edges.flatMap(({ from, to }) => [from, to]).filter(end => !ends.includes(end))).toEqual([])
    expect(graph.nodes.map(({ id }) => id)).toContain(root)
    expect(graph.isComplete).toBe(graph.gaps.length === 0 && graph.unlisted === 0)
  })

  test("a Belief that two branches share stands there once, with an edge from each", () => {
    const { nodes, edges } = graphOf("sharedAncestor")
    expect(nodes.filter(({ id }) => id === "belief:belief-rule@1")).toHaveLength(1)
    expect(edges.filter(({ to }) => to === "belief:belief-rule@1").map(({ from }) => from).sort()).toEqual(["belief:belief-desktop-fits@1", "belief:belief-gap@1"])
  })

  test("retired evidence is there, is marked and still leads to its capture", () => {
    const graph = graphOf("sharedAncestor")
    const retired = beliefNode(graph, "belief:belief-desktop@1")
    expect(retired.belief.state).toBe("retired")
    expect(retired.ref.revision).toBe(1)
    expect(graph.edges).toContainEqual(expect.objectContaining({ type: "cites", from: retired.id, to: "source:source-upload-rules-1" }))
  })

  test("a missing record and one behind a limit are gaps that say which of both they are", () => {
    expect(graphOf("missingRecord").gaps).toEqual([{ id: "source:source-pull-412", ref: { kind: "source", source: { source_id: "source-pull-412" } }, reason: "missing" }])
    const truncated = graphOf("truncated")
    expect(new Set(truncated.gaps.map(({ reason }) => reason))).toEqual(new Set(["depth_limit"]))
    expect(truncated).toMatchObject({ unlisted: 12, isComplete: false })
  })

  test("no operation of the explorer changes anything", () => {
    expect(Object.values(EXPLORER_OPERATIONS).filter(({ method }) => method !== HttpMethod.Get)).toEqual([])
  })
})

describe("closing a graph", () => {
  const { belief } = EXAMPLES.getBelief.response
  const node = beliefNode(graphOf("getBeliefGraph"), `belief:${belief.id}@${belief.revision}`)
  const twice = { ...belief, basis: { ...belief.basis, source_refs: [{ source_id: "s", locator: "L1" }, { source_id: "s", locator: "L4" }, { source_id: "s", locator: "L1" }] } }

  test("links between the same records become one edge that keeps every citation once", () => {
    const { edges, gaps } = toGraph([node, node], linksOf(twice))
    expect(edges.map(({ citations }) => citations)).toEqual([[{ source_id: "s", locator: "L1" }, { source_id: "s", locator: "L4" }]])
    expect(gaps).toEqual([{ id: "source:s", ref: { kind: "source", source: { source_id: "s" } }, reason: "missing" }])
  })

  test("an end that a limit left out says so", () => {
    expect(toGraph([node], linksOf(twice), { cut: { "source:s": GapReason.NodeLimit } }).gaps[0]!.reason).toBe("node_limit")
    expect(toGraph([node], [], { unlisted: 2 }).isComplete).toBe(false)
  })

  test("a graph that is not closed is refused", () => {
    const graph = toGraph([node], linksOf(twice))
    expect(findGraphProblem(graph)).toBeNull()
    const edge = graph.edges[0]!
    const elsewhere = { ...edge, to: "source:other" }
    const broken: Partial<EvidenceGraph>[] = [
      { gaps: [] },
      { nodes: [node, node] },
      { edges: [edge, edge] },
      { edges: [{ ...elsewhere, id: edgeId(elsewhere) }] },
      { edges: [{ ...edge, citations: [] }] },
      { edges: [{ ...edge, id: "other" }] },
      { isComplete: true },
      { gaps: [{ ...graph.gaps[0]!, ref: { kind: "source", source: { source_id: "other" } } }] },
    ]
    for (const change of broken) expect(EvidenceGraph.safeParse({ ...graph, ...change }).success, JSON.stringify(change)).toBe(false)
  })
})

test("the limits of a graph are bounded, and its defaults are filled in", () => {
  const { query } = EXPLORER_OPERATIONS.getBeliefGraph
  expect(query.parse({})).toEqual({ direction: "both", depth: 3, nodes: 100 })
  for (const refused of [{ depth: "0" }, { depth: "11" }, { nodes: "0" }, { nodes: "201" }, { direction: "sideways" }]) expect(query.safeParse(refused).success, JSON.stringify(refused)).toBe(false)
})

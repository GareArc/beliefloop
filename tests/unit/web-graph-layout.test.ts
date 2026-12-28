import { describe, expect, test } from "bun:test"
import { EXAMPLES } from "../../contracts/http/examples"
import { computeFocusSet, computeLayeredGraphLayout, GRAPH_LAYERS } from "../../web/src/features/graph/graph-layout"

describe("graph-layout", () => {
  const sample = EXAMPLES.getBeliefGraph.response
  const impact = EXAMPLES.getBeliefImpact.response
  const replacements = EXAMPLES.getBeliefReplacements.response

  test("places sources, factual beliefs, inferences, and findings on distinct Y strata", () => {
    const layout = computeLayeredGraphLayout({
      graph: sample.graph,
      rootId: sample.root,
      impact,
      replacements,
    })

    expect(layout.nodes.length).toBeGreaterThanOrEqual(sample.graph.nodes.length)
    expect(layout.edges.length).toBeGreaterThanOrEqual(sample.graph.edges.length)

    const sourceNode = layout.nodes.find(n => n.visualKind === "source")
    const factualNode = layout.nodes.find(n => n.visualKind === "asserted" || n.visualKind === "observed")
    const inferredNode = layout.nodes.find(n => n.visualKind === "inferred")
    const ticketNode = layout.nodes.find(n => n.visualKind === "ticket")

    expect(sourceNode?.position[1]).toBe(GRAPH_LAYERS[0]!.y)
    expect(factualNode?.position[1]).toBe(GRAPH_LAYERS[1]!.y)
    expect(inferredNode?.position[1]).toBe(GRAPH_LAYERS[2]!.y)
    expect(ticketNode?.position[1]).toBe(GRAPH_LAYERS[3]!.y)
  })

  test("guarantees non-overlapping positions within each stratum", () => {
    const layout = computeLayeredGraphLayout({
      graph: sample.graph,
      rootId: sample.root,
    })

    for (let i = 0; i < layout.nodes.length; i += 1) {
      for (let j = i + 1; j < layout.nodes.length; j += 1) {
        const a = layout.nodes[i]!
        const b = layout.nodes[j]!
        if (a.layer !== b.layer) continue
        const dx = a.position[0] - b.position[0]
        const dz = a.position[2] - b.position[2]
        expect(Math.hypot(dx, dz)).toBeGreaterThan(1.5)
      }
    }
  })

  test("computes upstream and downstream causal focus neighborhood and impact distances", () => {
    const layout = computeLayeredGraphLayout({
      graph: sample.graph,
      rootId: sample.root,
      impact,
    })

    const focus = computeFocusSet(sample.root, layout.edges)
    expect(focus.nodes.has(sample.root)).toBe(true)
    expect(focus.edges.size).toBeGreaterThan(0)
    // Root inference rests on factual beliefs which cite sources, and ticket asks about root.
    expect(layout.nodes.some(n => n.impactDistance !== null)).toBe(true)
  })
})

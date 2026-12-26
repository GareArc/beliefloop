import { type Belief, BeliefKind, type BeliefRef, beliefKey, type Id, type Source } from "../../../contracts"
import {
  ApiError,
  ApiErrorCode,
  displayId,
  DisplayKind,
  EntityKind,
  entityKey,
  type EXPLORER_OPERATIONS,
  GapReason,
  GraphDirection,
  GraphEdgeType,
  type GraphLink,
  type Handlers,
  linksOf,
  toGraph,
} from "../../../contracts/http"
import type { BeliefCatalog } from "../../modules/cognitive-core"
import type { Interaction } from "../../modules/interaction"
import { admittedBy } from "../../modules/trace"
import type { FindingViews } from "../findings"
import { type BeliefViews, refOf } from "./beliefs"
import { adoptedBy, beliefNodes, beliefOf, findingNodes, sourceNodes, sourceOf, ticketOf } from "./graph"

export type BeliefGraphPorts = {
  catalog: Pick<BeliefCatalog, "exactly" | "restingOn" | "sourcesOf" | "commitsWriting">
  interaction: Pick<Interaction, "citing" | "findByOperations">
  findings: Pick<FindingViews, "named">
  views: Pick<BeliefViews, "cited">
}

// How many records behind a limit an answer names. The others are only counted.
const NAMED_GAPS = 100

const keyOf = (belief: Belief) => beliefKey(refOf(belief))
const distinct = <T>(items: T[], idOf: (item: T) => string): T[] => [...new Map(items.map(item => [idOf(item), item])).values()]

// The exact revisions that this one leads to: its premises, and the revision before it.
const before = ({ id, revision }: Belief): BeliefRef[] => (revision > 1 ? [{ belief_id: id, revision: revision - 1 }] : [])
const neededBy = (belief: Belief): BeliefRef[] => [...belief.basis.premise_refs, ...before(belief)]
const linksFrom = (belief: Belief): GraphLink[] => [
  ...linksOf(belief),
  ...before(belief).map(ref => ({ type: GraphEdgeType.Follows, from: beliefOf(refOf(belief)), to: beliefOf(ref) })),
]

// One exact revision with what it rests on and what rests on it, along recorded references alone. Each ring around it costs
// the same few reads, however many records it holds. Only a published Ticket can come in, because the owner of the Tickets
// is asked and never a judgment.
export function createBeliefGraph({ catalog, interaction, findings, views }: BeliefGraphPorts): Handlers<typeof EXPLORER_OPERATIONS>["getBeliefGraph"] {
  // Which of these Beliefs came from the resolution of a Ticket. The answer of a person is always asserted.
  async function answersAmong(beliefs: Belief[]): Promise<{ belief: BeliefRef; ticketId: Id }[]> {
    const asserted = new Set(beliefs.filter(({ kind }) => kind === BeliefKind.Asserted).map(keyOf))
    const entries = await catalog.commitsWriting(beliefs.map(refOf).filter(ref => asserted.has(beliefKey(ref))))
    const causes = [...new Set(entries.flatMap(({ commit }) => commit.causes))]
    const records = causes.length === 0 ? [] : await interaction.findByOperations(causes)
    return records.flatMap(record => admittedBy(record).filter(ref => asserted.has(beliefKey(ref))).map(belief => ({ belief, ticketId: record.ticket.id })))
  }

  type Way = { isUp: boolean; isDown: boolean }
  type Ring = { up: Belief[]; down: Belief[] }
  // What stands one step from these Beliefs: up from the ones and down from the others. `known` is left out, and without
  // `steps` every Belief is. `more` counts the dependents that `limit` cut off. A premise that is not found is in no list.
  async function lookAround(ring: Ring, { isUp, isDown }: Way, { known, steps, limit }: { known: BeliefRef[]; steps: boolean; limit: number }) {
    const isKnown = new Set(known.map(beliefKey))
    const beliefs = distinct([...ring.up, ...ring.down], keyOf)
    const upward = distinct(steps ? ring.up.flatMap(neededBy) : [], beliefKey).filter(ref => !isKnown.has(beliefKey(ref)))
    const later = (steps ? ring.down : []).map(({ id, revision }) => ({ belief_id: id, revision: revision + 1 })).filter(ref => !isKnown.has(beliefKey(ref)))
    const [named, resting, sources, asking, answers] = await Promise.all([
      catalog.exactly([...upward, ...later]),
      catalog.restingOn((steps ? ring.down : []).map(refOf), { except: [...known, ...upward, ...later], limit }),
      catalog.sourcesOf(isUp ? [...new Set(beliefs.flatMap(({ basis }) => basis.source_refs.map(({ source_id }) => source_id)))] : []),
      isDown ? interaction.citing(beliefs.map(refOf)) : [],
      isUp ? answersAmong(beliefs) : [],
    ])
    const found = new Map(named.map(belief => [keyOf(belief), belief]))
    const present = (refs: BeliefRef[]) => refs.flatMap(ref => found.get(beliefKey(ref)) ?? [])
    const up = present(upward)
    return {
      up,
      down: distinct([...present(later), ...resting.revisions], keyOf).filter(belief => !up.includes(belief)),
      more: resting.total.revisions - resting.revisions.length,
      sources: distinct(beliefs.flatMap(({ basis }) => basis.source_refs), ({ source_id }) => source_id).flatMap(({ source_id }) => sources.find(({ id }) => id === source_id) ?? []),
      tickets: [...new Set([...asking, ...answers.map(({ ticketId }) => ticketId)])],
      answers,
    }
  }

  return async ({ params: { beliefKey: root }, query: { direction, depth, nodes: nodeLimit }, viewerId }) => {
    const [start] = await catalog.exactly([root])
    if (!start) throw new ApiError(ApiErrorCode.NotFound, "There is no such Belief")
    const way: Way = { isUp: direction !== GraphDirection.Downstream, isDown: direction !== GraphDirection.Upstream }

    // Ring by ring, so that a limit cuts off the farthest. Captures and Tickets stand one step from their Belief.
    const distances = new Map([[keyOf(start), 0]])
    const beliefs = [start]
    const captures = new Map<Id, Source>()
    const tickets = new Set<Id>()
    const reached: Ring = { up: way.isUp ? [start] : [], down: way.isDown ? [start] : [] }
    const room = () => nodeLimit - beliefs.length - captures.size - tickets.size
    let ring: Ring = { up: [...reached.up], down: [...reached.down] }
    for (let distance = 1; distance <= depth + 1 && ring.up.length + ring.down.length > 0 && room() > 0; distance++) {
      const near = await lookAround(ring, way, { known: beliefs.map(refOf), steps: distance <= depth, limit: room() })
      const include = (found: Belief[]) => {
        const taken = found.slice(0, room())
        for (const belief of taken) distances.set(keyOf(belief), distance)
        beliefs.push(...taken)
        return taken
      }
      ring = { up: include(near.up), down: include(near.down) }
      reached.up.push(...ring.up)
      reached.down.push(...ring.down)
      for (const source of near.sources) if (room() > 0) captures.set(source.id, source)
      for (const ticketId of near.tickets) if (room() > 0) tickets.add(ticketId)
    }

    // One more look at everything that is in finds the links among them, and what a limit left out.
    const known = beliefs.map(refOf)
    const edge = await lookAround(reached, way, { known, steps: true, limit: NAMED_GAPS })
    const distanceOf = (belief: Belief) => distances.get(keyOf(belief))!
    const names = (from: Belief, to: Belief) => neededBy(from).some(ref => beliefKey(ref) === keyOf(to))
    const reasonOf = (neighbours: Belief[]) => (Math.min(...neighbours.map(distanceOf)) < depth ? GapReason.NodeLimit : GapReason.DepthLimit)
    const behind = [
      ...edge.up.map(belief => ({ ref: beliefOf(refOf(belief)), reason: reasonOf(reached.up.filter(from => names(from, belief))) })),
      ...edge.down.map(belief => ({ ref: beliefOf(refOf(belief)), reason: reasonOf(reached.down.filter(to => names(belief, to))) })),
      ...edge.sources.filter(({ id }) => !captures.has(id)).map(({ id }) => ({ ref: sourceOf({ source_id: id }), reason: GapReason.NodeLimit })),
      ...edge.tickets.filter(id => !tickets.has(id)).map(id => ({ ref: ticketOf(id), reason: GapReason.NodeLimit })),
    ]
    const named = behind.slice(0, NAMED_GAPS)
    const cut = Object.fromEntries(named.map(({ ref, reason }) => [entityKey(ref), reason]))

    const [cited, found] = await Promise.all([
      views.cited(known),
      findings.named([...tickets, ...named.flatMap(({ ref }) => (ref.kind === EntityKind.Ticket ? [ref.ticketId] : []))], viewerId),
    ])
    const nodes = [
      ...beliefNodes(cited),
      ...sourceNodes([...captures.values()].map(source => ({ ref: { source_id: source.id }, displayId: displayId(DisplayKind.Source, source.id), source }))),
      ...findingNodes(found.flatMap(({ finding }) => (tickets.has(finding.id) ? [finding] : []))),
    ]
    // A reference of a record that was followed, and that leads to nothing.
    const isPresent = new Set([...beliefs, ...edge.up].map(keyOf))
    const lost = [
      ...reached.up.flatMap(neededBy).filter(ref => !isPresent.has(beliefKey(ref))).map(beliefOf),
      ...(way.isUp ? beliefs : []).flatMap(({ basis }) => basis.source_refs).filter(({ source_id }) => !edge.sources.some(({ id }) => id === source_id)).map(sourceOf),
    ]
    const inside = new Set(nodes.map(({ id }) => id))
    const outside = new Set([...Object.keys(cut), ...lost.map(entityKey)])
    // Of a record that was reached, a link to something else is no part of this question.
    const links = [
      ...distinct([...beliefs, ...edge.up, ...edge.down], keyOf).flatMap(linksFrom),
      ...found.flatMap(({ ticket }) => adoptedBy(ticket)),
      ...edge.answers.map(({ belief, ticketId }) => ({ type: GraphEdgeType.AnsweredIn, from: beliefOf(belief), to: ticketOf(ticketId) })),
    ].filter(({ from, to }) => {
      const [start, end] = [entityKey(from), entityKey(to)]
      return inside.has(start) ? inside.has(end) || outside.has(end) : outside.has(start) && inside.has(end)
    })
    return {
      root: entityKey(beliefOf(root)),
      direction,
      depth,
      nodeLimit,
      graph: toGraph(nodes, links, { cut, unlisted: behind.length - named.length + edge.more }),
    }
  }
}

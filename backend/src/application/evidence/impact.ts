import { type Belief, type BeliefRef, beliefKey, type Id, refOf, type Ticket } from "@beliefloop/contracts"
import { ApiError, ApiErrorCode, type BeliefImpact, type EXPLORER_OPERATIONS, FindingStatus, type FindingSummary, type Handlers, NOT_SHOWN, ShortenedList } from "@beliefloop/contracts/http"
import type { BeliefCatalog } from "../../modules/cognitive-core"
import type { CitedEvidence, Interaction } from "../../modules/interaction"
import type { FindingViews } from "../findings"
import { type BeliefViews, distinctSources } from "./beliefs"
import { distinctRefs, evidenceFrom } from "./trace"

export type ReachPorts = { catalog: Pick<BeliefCatalog, "restingOn" | "countRestingOn">; interaction: Pick<Interaction, "citing">; findings: Pick<FindingViews, "named"> }
export type ImpactPorts = { catalog: Pick<BeliefCatalog, "named">; views: Pick<BeliefViews, "summaries" | "sources"> }

export type Impact = {
  // Each Belief once, the nearest first, with its shortest distance. `via` is all of its premises that are one step nearer.
  beliefs: { distance: number; belief: Belief; via: BeliefRef[] }[]
  // `via` is everything that the Ticket names, at any distance.
  tickets: { ticket: Ticket; finding: FindingSummary; via: BeliefRef[] }[]
  // How many more Beliefs stand just behind the limit.
  unlisted: number
  omitted: ShortenedList[]
}

// How far an answer goes in either direction. Each step is one read, so this bounds the reads as `limit` bounds the records.
const MAX_STEPS = 20

// What rests on these Beliefs, along premises alone, and the Tickets about all of them. One read for each distance, however
// many Beliefs stand there. It asks for at most `limit` Beliefs and `limit` Tickets, and says so if there are more. Tickets that
// name anything of `except` are left out as if they did not exist.
export function createImpactReader({ catalog, interaction, findings }: ReachPorts) {
  return async (roots: BeliefRef[], { limit, except }: { limit: number; except?: CitedEvidence }, viewerId: Id): Promise<Impact> => {
    const reached: { distance: number; belief: Belief }[] = []
    const visited = distinctRefs(roots)
    const distances = new Map(visited.map(ref => [beliefKey(ref), 0]))
    let ring = visited.slice()
    let isCut = false
    for (let distance = 1; ring.length > 0 && !isCut && distance <= MAX_STEPS; distance++) {
      const room = limit - reached.length
      // One more than there is room for tells whether there are more.
      const beliefs = await catalog.restingOn(ring.map(beliefKey), { except: visited.map(beliefKey), limit: room + 1 })
      const taken = beliefs.slice(0, room)
      isCut = beliefs.length > room
      reached.push(...taken.map(belief => ({ distance, belief })))
      ring = taken.map(refOf)
      for (const ref of ring) distances.set(beliefKey(ref), distance)
      visited.push(...ring)
    }
    const known = visited.map(beliefKey)
    // Something can be left if a limit ended the loop with Beliefs whose dependents nobody looked at.
    const unlisted = isCut || ring.length > 0 ? await catalog.countRestingOn(known, { except: known }) : 0

    const ticketIds = await interaction.citing({ beliefs: visited }, { except, limit: limit + 1 })
    const found = await findings.named(ticketIds.slice(0, limit), viewerId)
    return {
      beliefs: reached.map(({ distance, belief }) => ({ distance, belief, via: distinctRefs(belief.basis.premise_refs).filter(ref => distances.get(beliefKey(ref)) === distance - 1) })),
      tickets: found.map(({ ticket, finding }) => ({ ticket, finding, via: distinctRefs([ticket.target, ...ticket.basis.premise_refs]).filter(ref => distances.has(beliefKey(ref))) })),
      unlisted,
      omitted: [...(unlisted > 0 ? [ShortenedList.Beliefs] : []), ...(ticketIds.length > limit ? [ShortenedList.Tickets] : [])],
    }
  }
}
export type ImpactReader = ReturnType<typeof createImpactReader>

// The Beliefs of an impact as a view shows them.
export async function shownBeliefs(views: Pick<BeliefViews, "summaries">, beliefs: Impact["beliefs"]): Promise<BeliefImpact["beliefs"]> {
  const shown = await views.summaries(beliefs.map(({ belief }) => belief))
  return beliefs.map(({ distance, via }, index) => ({ belief: shown[index]!, distance, via }))
}

export function createBeliefImpact({ catalog, views }: ImpactPorts, impactOf: ImpactReader): Handlers<typeof EXPLORER_OPERATIONS>["getBeliefImpact"] {
  return async ({ params: { beliefId: { belief_id: beliefId } }, query: { nodes }, viewerId }) => {
    const [root] = await catalog.named([beliefId])
    if (!root) throw new ApiError(ApiErrorCode.NotFound, "There is no such Belief")
    const ref = refOf(root)
    const { beliefs, tickets, unlisted, omitted } = await impactOf([ref], { limit: nodes }, viewerId)
    // What else they name, down to the captures. Where a limit left something out, a way can lead back here, and ends.
    const own = [ref, ...beliefs.map(({ belief }) => refOf(belief))]
    const bases = [...beliefs.map(({ belief }) => belief), ...tickets.map(({ ticket }) => ticket)].map(({ basis }) => basis)
    const others = await evidenceFrom(catalog, [...bases.flatMap(({ premise_refs }) => premise_refs), ...tickets.map(({ ticket }) => ticket.target)], { except: own, limit: nodes, steps: MAX_STEPS })
    const cited = distinctSources([...bases, ...others.nodes.flatMap(({ belief }) => belief?.basis ?? [])].flatMap(({ source_refs }) => source_refs))
    const [shown, sources] = await Promise.all([shownBeliefs(views, beliefs), views.sources(cited.slice(0, nodes))])
    if (others.isCut || cited.length > nodes) omitted.push(ShortenedList.Sources)
    const missing = [
      ...others.nodes.filter(({ belief }) => !belief).map(({ ref }) => ({ what: "belief", id: beliefKey(ref) })),
      ...[...new Set(sources.filter(({ source }) => !source).map(({ ref }) => ref.source_id))].map(id => ({ what: "source", id })),
    ]
    const count = (state: Belief["state"]) => shown.filter(({ belief }) => belief.state === state).length
    const resolved = tickets.filter(({ finding }) => finding.status === FindingStatus.Resolved).length
    return {
      ref,
      counts: {
        beliefs: { active: count("active"), retired: count("retired") },
        tickets: { open: tickets.length - resolved, resolved },
        sources: new Set(sources.map(({ ref }) => ref.source_id)).size,
      },
      beliefs: shown,
      tickets: tickets.map(({ finding, via }) => ({ finding, via })),
      sources,
      unlisted,
      omitted,
      missing,
      isComplete: omitted.length === 0 && missing.length === 0,
      notShown: NOT_SHOWN,
    }
  }
}

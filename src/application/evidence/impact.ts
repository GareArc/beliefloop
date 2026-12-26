import { type Belief, type BeliefRef, beliefKey, type Id, type Ticket } from "../../../contracts"
import { ApiError, ApiErrorCode, type BeliefImpact, type EXPLORER_OPERATIONS, FindingStatus, type FindingSummary, type Handlers, NOT_SHOWN } from "../../../contracts/http"
import type { BeliefCatalog } from "../../modules/cognitive-core"
import type { Interaction } from "../../modules/interaction"
import type { FindingViews } from "../findings"
import { type BeliefViews, refOf } from "./beliefs"
import { distinctRefs, evidenceFrom } from "./trace"

export type ReachPorts = { catalog: Pick<BeliefCatalog, "restingOn">; interaction: Pick<Interaction, "citing">; findings: Pick<FindingViews, "named"> }
export type ImpactPorts = { catalog: Pick<BeliefCatalog, "exactly">; views: Pick<BeliefViews, "cited" | "sources"> }

export type Impact = {
  // Each Belief once, the nearest first, with every revision of it that rests on a root. `via` is one step before.
  beliefs: { distance: number; revisions: Belief[]; via: BeliefRef[] }[]
  tickets: { ticket: Ticket; finding: FindingSummary; via: BeliefRef[] }[]
  // How many more Beliefs stand just behind the limit.
  unlisted: number
}

// Everything that rests on these exact revisions, along premises alone. One read for each distance, however many Beliefs
// stand there. A Belief that several ways lead to stands there once.
export function createImpactReader({ catalog, interaction, findings }: ReachPorts) {
  return async (roots: BeliefRef[], limit: number, viewerId: Id): Promise<Impact> => {
    const reached = new Map<Id, { distance: number; revisions: Belief[] }>()
    const visited = distinctRefs(roots)
    let ring = visited.slice()
    let isCut = false
    for (let distance = 1; ring.length > 0 && !isCut; distance++) {
      const { revisions, total } = await catalog.restingOn(ring, { except: visited, limit })
      isCut = total.revisions > revisions.length
      ring = []
      for (const belief of revisions) {
        const known = reached.get(belief.id)
        if (!known && reached.size === limit) {
          isCut = true
          continue
        }
        if (known) known.revisions.push(belief)
        else reached.set(belief.id, { distance, revisions: [belief] })
        ring.push(refOf(belief))
      }
      visited.push(...ring)
    }
    const behind = isCut ? (await catalog.restingOn(visited, { except: visited, exceptBeliefs: [...reached.keys()], limit: 1 })).total.beliefs : 0

    const isVisited = new Set(visited.map(beliefKey))
    const viaOf = (refs: BeliefRef[]) => distinctRefs(refs).filter(ref => isVisited.has(beliefKey(ref)))
    const found = await findings.named(await interaction.citing(visited), viewerId)
    return {
      beliefs: [...reached.values()].map(({ distance, revisions }) => ({ distance, revisions, via: viaOf(revisions.flatMap(({ basis }) => basis.premise_refs)) })),
      tickets: found.map(({ ticket, finding }) => ({ ticket, finding, via: viaOf([ticket.target, ...ticket.basis.premise_refs]) })),
      unlisted: behind,
    }
  }
}
export type ImpactReader = ReturnType<typeof createImpactReader>

// The Beliefs of an impact as a view shows them.
export async function shownBeliefs(views: Pick<BeliefViews, "cited">, beliefs: Impact["beliefs"]): Promise<BeliefImpact["beliefs"]> {
  const shown = await views.cited(beliefs.map(({ revisions }) => refOf(revisions.at(-1)!)))
  return beliefs.map(({ distance, via }, index) => ({ belief: shown[index]!.belief!, distance, via }))
}

export function createBeliefImpact({ catalog, views }: ImpactPorts, impactOf: ImpactReader): Handlers<typeof EXPLORER_OPERATIONS>["getBeliefImpact"] {
  return async ({ params: { beliefKey: ref }, query: { nodes }, viewerId }) => {
    if ((await catalog.exactly([ref])).length === 0) throw new ApiError(ApiErrorCode.NotFound, "There is no such Belief")
    const { beliefs, tickets, unlisted } = await impactOf([ref], nodes, viewerId)
    // What else they name, down to the captures. Where a limit left something out, a way can lead back here, and ends.
    const own = [ref, ...beliefs.flatMap(({ revisions }) => revisions.map(refOf))]
    const bases = [...beliefs.flatMap(({ revisions }) => revisions), ...tickets.map(({ ticket }) => ticket)].map(({ basis }) => basis)
    const others = await evidenceFrom(catalog, [...bases.flatMap(({ premise_refs }) => premise_refs), ...tickets.map(({ ticket }) => ticket.target)], own)
    const [shown, sources] = await Promise.all([
      shownBeliefs(views, beliefs),
      views.sources([...bases, ...others.flatMap(({ belief }) => belief?.basis ?? [])].flatMap(({ source_refs }) => source_refs)),
    ])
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
      isComplete: unlisted === 0 && others.every(({ belief }) => belief) && sources.every(({ source }) => source),
      notShown: NOT_SHOWN,
    }
  }
}

import { type BeliefRef, ReadStatus, type SourceRef, type Ticket } from "@beliefloop/contracts"
import {
  ApiError,
  ApiErrorCode,
  type CitedBelief,
  type CitedSource,
  EntityKind,
  entityKey,
  type EntityRef,
  type EXPLORER_OPERATIONS,
  type FindingSummary,
  GraphEdgeType,
  type GraphLink,
  type GraphNode,
  type Handlers,
  linksOf,
  toGraph,
} from "@beliefloop/contracts/http"
import type { BeliefCatalog } from "../../modules/cognitive-core"
import type { Interaction } from "../../modules/interaction"
import { admittedBy } from "../../modules/trace"
import type { BeliefViews } from "./beliefs"
import type { JudgmentViews } from "./judgments"
import { type createTicketTrace, evidenceFrom } from "./trace"
import type { FindingViews } from "../findings"

export type TicketGraphPorts = {
  catalog: Pick<BeliefCatalog, "named">
  interaction: Pick<Interaction, "get">
  findings: Pick<FindingViews, "summaries">
  judgments: Pick<JudgmentViews, "named" | "summaries">
  views: BeliefViews
  traceOf: ReturnType<typeof createTicketTrace>
}

export const ticketOf = (ticketId: string): EntityRef => ({ kind: EntityKind.Ticket, ticketId })
export const beliefOf = (belief: BeliefRef): EntityRef => ({ kind: EntityKind.Belief, belief })
export const sourceOf = (source: SourceRef): EntityRef => ({ kind: EntityKind.Source, source })
const judgmentOf = (operationId: string): EntityRef => ({ kind: EntityKind.Judgment, operationId })

// What everybody may know of these records. One that cannot be found has no node.
export const findingNodes = (found: FindingSummary[]): GraphNode[] => found.map(finding => ({ id: entityKey(ticketOf(finding.id)), kind: EntityKind.Ticket, finding }))
export const beliefNodes = (cited: CitedBelief[]): GraphNode[] => cited.flatMap(({ ref, belief }) => (belief ? [{ id: entityKey(beliefOf(ref)), kind: EntityKind.Belief, ref, belief }] : []))
export const sourceNodes = (cited: CitedSource[]): GraphNode[] => cited.flatMap(({ ref, displayId, source }) => (source ? [{ id: entityKey(sourceOf(ref)), kind: EntityKind.Source, displayId, source }] : []))

// What a Ticket names itself: its subject and the evidence that it adopted when it was published.
export function adoptedBy({ id, target, basis: { premise_refs, source_refs, reason } }: Ticket): GraphLink[] {
  const from = ticketOf(id)
  return [
    { type: GraphEdgeType.AsksAbout, from, to: beliefOf(target), reason },
    ...premise_refs.map(ref => ({ type: GraphEdgeType.Adopts, from, to: beliefOf(ref), reason })),
    ...source_refs.map(ref => ({ type: GraphEdgeType.Cites, from, to: sourceOf(ref), reason })),
  ]
}

// The trace of a published finding as one graph. It knows no more than the trace, so nothing private can come in: a later
// judgment stands here only if the trace shows its use of the answer.
export function createTicketGraph({ catalog, interaction, findings, judgments, views, traceOf }: TicketGraphPorts): Handlers<typeof EXPLORER_OPERATIONS>["getTicketGraph"] {
  return async ({ params: { ticketId }, viewerId }) => {
    const [{ proposal, review, reuse }, read] = await Promise.all([traceOf(ticketId), interaction.get(ticketId)])
    if (read.status !== ReadStatus.Ok) throw new ApiError(ApiErrorCode.NotFound, "There is no such Ticket")
    const { target, basis } = read.value.ticket
    const answers = admittedBy(read.value)
    const { nodes: evidence } = await evidenceFrom(catalog, [target, ...basis.premise_refs, ...answers])
    const known = evidence.flatMap(({ belief }) => belief ?? [])
    const later = reuse.flatMap(use => (use.ticketId ? [{ ticketId: use.ticketId, operationId: use.operationId }] : []))
    const [beliefs, sources, found, judged] = await Promise.all([
      views.cited(evidence.map(({ ref }) => ref)),
      views.sources([...basis.source_refs, ...known.flatMap(belief => belief.basis.source_refs)]),
      findings.summaries([ticketId, ...later.map(({ ticketId: id }) => id)], viewerId),
      judgments.named([proposal.operationId, ...reuse.map(({ operationId }) => operationId)]).then(judgments.summaries),
    ])

    const root = ticketOf(ticketId)
    const nodes: GraphNode[] = [
      ...findingNodes(found),
      ...beliefNodes(beliefs),
      ...sourceNodes(sources),
      ...judged.map(judgment => ({ id: entityKey(judgmentOf(judgment.operationId)), kind: EntityKind.Judgment, judgment })),
    ]
    const links: GraphLink[] = [
      { type: GraphEdgeType.AskedBy, from: root, to: judgmentOf(proposal.operationId) },
      ...adoptedBy(read.value.ticket),
      ...known.flatMap(linksOf),
      ...answers.map(ref => ({ type: GraphEdgeType.AnsweredIn, from: beliefOf(ref), to: root })),
      ...reuse.map(({ operationId, belief }) => ({ type: GraphEdgeType.Adopts, from: judgmentOf(operationId), to: beliefOf(belief) })),
      ...later.map(use => ({ type: GraphEdgeType.AskedBy, from: ticketOf(use.ticketId), to: judgmentOf(use.operationId) })),
    ]
    return { root: entityKey(root), graph: toGraph(nodes, links), review }
  }
}

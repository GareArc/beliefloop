import { AdmissionStatus, type BeliefRef, type Id, type ResolutionIntake, type Text, type Ticket } from "../../contracts"
import { displayId, DisplayKind, FindingStatus, type FindingSummary, ProcessingState, type TopicRef } from "../../contracts/http"
import type { Finding, Interaction } from "../modules/interaction"

// What the other services need of Topics.
export type TopicNames = {
  // The active Topics among these Tags. A pending or unknown one is left out.
  activeOf(tagIds: Id[]): Promise<TopicRef[]>
  // Every active Tag, to find the Tickets that have none.
  activeIds(): Promise<Id[]>
}

// How every service shows published findings. A private candidate has no Ticket, so none can appear here.
export type FindingViews = {
  // In the order of `ticketIds`, each once. An unknown one is left out.
  summaries(ticketIds: Id[], viewerId: Id): Promise<FindingSummary[]>
  // The same with each Ticket itself, for a view that follows what it adopted.
  named(ticketIds: Id[], viewerId: Id): Promise<{ ticket: Ticket; finding: FindingSummary }[]>
  // Findings that are about one of these exact Beliefs, rest on one as a premise or cite one of these captures directly.
  // Newest first.
  citing(evidence: { beliefs?: BeliefRef[]; sourceIds?: Id[] }, viewerId: Id): Promise<FindingSummary[]>
  // Every word of `text` occurs in the question or in the reason. Newest first.
  search(text: Text, viewerId: Id, limit: number): Promise<{ items: FindingSummary[]; total: number }>
}

const PAGE = 200

const STATE_OF: Record<AdmissionStatus, ProcessingState> = {
  [AdmissionStatus.Admitted]: ProcessingState.Admitted,
  [AdmissionStatus.Empty]: ProcessingState.Empty,
  [AdmissionStatus.Rejected]: ProcessingState.Failed,
  [AdmissionStatus.Failed]: ProcessingState.Failed,
}
// Which admissions a state stands for, for a filter. Null is a conclusion that nobody read yet.
export const admissionsOf = (state: ProcessingState): (AdmissionStatus | null)[] =>
  state === ProcessingState.Pending ? [null] : Object.values(AdmissionStatus).filter(status => STATE_OF[status] === state)
export const processingStateOf = ({ admission }: ResolutionIntake): ProcessingState =>
  admission ? STATE_OF[admission.status] : ProcessingState.Pending

// The findings have to be read for the person who looks.
export async function summariesOf(findings: Finding[], topics: TopicNames): Promise<FindingSummary[]> {
  const tags = [...new Set(findings.flatMap(({ ticket }) => ticket.tags))]
  const active = tags.length === 0 ? [] : await topics.activeOf(tags)
  return findings.map(({ ticket, resolution, intake, isRead, comments }) => ({
    id: ticket.id,
    displayId: displayId(DisplayKind.Finding, ticket.id),
    question: ticket.question,
    classification: ticket.classification,
    delivery: ticket.delivery,
    proposer: ticket.proposer,
    publishedAt: ticket.publishedAt,
    topics: active.filter(({ id }) => ticket.tags.includes(id)),
    isRead: isRead === true,
    status: resolution ? FindingStatus.Resolved : FindingStatus.Open,
    resolvedAt: resolution?.resolvedAt ?? null,
    processing: intake && processingStateOf(intake),
    commentCount: comments,
  }))
}

export type FindingViewsPorts = { interaction: Pick<Interaction, "list" | "citing">; topics: TopicNames }

export function createFindingViews({ interaction, topics }: FindingViewsPorts): FindingViews {
  async function named(ticketIds: Id[], viewerId: Id) {
    const ids = [...new Set(ticketIds)]
    const found = new Map<Id, Finding>()
    for (let start = 0; start < ids.length; start += PAGE) {
      const { findings } = await interaction.list({ ids: ids.slice(start, start + PAGE), personId: viewerId, limit: PAGE })
      for (const finding of findings) found.set(finding.ticket.id, finding)
    }
    const present = ids.flatMap(id => found.get(id) ?? [])
    const shown = await summariesOf(present, topics)
    return present.map(({ ticket }, index) => ({ ticket, finding: shown[index]! }))
  }
  const summaries = async (ticketIds: Id[], viewerId: Id) => (await named(ticketIds, viewerId)).map(({ finding }) => finding)

  return {
    named,
    summaries,
    citing: async ({ beliefs = [], sourceIds = [] }, viewerId) =>
      summaries((await interaction.citing(beliefs, sourceIds)).reverse(), viewerId),
    async search(text, viewerId, limit) {
      const { findings, total } = await interaction.list({ text, personId: viewerId, limit })
      return { items: await summariesOf(findings, topics), total }
    },
  }
}

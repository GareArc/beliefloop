import type { Id } from "../../../contracts"
import { type EVIDENCE_OPERATIONS, type EXPLORER_OPERATIONS, type Handlers, type LiveHandlers, SearchKind, type TopicSummary } from "../../../contracts/http"
import type { Interaction } from "../../modules/interaction"
import type { TraceStore } from "../../modules/trace"
import {
  type ActivitySource,
  createActivityHandler,
  feedbackActivity,
  investigationActivity,
  maintenanceActivity,
  publicationActivity,
} from "./activity"
import { createBeliefGraph } from "./belief-graph"
import { createBeliefViews, createKnowledgeHandlers, type KnowledgePorts } from "./beliefs"
import { createJudgmentViews, type JudgmentPorts } from "./judgments"
import { createTicketGraph } from "./graph"
import { createBeliefImpact, createImpactReader } from "./impact"
import { createProvenance, type ProvenancePorts } from "./provenance"
import { createTicketTrace } from "./trace"
import type { FindingViews } from "../findings"

// What the other services take from here. Nobody imports the other files of this folder.
export { type BeliefViews, createBeliefViews, refOf } from "./beliefs"
export { createJudgmentViews, type JudgmentViews } from "./judgments"

type Found<T> = { items: T[]; total: number }
// Active Topics whose name or description holds every word.
export type TopicSearch = (text: string, viewerId: Id, limit: number) => Promise<Found<TopicSummary>>

export type EvidencePorts = Pick<KnowledgePorts, "canonical" | "log"> & {
  catalog: KnowledgePorts["catalog"]
  traces: JudgmentPorts["traces"] & Pick<TraceStore, "findJudgment" | "findJudgmentsNaming">
  interaction: Pick<Interaction, "findByOperations" | "get" | "list" | "count" | "citing" | "inspect">
  findings: Pick<FindingViews, "citing" | "search" | "summaries" | "named">
  captures: KnowledgePorts["captures"] & ProvenancePorts["captures"]
  topics: TopicSearch
  // What the data sources processed. Everything else that happened is read from the ports above.
  intake: ActivitySource
}

// Beliefs, captures, judgments, the trace of a Ticket, activity and search. It only reads, and it calls no model.
export function createEvidenceHandlers(ports: EvidencePorts): Handlers<typeof EVIDENCE_OPERATIONS> & LiveHandlers<typeof EXPLORER_OPERATIONS> {
  const { catalog, traces, interaction, findings, topics, intake, captures } = ports
  const views = createBeliefViews(catalog)
  const judgments = createJudgmentViews({ traces, catalog, interaction, views })
  const traceOf = createTicketTrace({ traces, catalog, interaction, views })
  const impactOf = createImpactReader({ catalog, interaction, findings })

  return {
    ...createKnowledgeHandlers({ ...ports, views }),
    ...judgments.handlers,
    getTicketTrace: ({ params: { ticketId } }) => traceOf(ticketId),
    getTicketGraph: createTicketGraph({ catalog, interaction, findings, judgments, views, traceOf }),
    getBeliefGraph: createBeliefGraph({ catalog, interaction, findings, views }),
    getBeliefImpact: createBeliefImpact({ catalog, views }, impactOf),
    getProvenance: createProvenance({ catalog, traces, interaction, captures, findings, views, impactOf }),
    listActivity: createActivityHandler([
      investigationActivity(judgments),
      publicationActivity(interaction),
      intake,
      feedbackActivity(interaction),
      maintenanceActivity({ traces, catalog }),
    ]),

    async search({ query: { q, kind, limit }, viewerId }) {
      const shown = <T>(of: SearchKind, { items, total }: Found<T>): Found<T> => ({ items: kind === undefined || kind === of ? items : [], total })
      const [found, { beliefs, total }, judged, tagged] = await Promise.all([
        findings.search(q, viewerId, limit),
        catalog.list({ text: q, limit, offset: 0 }),
        judgments.search(q, limit),
        topics(q, viewerId, limit),
      ])
      return {
        findings: shown(SearchKind.Finding, found),
        beliefs: shown(SearchKind.Belief, { items: await views.summaries(beliefs), total }),
        judgments: shown(SearchKind.Judgment, judged),
        topics: shown(SearchKind.Topic, tagged),
      }
    },
  }
}

import { z } from "zod"
import { type Belief, BeliefRef, refOf } from "../cognition/belief"
import { Source, SourceRef } from "../cognition/source"
import { hasDuplicates, Id, Text, Timestamp, type ValueOf } from "../primitives"
import { EntityKey, EntityKind, entityKey, EntityRef, NOT_SHOWN, NotShown } from "./entity"
import { BeliefSummary, CitedBelief, CitedSource, IntakeRecord, JudgmentSummary, ModelUsageView, Origin, RunView, TicketTrace } from "./evidence"
import { IntakeProcessing } from "./intake"
import { ApiErrorCode, BeliefKeyParam, HttpMethod, operation, queryNumber } from "./operation"
import { FindingSummary } from "./workspace"

// What a Belief rests on, what rests on it and what replaced it, and the evidence of a Ticket as one graph. See #100.
// Owner: M1 and M8 behind the evidence service. Everything here only reads: no operation changes a Belief, and a retired
// one stays readable with its evidence. The active and the retired Beliefs themselves are in `listBeliefs`. The texts of
// `describe` are part of the OpenAPI document.

const Count = z.int().nonnegative()

const nodeOf = <K extends EntityKind, S extends z.ZodRawShape>(kind: K, fields: S) => z.strictObject({ id: EntityKey, kind: z.literal(kind), ...fields })
export const GraphNode = z
  .discriminatedUnion("kind", [
    nodeOf(EntityKind.Belief, {
      ref: BeliefRef,
      belief: BeliefSummary.describe("As it is now. A Belief that was retired since is still here, and `state` marks it"),
    }),
    nodeOf(EntityKind.Source, { displayId: Text, source: Source.describe("The capture. The exact lines that were cited stand at the edges") }),
    nodeOf(EntityKind.Ticket, { finding: FindingSummary }),
    nodeOf(EntityKind.Judgment, { judgment: JudgmentSummary }),
  ])
  .describe("One record. It stands here once, however many edges lead to it")
export type GraphNode = z.infer<typeof GraphNode>

export const GraphEdgeType = {
  RestsOn: "rests_on",
  Cites: "cites",
  AsksAbout: "asks_about",
  Adopts: "adopts",
  AskedBy: "asked_by",
  AnsweredIn: "answered_in",
} as const
export type GraphEdgeType = ValueOf<typeof GraphEdgeType>

export const GraphEdge = z
  .strictObject({
    id: Text.describe("Stable. It follows from the type and both ends, so there is one edge of each type between two records"),
    type: z.enum(GraphEdgeType).describe(
      [
        "`rests_on`: a Belief has the other one as a premise.",
        "`cites`: a Belief or a Ticket cites the capture directly, see `citations`.",
        "`asks_about`: the Belief is the subject of the Ticket.",
        "`adopts`: a Ticket, or a later judgment, has the Belief in its evidence.",
        "`asked_by`: the judgment asked the question of the Ticket.",
        "`answered_in`: the Belief comes from the resolution of the Ticket.",
      ].join(" "),
    ),
    from: EntityKey.describe("What rests on the other end. Every edge leads from a record to what it needs, so following `from` to `to` ends at the original captures"),
    to: EntityKey,
    reason: Text.nullable().describe("The recorded reason of `from` for the evidence that it names. Null if none is known here"),
    citations: z.array(SourceRef).describe("Each citation of the capture by `from`, with its exact lines. One without a locator cites the whole capture. Empty for every type but `cites`"),
  })
  .describe("One link of the evidence. Each end is a node of the answer, or stands in `gaps`")
export type GraphEdge = z.infer<typeof GraphEdge>
export const edgeId = ({ type, from, to }: { type: GraphEdgeType; from: EntityKey; to: EntityKey }) => `${type} ${from} > ${to}`

export const GapReason = { Missing: "missing", DepthLimit: "depth_limit", NodeLimit: "node_limit" } as const
export type GapReason = ValueOf<typeof GapReason>

const GraphParts = z.strictObject({
  nodes: z.array(GraphNode),
  edges: z.array(GraphEdge),
  gaps: z
    .array(
      z.strictObject({
        id: EntityKey.describe("The ID that the node would have"),
        ref: EntityRef,
        reason: z.enum(GapReason).describe("`missing`: a record names it, and it cannot be found. `depth_limit` or `node_limit`: it is there, and the limit of the request left it out. Ask for the graph around it to go on"),
      }),
    )
    .describe("Every end of an edge that is no node"),
  unlisted: Count.describe("How many more records stand just behind the limit and are not even named in `gaps`, because there are too many. Their edges are left out too"),
  isComplete: z.boolean().describe("Whether nothing is missing and no limit left anything out. False exactly if there is a gap or something unlisted"),
  notShown: NotShown,
})

// Says what is wrong with a graph. The server sends none that has a problem.
export function findGraphProblem({ nodes, edges, gaps, unlisted, isComplete }: z.infer<typeof GraphParts>): string | null {
  const ends = [...nodes, ...gaps].map(({ id }) => id)
  if (hasDuplicates(ends, id => id)) return "a record stands twice"
  if (gaps.some(({ id, ref }) => id !== entityKey(ref))) return "a gap has the ID of another record"
  if (hasDuplicates(edges, ({ id }) => id) || edges.some(edge => edge.id !== edgeId(edge))) return "an edge stands twice or has another ID"
  const known = new Set(ends)
  if (edges.some(({ from, to }) => !known.has(from) || !known.has(to))) return "an edge ends at nothing"
  if (edges.some(({ type, citations }) => (type === GraphEdgeType.Cites) !== citations.length > 0)) return "only a citation has citations, and each has one"
  if (isComplete !== (gaps.length === 0 && unlisted === 0)) return "`isComplete` contradicts the gaps"
  return null
}
export const EvidenceGraph = GraphParts.refine(graph => findGraphProblem(graph) === null, { error: "is no closed graph" })
export type EvidenceGraph = z.infer<typeof EvidenceGraph>

export type GraphLink = { type: GraphEdgeType; from: EntityRef; to: EntityRef; reason?: string | null }

// The evidence that a Belief names itself.
export const linksOf = ({ id, basis: { premise_refs, source_refs, reason } }: Pick<Belief, "id" | "basis">): GraphLink[] => {
  const from = { kind: EntityKind.Belief, belief: refOf({ id }) }
  return [
    ...premise_refs.map(belief => ({ type: GraphEdgeType.RestsOn, from, to: { kind: EntityKind.Belief, belief }, reason })),
    ...source_refs.map(source => ({ type: GraphEdgeType.Cites, from, to: { kind: EntityKind.Source, source }, reason })),
  ]
}

// Closes a graph: a record that comes twice stands once, links between the same records become one edge that keeps every
// citation, and each end without a node becomes a gap. It is `missing` unless `cut` says that a limit left it out.
export function toGraph(nodes: GraphNode[], links: GraphLink[], { cut = {}, unlisted = 0 }: { cut?: Record<EntityKey, GapReason>; unlisted?: number } = {}): EvidenceGraph {
  const known = new Map(nodes.map(node => [node.id, node]))
  const edges = new Map<string, GraphEdge>()
  const gaps = new Map<EntityKey, EvidenceGraph["gaps"][number]>()
  for (const { type, from, to, reason = null } of links) {
    const ends = { type, from: entityKey(from), to: entityKey(to) }
    const edge = edges.get(edgeId(ends)) ?? { id: edgeId(ends), ...ends, reason, citations: [] }
    const citation = to.kind === EntityKind.Source ? to.source : null
    if (citation && !edge.citations.some(({ locator }) => locator === citation.locator)) edge.citations.push(citation)
    edges.set(edge.id, edge)
    for (const end of [from, to]) {
      const id = entityKey(end)
      // The lines that were cited stand at the edge.
      const ref = end.kind === EntityKind.Source ? { ...end, source: { source_id: end.source.source_id } } : end
      if (!known.has(id)) gaps.set(id, { id, ref, reason: cut[id] ?? GapReason.Missing })
    }
  }
  return { nodes: [...known.values()], edges: [...edges.values()], gaps: [...gaps.values()], unlisted, isComplete: gaps.size === 0 && unlisted === 0, notShown: NOT_SHOWN }
}

export const GraphDirection = { Upstream: "upstream", Downstream: "downstream", Both: "both" } as const
export type GraphDirection = ValueOf<typeof GraphDirection>

export const BeliefGraph = z.strictObject({
  root: EntityKey.describe("The node of the Belief that was asked for"),
  direction: z.enum(GraphDirection).describe(
    [
      "`upstream`: what it rests on, with the captures of these Beliefs and the Tickets whose answers they are.",
      "`downstream`: what rests on it, with the published Tickets that name these Beliefs.",
      "`both`: the Beliefs of both, with the captures and the Tickets of all of them.",
      "Of a record that was reached, only the links to other records of the answer are shown. So a dependent can have further premises, and a Ticket further evidence: ask for its own graph.",
    ].join(" "),
  ),
  depth: z.int().positive(),
  nodeLimit: z.int().positive(),
  graph: EvidenceGraph,
})
export type BeliefGraph = z.infer<typeof BeliefGraph>

export const Replacement = z.strictObject({
  retired: BeliefSummary.describe("The Belief that was retired"),
  replacedBy: CitedBelief.nullable().describe("What its retirement names as the replacement, as it is now. Null if it was retired without one"),
  reason: Text.describe("The recorded reason of the retirement"),
  retiredAt: Timestamp,
  origin: Origin.nullable().describe("The operation that retired it. Null if it cannot be found"),
})
export type Replacement = z.infer<typeof Replacement>

export const BeliefReplacements = z.strictObject({
  ref: BeliefRef.describe("What was asked for"),
  current: BeliefSummary.nullable().describe("The Belief at the end of the chain that starts here, if it is Active. It is this one while nobody retired it. Null if the chain ends with a retirement without a replacement, or with a missing record"),
  steps: z.array(Replacement).describe("Every retirement on the way to it and from it on, the earliest first. Two Beliefs can have the same replacement. Empty if nothing was ever retired here"),
  missing: z.array(BeliefRef).describe("Replacements that a retirement names and that cannot be found"),
})
export type BeliefReplacements = z.infer<typeof BeliefReplacements>

export const ShortenedList = { Beliefs: "beliefs", Tickets: "tickets", Sources: "sources" } as const
export type ShortenedList = ValueOf<typeof ShortenedList>
const omitted = z
  .array(z.enum(ShortenedList))
  .describe("Which lists a limit shortened. Ask about one of the last records of the answer to see further, or with more `nodes` if that was the limit. With `beliefs` here, the Tickets about a Belief that was left out are not shown either. What cannot be found is no matter of a limit and stands in `missing`")
const via = z.array(BeliefRef).min(1)
export const BeliefImpact = z.strictObject({
  ref: BeliefRef,
  counts: z
    .strictObject({
      beliefs: z.strictObject({ active: Count, retired: Count }),
      tickets: z.strictObject({ open: Count, resolved: Count }),
      sources: Count.describe("Each capture once, however many of its lines are cited"),
    })
    .describe("Over what the lists hold. If `isComplete` is false, there are at least that many"),
  beliefs: z.array(z.strictObject({ belief: BeliefSummary, distance: z.int().positive().describe("1 if it has this Belief as a premise. The shortest way counts"), via: via.describe("Its premises that are exactly one step nearer. Several if equally short ways meet there. A premise that is not nearer is left out, and the graph shows it") })).describe("What rests on it, directly or through other Beliefs. The nearest first"),
  tickets: z.array(z.strictObject({ finding: FindingSummary, via: via.describe("Which of them the Ticket names, as its subject or in its evidence, at any distance") })).describe("Published Tickets that are about it or about one of `beliefs`, or that have one of them in their evidence. The oldest first"),
  sources: z.array(CitedSource).describe("The other captures that `beliefs` and `tickets` cite, directly or through their other premises. They are what would still support them without this Belief"),
  unlisted: Count.describe("How many more Beliefs stand just behind the limit. They can have dependents of their own"),
  omitted,
  missing: TicketTrace.shape.missing.describe("Every `belief` and `source` that a record of the answer names and that cannot be found"),
  isComplete: z.boolean().describe("Whether no limit left anything out and nothing is missing"),
  notShown: NotShown,
})
export type BeliefImpact = z.infer<typeof BeliefImpact>

export const TicketGraph = z.strictObject({
  root: EntityKey.describe("The node of the Ticket"),
  graph: EvidenceGraph,
  review: TicketTrace.shape.review.describe("The final review that let the question out. `at` and `reason` are null if its record cannot be found"),
})
export type TicketGraph = z.infer<typeof TicketGraph>

export const AttemptView = RunView.pick({ runId: true, actor: true, startedAt: true, endedAt: true, status: true, failure: true, usage: true })
export type AttemptView = z.infer<typeof AttemptView>

export const ProvenanceRecord = z.union([...IntakeRecord.options, z.strictObject({ ticketId: Id })])
export type ProvenanceRecord = z.infer<typeof ProvenanceRecord>

export const Provenance = z.strictObject({
  record: ProvenanceRecord.nullable().describe("What was read: a pull request, a document version, or the conclusion of a Ticket. Null for a capture that came in another way"),
  processing: IntakeProcessing.pick({ state: true, attempts: true, failure: true, settledAt: true })
    .nullable()
    .describe("How far the reading got. `settledAt` is null for a conclusion that is not read yet. Null without a `record`, and for a Ticket that nobody resolved"),
  operationId: Id.nullable().describe("The operation that read it. A retry of the same content keeps it. Null if no attempt got as far as the content"),
  attempts: z
    .array(AttemptView)
    .describe("Every recorded run of this operation, the first one first. `processing.attempts` can differ: a retry by a person starts it anew, and an attempt that could not fetch the content has no run"),
  capture: CitedSource.nullable().describe("The immutable capture that the evidence cites. Null while nothing was admitted, because only an admission stores one"),
  direct: z
    .strictObject({
      beliefs: z.array(
        z.strictObject({
          ref: BeliefRef.describe("The Belief that cites the capture"),
          belief: BeliefSummary,
          citations: z.array(SourceRef).min(1).describe("Exactly what it cites. `getSourceFragment` shows the lines"),
          isAdmitted: z.boolean().describe("Whether this reading created it. False for a Belief of another operation that cites the capture too"),
        }),
      ),
      tickets: z.array(z.strictObject({ finding: FindingSummary, via: z.array(BeliefRef).describe("Which of `beliefs` it names. Empty if it cites only the capture") })),
      omitted,
    })
    .describe("What cites the capture itself, and the published Tickets that name one of these Beliefs or the capture"),
  downstream: BeliefImpact.pick({ beliefs: true, tickets: true, unlisted: true, omitted: true })
    .extend({ isComplete: z.boolean().describe("Whether no limit left anything out here or in `direct.beliefs`") })
    .describe("What rests on `direct.beliefs`, and the published Tickets that name only those. Nothing of `direct` stands here again"),
  usage: z.array(ModelUsageView).describe("Of all `attempts` together, each call once. Work that started because of what was read is not in it: one analysis can look at several records, so its usage stands with the judgment"),
  missing: TicketTrace.shape.missing.describe("What is recorded only in part or was not found: a `run`, of which nothing or not everything is left, or the `trace` of an operation that has no run. The usage is then a lower bound"),
  notShown: NotShown,
})
export type Provenance = z.infer<typeof Provenance>

export const GRAPH_LIMIT = { depth: { default: 3, max: 10 }, nodes: { default: 100, max: 200 } } as const
// Of a pull request or a version, as it is stored.
const LARGEST_NUMBER = 2 ** 31 - 1
const beliefPath = { beliefId: BeliefKeyParam }
const nodes = queryNumber(z.int().min(1).max(GRAPH_LIMIT.nodes.max)).default(GRAPH_LIMIT.nodes.default)

export const EXPLORER_OPERATIONS = {
  getBeliefGraph: operation({
    method: HttpMethod.Get,
    path: "/api/beliefs/:beliefId/graph",
    summary:
      "The evidence around one Belief: what it rests on, what rests on it, and the captures and published Tickets of both. `depth` counts the steps from Belief to Belief, and `nodes` limits all records. The nearest ones come first, so a limit cuts off the farthest. A Belief that several branches share stands there once with all its edges",
    params: beliefPath,
    query: { direction: z.enum(GraphDirection).default(GraphDirection.Both), depth: queryNumber(z.int().min(1).max(GRAPH_LIMIT.depth.max)).default(GRAPH_LIMIT.depth.default), nodes },
    response: BeliefGraph,
  }),
  getBeliefReplacements: operation({
    method: HttpMethod.Get,
    path: "/api/beliefs/:beliefId/replacements",
    summary: "Which Belief replaced which and why, before this one and after it",
    params: beliefPath,
    response: BeliefReplacements,
  }),
  getBeliefImpact: operation({
    method: HttpMethod.Get,
    path: "/api/beliefs/:beliefId/impact",
    summary: "What would lose support without this Belief: the Beliefs that rest on it at any distance, the published Tickets about them, and the other captures behind those. It is no forecast, and nothing is changed by asking. `nodes` limits the Beliefs, the Tickets and the citations in `sources`, each on its own, and it follows at most 20 steps in either direction",
    params: beliefPath,
    query: { nodes },
    response: BeliefImpact,
  }),
  getTicketGraph: operation({
    method: HttpMethod.Get,
    path: "/api/tickets/:ticketId/graph",
    summary:
      "The whole trace of a published finding as one graph: the judgment that asked, every adopted Belief down to the exact lines of the captures, what its answer became and which later judgments adopted that. It has no limit, so only a missing record is a gap. The same records as `GET /api/tickets/:ticketId/trace`, which also has the usage",
    params: { ticketId: Id },
    response: TicketGraph,
  }),
  getProvenance: operation({
    method: HttpMethod.Get,
    path: "/api/provenance",
    summary:
      "What became of one thing that was read: its attempts, its capture, what cites it, what rests on that, and what the reading used. Name exactly one: `sourceId`, `repository` with `number`, `document` with `version`, or `ticketId` for the conclusion of a Ticket. It also answers while nothing was admitted. `nodes` limits every list of Beliefs and Tickets, each on its own, and `downstream` goes at most 20 steps far",
    errors: [ApiErrorCode.NotFound],
    query: {
      sourceId: Id.optional(),
      repository: Text.optional(),
      number: queryNumber(z.int().positive().max(LARGEST_NUMBER)).optional(),
      document: Text.optional(),
      version: queryNumber(z.int().positive()).optional(),
      ticketId: Id.optional(),
      nodes,
    },
    response: Provenance,
  }),
}

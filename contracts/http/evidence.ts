import { z } from "zod"
import { ActorRef } from "../actor"
import { Belief, BeliefKind, BeliefRef, BeliefState, Confidence } from "../cognition/belief"
import { Source, SourceLocator, SourceRef } from "../cognition/source"
import { OperationFailure } from "../failure"
import { Assessment, Classification, OutputType, ReviewDelivery, SeedStatus } from "../judgment"
import { ModelPurpose } from "../model"
import { Id, Text, Timestamp, type ValueOf } from "../primitives"
import { ProjectionProgress, ProjectionReadResult } from "../read"
import { TraceReuse } from "../trace"
import { ApiErrorCode, BeliefKeyParam, HttpMethod, operation, pageOf, pageQuery, queryNumber } from "./operation"
import { TopicSummary } from "./topics"
import { FindingSummary } from "./workspace"

// Knowledge, sources, analysis, activity and search. Owner: M1 and M8 behind the evidence service.

const Count = z.int().nonnegative()

// A Belief as it is now. Its words and `createdAt` never change. `state` and `retiredAt` can: what a run saw when it read
// the Belief is an `Observation`.
export const BeliefSummary = z.strictObject({
  ref: BeliefRef,
  displayId: Text,
  kind: z.enum(BeliefKind),
  state: z.enum(BeliefState),
  subject: Text,
  aspect: Text,
  claim: Text,
  scope: Text,
  confidence: z.enum(Confidence),
  createdAt: Timestamp,
  // Null while it is Active.
  retiredAt: Timestamp.nullable(),
  // Where its direct sources come from, each once.
  origins: z.array(Text),
})
export type BeliefSummary = z.infer<typeof BeliefSummary>

const byKind = z.strictObject({ observed: Count, asserted: Count, inferred: Count })
// Over all Beliefs that match the filters, whatever `state` and `kind` the list asks for.
export const BeliefCounts = z.strictObject({ active: byKind, retired: byKind })
export type BeliefCounts = z.infer<typeof BeliefCounts>

// A Belief that a view names by its reference. Null if it cannot be found.
export const CitedBelief = z.strictObject({ ref: BeliefRef, belief: BeliefSummary.nullable() })
export type CitedBelief = z.infer<typeof CitedBelief>

// The state of a Belief as a run read it, and when. It comes from the recorded read and never changes, so it can differ
// from the present `state`.
export const Observation = z.strictObject({ state: z.enum(BeliefState), at: Timestamp })
export type Observation = z.infer<typeof Observation>
// `observed` is null if no recorded read opened the Belief there. Then nothing says which state was seen.
export const ObservedBelief = z.strictObject({ ...CitedBelief.shape, observed: Observation.nullable() })
export type ObservedBelief = z.infer<typeof ObservedBelief>

export const CitedSource = z.strictObject({
  ref: SourceRef,
  displayId: Text,
  // Null if the capture cannot be found. Its bytes come from the fragment operation.
  source: Source.nullable(),
})
export type CitedSource = z.infer<typeof CitedSource>

// Which operation wrote a record. A Ticket stands here if a resolution did.
export const Origin = z.strictObject({ operationId: Id, actor: ActorRef, at: Timestamp, ticketId: Id.nullable() })
export type Origin = z.infer<typeof Origin>

export const BeliefDetail = z.strictObject({
  belief: Belief,
  displayId: Text,
  // The operation that created it. Null if it cannot be found.
  created: Origin.nullable(),
  // The operation that retired it. Null while it is Active, or if that cannot be found: `belief.retirement` says which.
  retired: Origin.nullable(),
  // The Belief that the retirement of this one names as its replacement. Null if there is none.
  replacedBy: BeliefSummary.nullable(),
  // The Beliefs whose retirement names this one as their replacement.
  replaces: z.array(BeliefSummary),
  // What it cites directly.
  premises: z.array(CitedBelief),
  sources: z.array(CitedSource),
  // Beliefs that cite this one directly.
  citedBy: z.array(BeliefSummary),
  // Published findings that rest on it or are about it.
  findings: z.array(FindingSummary),
})
export type BeliefDetail = z.infer<typeof BeliefDetail>

// What the data sources collected: a merged pull request, or one version of a document. Each has an operation of its own.
export const IntakeRecord = z.union([
  z.strictObject({ repository: Text, number: z.int().positive() }),
  z.strictObject({ document: Text, version: z.int().positive() }),
])
export type IntakeRecord = z.infer<typeof IntakeRecord>

export const SourceDetail = z.strictObject({
  source: Source,
  displayId: Text,
  // Null for a capture that is no text.
  lineCount: Count.nullable(),
  // The pull request or the document version that this is the capture of. Null for any other, such as the transcript of a
  // resolution.
  intake: IntakeRecord.nullable(),
  // Direct citations only. Evidence behind an inference stands with that inference.
  citedBy: z.array(z.strictObject({ ref: SourceRef, belief: BeliefSummary })),
  findings: z.array(FindingSummary),
})
export type SourceDetail = z.infer<typeof SourceDetail>

export const SourceFragment = z.strictObject({
  ref: SourceRef,
  source: Source,
  lineCount: Count,
  // The exact captured lines, with `context` lines around those that `locator` names.
  lines: z.array(z.strictObject({ number: z.int().positive(), text: z.string(), isCited: z.boolean() })),
  // False if the limit cut anything off.
  isComplete: z.boolean(),
})
export type SourceFragment = z.infer<typeof SourceFragment>

// How far one record came in a run. A hit was only listed by a search, an opened record was read, and an adopted one is
// cited by a result that this API shows.
export const EvidenceStageView = { Hit: "hit", Opened: "opened", Adopted: "adopted" } as const
export type EvidenceStageView = ValueOf<typeof EvidenceStageView>

export const EvidenceUseView = z.strictObject({
  record: z.union([z.strictObject({ belief: BeliefRef }), z.strictObject({ source: SourceRef })]),
  stage: z.enum(EvidenceStageView),
  // Of a Belief that this run opened, the last time it did. Null for a hit that nobody opened and for a capture.
  observed: Observation.nullable(),
  // The Seeds that it was used for, or `unknown` if one read served several and nothing recorded says more.
  seeds: z.union([z.array(BeliefRef), z.literal("unknown")]),
})
export type EvidenceUseView = z.infer<typeof EvidenceUseView>

// Outputs have no position here: a gap between two of them would tell that a question was withheld.
export const JudgmentOutputView = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal(OutputType.Inferred),
    // The Belief that it became. Null if the commit cannot be found.
    belief: BeliefSummary.nullable(),
    claim: Text,
    premises: z.array(BeliefRef),
    sources: z.array(SourceRef),
    reason: Text,
  }),
  z.strictObject({
    type: z.literal(OutputType.Review),
    // Only a published question is ever shown.
    ticketId: Id,
    question: Text,
    classification: z.enum(Classification),
    delivery: z.enum(ReviewDelivery),
    premises: z.array(BeliefRef),
    sources: z.array(SourceRef),
    reason: Text,
  }),
])
export type JudgmentOutputView = z.infer<typeof JudgmentOutputView>

export const SeedResultView = z.strictObject({
  seed: BeliefRef,
  belief: BeliefSummary.nullable(),
  status: z.enum(SeedStatus),
  // Set only if the run recorded with evidence that the Seed complies with a known rule. A result without outputs and
  // without this is no statement of compliance.
  assessment: z.enum(Assessment).nullable(),
  // Why it is unresolved, or the recorded reason of a decision without outputs. Null if there is none to show.
  reason: Text.nullable(),
  premises: z.array(BeliefRef),
  sources: z.array(SourceRef),
  outputs: z.array(JudgmentOutputView),
})
export type SeedResultView = z.infer<typeof SeedResultView>

export const JudgmentSummary = z.strictObject({
  operationId: Id,
  displayId: Text,
  actor: ActorRef,
  recordedAt: Timestamp,
  seeds: Count,
  aligned: Count,
  unresolved: Count,
  inferences: Count,
  // Published ones only.
  ticketIds: z.array(Id),
  // The claim of the first Seed, as a heading. Null if it cannot be found.
  headline: Text.nullable(),
})
export type JudgmentSummary = z.infer<typeof JudgmentSummary>

// `known` adds up what the vendor reported. `unknownCalls` counts the calls that reported nothing.
const Tokens = z.strictObject({ known: Count, unknownCalls: Count })
export const ModelUsageView = z.strictObject({
  model: Text,
  purpose: z.enum(ModelPurpose).nullable(),
  calls: Count,
  failed: Count,
  inputTokens: Tokens,
  cachedInputTokens: Tokens,
  outputTokens: Tokens,
  totalTokens: Tokens,
})
export type ModelUsageView = z.infer<typeof ModelUsageView>

export const RunView = z.strictObject({
  runId: Id,
  actor: ActorRef,
  startedAt: Timestamp,
  // Null for a run whose end was not recorded.
  endedAt: Timestamp.nullable(),
  status: z.enum(["completed", "failed", "cancelled"]).nullable(),
  failure: OperationFailure.nullable(),
  // What the run waited for and how far each index was.
  projections: z.array(ProjectionProgress),
  // Each recorded search as it was asked and answered. One that failed has no contributions.
  searches: z.array(
    z.strictObject({
      operation: Text,
      query: Text.nullable(),
      hits: z.array(BeliefRef),
      contributions: z.array(ProjectionReadResult.pick({ projection: true, status: true, checkpoint: true, limitations: true })),
    }),
  ),
  evidence: z.array(EvidenceUseView),
  usage: z.array(ModelUsageView),
})
export type RunView = z.infer<typeof RunView>

export const JudgmentDetail = z.strictObject({
  summary: JudgmentSummary,
  // The operations that led to it, such as the admission of a pull request.
  causes: z.array(Id),
  results: z.array(SeedResultView),
  // Every attempt, the first one first. Only one of them recorded the decision.
  runs: z.array(RunView),
  recordedBy: Id,
  // Every Belief and capture that the results and the runs name, each reference once. `observed` is the last read of the
  // run that recorded the decision.
  beliefs: z.array(ObservedBelief),
  sources: z.array(CitedSource),
})
export type JudgmentDetail = z.infer<typeof JudgmentDetail>

// One record of an evidence graph. Records that several branches share stand here once, and `premises` leads on.
// `observed` is the last read that the finding or its final review names. It is null for a premise further down that none
// of them opened.
export const EvidenceNode = z.strictObject({
  ...ObservedBelief.shape,
  premises: z.array(BeliefRef),
  sources: z.array(SourceRef),
})
export type EvidenceNode = z.infer<typeof EvidenceNode>

export const ReuseView = z.strictObject({
  ...TraceReuse.omit({ outputIndex: true }).shape,
  // The claim of the Seed that this judgment answered with it. Null if it cannot be found.
  headline: Text.nullable(),
  judgmentDisplayId: Text,
  recordedAt: Timestamp,
  assessment: z.enum(Assessment).nullable(),
})
export type ReuseView = z.infer<typeof ReuseView>

export const TicketTrace = z.strictObject({
  ticketId: Id,
  // The records that the finding adopted, from which `nodes` leads to the original sources.
  roots: z.array(BeliefRef),
  nodes: z.array(EvidenceNode),
  // What the finding and the nodes cite, each reference once.
  sources: z.array(CitedSource),
  proposal: z.strictObject({ operationId: Id, runId: Id.nullable(), actor: ActorRef }),
  // The final review that approved it, with the reason that it recorded.
  review: z.strictObject({ runId: Id, actor: ActorRef.nullable(), at: Timestamp.nullable(), reason: Text.nullable() }),
  // Later judgments whose recorded Basis cites an asserted Belief of this resolution. A search hit is none.
  reuse: z.array(ReuseView),
  // Of every attempt at the judgment that asked, and of the final review.
  usage: z.array(ModelUsageView),
  // Everything that is named by a record and was not found.
  missing: z.array(z.strictObject({ what: Text, id: Text })),
})
export type TicketTrace = z.infer<typeof TicketTrace>

// - investigation: a recorded judgment, also one without any output.
// - publication: a finding became public.
// - intake: a pull request or a document version was processed.
// - feedback: a person resolved a finding, and what became of the conclusion.
// - maintenance: a Dream run that changed something, or that checked guidance.
export const ActivityType = {
  Investigation: "investigation",
  Publication: "publication",
  Intake: "intake",
  Feedback: "feedback",
  Maintenance: "maintenance",
} as const
export type ActivityType = ValueOf<typeof ActivityType>

export const ActivityEvent = z.strictObject({
  // Stable, so that a client can remove duplicates while it polls.
  id: Id,
  type: z.enum(ActivityType),
  at: Timestamp,
  actor: ActorRef,
  // The recorded words that name it: a claim, a question, a title or a conclusion.
  headline: Text,
  // One word on what became of it.
  // - investigation: `finding`, `aligned`, `inferred`, `unresolved` or `none`.
  // - publication: `published`.
  // - intake and feedback: `admitted`, `empty` or `failed`, and `pending` for a conclusion that is not read yet.
  // - maintenance: `retired`, `consolidated`, `inferred` or `checked`.
  outcome: Text,
  judgmentId: Id.nullable(),
  ticketIds: z.array(Id),
  // What it created, retired or checked.
  beliefs: z.array(BeliefRef),
  // How to open the source: a pull request or a document version.
  intake: IntakeRecord.nullable(),
})
export type ActivityEvent = z.infer<typeof ActivityEvent>

export const SearchKind = { Finding: "finding", Belief: "belief", Judgment: "judgment", Topic: "topic" } as const
export type SearchKind = ValueOf<typeof SearchKind>
const found = <T extends z.ZodType>(item: T) => z.strictObject({ items: z.array(item), total: Count })

const SEARCH_ITEMS = { default: 5, max: 20 } as const
const stateFilter = z.enum(BeliefState).optional()

export const EVIDENCE_OPERATIONS = {
  listBeliefs: operation({
    method: HttpMethod.Get,
    path: "/api/beliefs",
    summary:
      "Beliefs, the last created or retired first. `state=retired` is the archive. With `sourceId`, with `repository` and perhaps `number`, or with `document` and perhaps `version` only those that cite such a capture directly",
    query: {
      state: stateFilter,
      kind: z.enum(BeliefKind).optional(),
      text: Text.optional(),
      sourceId: Id.optional(),
      repository: Text.optional(),
      number: queryNumber(z.int().positive()).optional(),
      document: Text.optional(),
      version: queryNumber(z.int().positive()).optional(),
      ...pageQuery,
    },
    response: z.strictObject({ ...pageOf(BeliefSummary).shape, counts: BeliefCounts }),
  }),
  getBelief: operation({ method: HttpMethod.Get, path: "/api/beliefs/:beliefId", summary: "One Belief with its evidence, its origin and its retirement", params: { beliefId: BeliefKeyParam }, response: BeliefDetail }),
  getSource: operation({ method: HttpMethod.Get, path: "/api/sources/:sourceId", summary: "One capture and what cites it", params: { sourceId: Id }, response: SourceDetail }),
  getSourceFragment: operation({
    method: HttpMethod.Get,
    path: "/api/sources/:sourceId/fragment",
    summary: "The exact lines of a capture. Without a locator it starts at the first line. `unsupported` for a capture without lines, such as an image",
    errors: [ApiErrorCode.Unsupported],
    params: { sourceId: Id },
    query: { locator: SourceLocator.optional(), context: queryNumber(z.int().min(0).max(50)).default(3) },
    response: SourceFragment,
  }),
  listJudgments: operation({
    method: HttpMethod.Get,
    path: "/api/judgments",
    summary: "Recorded judgments, the last first. `none` has neither a finding nor an `aligned` Seed",
    query: { outcome: z.enum(["finding", "aligned", "none"]).optional(), ...pageQuery },
    response: pageOf(JudgmentSummary),
  }),
  getJudgment: operation({ method: HttpMethod.Get, path: "/api/judgments/:operationId", summary: "One analysis: Seeds, evidence, searches and usage", params: { operationId: Id }, response: JudgmentDetail }),
  getTicketTrace: operation({ method: HttpMethod.Get, path: "/api/tickets/:ticketId/trace", summary: "A finding down to its sources, and what its answer led to", params: { ticketId: Id }, response: TicketTrace }),
  listActivity: operation({
    method: HttpMethod.Get,
    path: "/api/activity",
    summary: "Recorded public events, the last first. The counts ignore `type`",
    query: { type: z.enum(ActivityType).optional(), ...pageQuery },
    response: z.strictObject({ ...pageOf(ActivityEvent).shape, counts: z.record(z.enum(ActivityType), Count) }),
  }),
  search: operation({
    method: HttpMethod.Get,
    path: "/api/search",
    summary: "Keywords in findings, Beliefs, judgments and Topics. All words have to occur. `kind` empties the other lists and keeps their totals",
    query: { q: Text, kind: z.enum(SearchKind).optional(), limit: queryNumber(z.int().min(1).max(SEARCH_ITEMS.max)).default(SEARCH_ITEMS.default) },
    response: z.strictObject({ findings: found(FindingSummary), beliefs: found(BeliefSummary), judgments: found(JudgmentSummary), topics: found(TopicSummary) }),
  }),
}

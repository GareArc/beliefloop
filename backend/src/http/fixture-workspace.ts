import { type Belief, beliefKey as keyOf, type BeliefRef, refOf, type Retirement, type Source, type SourceRef } from "@beliefloop/contracts"
import {
  ActivityType,
  ApiError,
  ApiErrorCode,
  type ApiOperations,
  capabilitiesOf,
  displayId,
  EntityKind,
  entityKey,
  type EntityRef,
  type FindingSummary,
  GraphEdgeType,
  type GraphLink,
  type GraphNode,
  type Handlers,
  linksOf as evidenceLinksOf,
  MemberRole,
  type NextStep,
  type OperationResult,
  type Origin,
  PERMISSIONS,
  type Principal,
  type ReadinessAction,
  type SettingsArea,
  type SettingsSummary,
  ProcessingState,
  toGraph,
} from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"
import { fixtureAudit } from "./fixture-audit"
import { createFixtureAssistant } from "./fixture-assistant"
import { createFixtureIntake } from "./fixture-intake"
import { createFixtureModels } from "./fixture-models"
import { createFixtureNotifications } from "./fixture-notifications"
import { createFixtureSessions } from "./fixture-sessions"
import { createFixtureOrganization } from "./fixture-organization"
import { createFixtureRuntime } from "./fixture-runtime"
import { fixtureHandlers } from "./fixtures"

// The examples of the contract as a small workspace in memory, for work on screens. It adds what one frozen answer per
// operation cannot show: who has read what, a comment, a resolution with its conflict, a conclusion that is processed
// and can fail, pins, and the setup and the welcome before and after. Every link in an answer leads to a record. Everything
// is invented and gone when it stops. Filters are as simple as they can be. The data sources are in `fixture-intake.ts`,
// members, groups and the Workspace in `fixture-organization.ts`, the inboxes in `fixture-notifications.ts`, the background
// work in `fixture-runtime.ts`, and the assistant in `fixture-assistant.ts`. The real server is the reference.
//
// The words of a conclusion choose what becomes of it: `#fail` fails until somebody retries, `#empty` holds no
// assertion, and everything else is admitted.

type Result<K extends keyof ApiOperations> = OperationResult<ApiOperations[K]>
type TicketDetail = Result<"getTicket">
type JudgmentDetail = Result<"getJudgment">
type FixtureResolution = { by: string; conclusion: string; at: string; attempts: number; pendingUntil: number }
type FixtureTicket = { detail: TicketDetail; readers: Set<string>; resolution: FixtureResolution | null }
export type FixtureOptions = { now?: () => number; processingMs?: number; answerStepMs?: number }

const POLL_SECONDS = 3
const minute = (value: number) => new Date(Date.UTC(2026, 11, 20, 9, value)).toISOString()
const human = (id: string) => ({ kind: "human" as const, id })
const has = (refs: BeliefRef[], { id }: Belief) => refs.some(ref => ref.belief_id === id)
const unique = <T>(items: T[], idOf: (item: T) => string) => [...new Map(items.map(item => [idOf(item), item])).values()]
const linesOf = (text: string) => text.replace(/\n$/, "").split("\n")
const mentions = (record: unknown, text: string | undefined) => text === undefined || JSON.stringify(record).toLowerCase().includes(text.toLowerCase())
const page = <T>(items: T[], { limit, offset }: { limit: number; offset: number }) => ({ items: items.slice(offset, offset + limit), total: items.length, limit, offset })

function found<T>(record: T | null | undefined): T {
  if (record === null || record === undefined) throw new ApiError(ApiErrorCode.NotFound, "The fixture has no such record")
  return record
}

const DIFF = `diff --git a/gateway/limits.conf b/gateway/limits.conf
--- a/gateway/limits.conf
+++ b/gateway/limits.conf
@@ -1,4 +1,6 @@
 server {
   listen 443 ssl;
+
+  # Refuse larger bodies before they reach the application.
+  client_max_body_size 20m;
   proxy_pass http://uploads;
 }
`

export function createFixtureWorkspace({ now = Date.now, processingMs = 4000, answerStepMs = 250 }: FixtureOptions = {}): Handlers<ApiOperations> {
  const example = {
    ticket: EXAMPLES.getTicket.response,
    trace: EXAMPLES.getTicketTrace.response,
    judgment: EXAMPLES.getJudgment.response,
    aligned: EXAMPLES.listJudgments.response.items.find(({ aligned }) => aligned > 0)!,
    topic: EXAMPLES.getTopic.response,
  }
  const [inferred, rule, observed] = example.ticket.cited.map(({ belief }) => belief!) as [Belief, Belief, Belief]
  const [ruleSource, pullSource] = example.trace.sources.map(({ source }) => source!) as [Source, Source]

  const sources = new Map<string, { source: Source; text: string }>([
    [ruleSource.id, { source: ruleSource, text: EXAMPLES.getDocumentVersion.response.text }],
    [pullSource.id, { source: pullSource, text: DIFF }],
  ])
  const recordOf = (sourceId: string): Result<"getSource">["intake"] => {
    if (sourceId === ruleSource.id) return { document: "upload-rules.md", version: 1 }
    return sourceId === pullSource.id ? { repository: "acme/gateway", number: 412 } : null
  }
  const capture = (id: string, location: string, text: string, at: string) =>
    sources.set(id, { source: { id, media_type: "text/plain", content_hash: ruleSource.content_hash, captured_at: at, origin: { location }, coverage: "The whole text." }, text })

  // Every Belief as it is now, by its ID, with the operations that created and retired it.
  type Stored = { belief: Belief; created: Origin; retired: Origin | null }
  const originOf = (operationId: string, kind: "provider" | "skeptic" | "dream", at: string, ticketId: string | null = null): Origin => ({ operationId, actor: { kind, id: kind }, at, ticketId })
  const mobileOrigin = "https://github.com/acme/gateway/blob/main/mobile.conf"
  capture("source-mobile-config", mobileOrigin, "client_max_body_size 50m;\n", minute(2))
  const mobile: Belief = {
    ...observed,
    id: "belief-mobile",
    subject: "Mobile gateway",
    claim: "The mobile gateway accepts request bodies of up to 50 MB.",
    scope: "Mobile client",
    basis: { source_refs: [{ source_id: "source-mobile-config", locator: "L1" }], premise_refs: [], reason: "The setting names the limit." },
    created_at: minute(3),
    created_watermark: 3,
  }
  // A guess that a later look at the same source proved wrong, for the archive.
  const correction: Retirement = { at: minute(20), watermark: 20, reason: "The same pull request sets a limit further down.", replaced_by: refOf(observed) }
  const guess: Belief = {
    ...inferred,
    id: "belief-guess",
    claim: "The gateway may enforce no limit of its own.",
    confidence: "low",
    basis: { source_refs: [{ source_id: pullSource.id, locator: "L5-L6" }], premise_refs: [], reason: "The first lines name no limit." },
    state: "retired",
    created_at: minute(12),
    created_watermark: 12,
    retirement: correction,
  }
  const beliefs = new Map<string, Stored>()
  const record = (belief: Belief, operationId: string, kind: "provider" | "skeptic", ticketId: string | null = null, retired: Origin | null = null) =>
    beliefs.set(belief.id, { belief, created: originOf(operationId, kind, belief.created_at, ticketId), retired })
  record(rule, "document-upload-rules-1", "provider")
  record(mobile, "source-mobile-1", "provider")
  record(observed, "pull-acme-gateway-412", "provider")
  record(guess, "investigate-1-1", "skeptic", null, originOf("dream-1", "dream", correction.at))
  record(inferred, example.judgment.summary.operationId, "skeptic")

  const named = ({ belief_id }: BeliefRef) => beliefs.get(belief_id)?.belief ?? null
  // The last created or retired first.
  const changedAt = ({ created_at, retirement }: Belief) => retirement?.at ?? created_at
  const allBeliefs = () => [...beliefs.values()].map(({ belief }) => belief).sort((a, b) => changedAt(b).localeCompare(changedAt(a)))
  const locationOf = (ref: SourceRef) => sources.get(ref.source_id)!.source.origin.location
  const summaryOf = (belief: Belief) => {
    const { id, kind, state, subject, aspect, claim, scope, confidence, basis, created_at, retirement } = belief
    const origins = unique(basis.source_refs.map(locationOf), String)
    return { ref: refOf(belief), displayId: displayId("B", id), kind, state, subject, aspect, claim, scope, confidence, createdAt: created_at, retiredAt: retirement?.at ?? null, origins }
  }
  const citedBelief = (ref: BeliefRef) => {
    const belief = named(ref)
    return { ref, belief: belief && summaryOf(belief) }
  }
  const citedSource = (ref: SourceRef) => ({ ref, displayId: displayId("S", ref.source_id), source: sources.get(ref.source_id)?.source ?? null })

  const tickets = new Map<string, FixtureTicket>()
  const publish = (finding: Partial<FindingSummary> & { id: string }, fields: Partial<TicketDetail>, resolution: FixtureResolution | null = null) =>
    tickets.set(finding.id, {
      detail: { ...example.ticket, ...fields, finding: { ...example.ticket.finding, ...finding, displayId: displayId("F", finding.id) } },
      readers: new Set(resolution && ["alex", "robin"]),
      resolution,
    })
  publish(example.ticket.finding, {})
  publish(EXAMPLES.listFindings.response.items[1]!, {
    reason: "The rule promises 50 MB, and no record says that the scanner was ever tried with that size.",
    target: refOf(rule),
    premises: [refOf(rule)],
    discussion: [],
  })
  // One that was resolved before, and whose answer a later judgment used.
  publish(
    { id: "ticket-3", question: "The mobile gateway accepts 50 MB. Does the rule for all clients cover it?", classification: "open_question", publishedAt: minute(6) },
    {
      reason: "The rule names all clients, but the configuration does not refer to it.",
      judgment: { operationId: "investigate-2-1", displayId: displayId("J", "investigate-2-1") },
      target: refOf(mobile),
      premises: [refOf(mobile), refOf(rule)],
      discussion: [{ speaker: human("robin"), text: "I set it to the same value on purpose.", createdAt: minute(7) }],
    },
    { by: "alex", conclusion: "The mobile gateway has to accept 50 MB, like every other client.", at: minute(8), attempts: 1, pendingUntil: 0 },
  )
  const ticketOf = (id: string) => found(tickets.get(id))
  const answerOf = (ticketId: string): BeliefRef => ({ belief_id: `belief-answer-${ticketId}` })
  const transcriptOf = (ticketId: string) => `source-resolution-${ticketId}`

  // Stores the transcript and the answer as they were frozen.
  function admit(ticketId: string, { discussion, target }: TicketDetail, { by, conclusion, at }: FixtureResolution): void {
    const turns = [...discussion.map(({ speaker, text }) => `${speaker.id}: ${text}`), `${by}: ${conclusion}`].map(turn => turn.replaceAll("\n", " "))
    capture(transcriptOf(ticketId), `human:resolution-${ticketId}`, `${turns.join("\n")}\n`, at)
    const { subject, scope } = named(target)!
    const basis = { source_refs: [{ source_id: transcriptOf(ticketId), locator: `L${turns.length}` }], premise_refs: [], reason: "A person confirmed it in the discussion." }
    const belief: Belief = { id: answerOf(ticketId).belief_id, subject, aspect: "Agreed answer", claim: conclusion, scope, kind: "asserted", state: "active", confidence: "high", basis, created_at: at, created_watermark: Math.floor(Date.parse(at) / 1000) }
    record(belief, `human-${ticketId}`, "provider", ticketId)
  }

  function processingOf({ detail, resolution }: FixtureTicket) {
    if (!resolution) return null
    const { conclusion, attempts, pendingUntil } = resolution
    const of = (state: ProcessingState) => ({ state, attempts, canRetry: state === ProcessingState.Failed })
    if (now() < pendingUntil) return { ...of(ProcessingState.Pending), attempts: attempts - 1 }
    if (conclusion.includes("#fail") && attempts === 1) return of(ProcessingState.Failed)
    if (conclusion.includes("#empty")) return of(ProcessingState.Empty)
    if (!named(answerOf(detail.finding.id))) admit(detail.finding.id, detail, resolution)
    return of(ProcessingState.Admitted)
  }

  const findingOf = (ticket: FixtureTicket, viewerId: string): FindingSummary => ({
    ...ticket.detail.finding,
    isRead: ticket.readers.has(viewerId),
    status: ticket.resolution ? "resolved" : "open",
    resolvedAt: ticket.resolution?.at ?? null,
    processing: processingOf(ticket)?.state ?? null,
    commentCount: ticket.detail.discussion.length,
  })
  const findingsOf = (viewerId: string, matches: (detail: TicketDetail) => boolean = () => true) =>
    [...tickets.values()]
      .filter(({ detail }) => matches(detail))
      .map(ticket => findingOf(ticket, viewerId))
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
  const isAbout = (belief: Belief) => (detail: TicketDetail) => has([detail.target, ...detail.premises], belief)

  function resolutionView(ticket: FixtureTicket): TicketDetail["resolution"] {
    const { resolution, detail } = ticket
    const processing = processingOf(ticket)
    if (!resolution || !processing) return null
    const { id } = detail.finding
    const isAdmitted = processing.state === ProcessingState.Admitted
    return {
      resolver: human(resolution.by),
      conclusion: resolution.conclusion,
      resolvedAt: resolution.at,
      processing: {
        ...processing,
        lastFailure: processing.canRetry ? { code: "malformed_output", message: "The fixture fails because the conclusion says #fail", retryable: false } : null,
        nextAttemptAt: processing.state === ProcessingState.Pending ? new Date(resolution.pendingUntil).toISOString() : null,
        beliefs: isAdmitted ? [{ ref: answerOf(id), displayId: displayId("B", answerOf(id).belief_id), belief: named(answerOf(id)) }] : [],
        sources: isAdmitted ? [{ source_id: transcriptOf(id) }] : [],
      },
    }
  }

  function ticketView(ticketId: string, viewerId: string): TicketDetail {
    const ticket = ticketOf(ticketId)
    const { detail, resolution } = ticket
    const discussed = detail.discussion.flatMap(({ references = [] }) => references)
    const cited = unique([detail.target, ...detail.premises, ...discussed], keyOf)
    return {
      ...detail,
      finding: findingOf(ticket, viewerId),
      cited: cited.map(ref => {
        const isIn = (refs: BeliefRef[]) => refs.some(other => keyOf(other) === keyOf(ref))
        const belief = named(ref)
        const roles = { target: isIn([detail.target]), premise: isIn(detail.premises), discussion: isIn(discussed) }
        return {
          ref,
          displayId: displayId("B", ref.belief_id),
          roles: (["target", "premise", "discussion"] as const).filter(role => roles[role]),
          belief,
          sources: (belief?.basis.source_refs ?? []).map(source => ({ ref: source, displayId: displayId("S", source.source_id), location: locationOf(source) })),
          isActive: belief?.state === "active",
        }
      }),
      resolution: resolutionView(ticket),
      canComment: resolution === null,
    }
  }

  function judgments(): JudgmentDetail[] {
    const base = example.judgment
    const [run] = base.runs
    const questionOf = ({ finding: { id, question, classification, delivery }, premises, sources, reason }: TicketDetail) =>
      ({ type: "review" as const, ticketId: id, question, classification, delivery, premises, sources, reason })
    const second = questionOf(ticketOf("ticket-2").detail)
    const third = questionOf(ticketOf("ticket-3").detail)
    const answer = answerOf("ticket-3")
    // Both later analyses looked at the mobile gateway.
    const about = (summary: Partial<JudgmentDetail["summary"]> & { operationId: string; recordedAt: string }, runId: string, evidence: BeliefRef[], result: Partial<JudgmentDetail["results"][number]>): JudgmentDetail => ({
      ...base,
      summary: { ...base.summary, displayId: displayId("J", summary.operationId), headline: mobile.claim, inferences: 0, ticketIds: [], ...summary },
      causes: [],
      results: [{ seed: refOf(mobile), belief: summaryOf(mobile), status: "covered", assessment: null, reason: null, premises: [], sources: [], outputs: [], ...result }],
      runs: [{ ...run!, runId, startedAt: summary.recordedAt, endedAt: summary.recordedAt, searches: [], evidence: evidence.map(belief => ({ record: { belief }, stage: "adopted", observed: { state: "active", at: summary.recordedAt }, seeds: [refOf(mobile)] })) }],
      recordedBy: runId,
      beliefs: unique([refOf(mobile), ...evidence], keyOf).map(ref => ({ ...citedBelief(ref), observed: { state: "active", at: summary.recordedAt } })),
      sources: [],
    })
    const { operationId, recordedAt, actor } = example.aligned
    return [
      about({ operationId, recordedAt, actor, aligned: 1 }, "run-12", [answer], { assessment: "aligned", reason: "The setting matches what the team agreed on.", premises: [answer] }),
      { ...base, summary: { ...base.summary, ticketIds: ["ticket-1", "ticket-2"] }, results: base.results.map(result => ({ ...result, outputs: [...result.outputs, second] })) },
      about({ operationId: "investigate-2-1", recordedAt: minute(5), ticketIds: ["ticket-3"] }, "run-2", third.premises, { outputs: [third] }),
    ]
  }

  function traceOf(ticketId: string): Result<"getTicketTrace"> {
    const { finding, target, premises, judgment } = ticketOf(ticketId).detail
    const nodes = new Map<string, Belief>()
    const visit = (ref: BeliefRef) => {
      const belief = named(ref)
      if (!belief || nodes.has(belief.id)) return
      nodes.set(belief.id, belief)
      belief.basis.premise_refs.forEach(visit)
    }
    const roots = unique([target, ...premises], keyOf)
    roots.forEach(visit)
    const records = [...nodes.values()]
    const analysis = judgments().find(({ summary }) => summary.operationId === judgment.operationId)!
    const answer = answerOf(ticketId)
    return {
      ...example.trace,
      ticketId,
      roots,
      nodes: records.map(belief => ({ ref: refOf(belief), belief: summaryOf(belief), observed: { state: "active", at: finding.publishedAt }, premises: belief.basis.premise_refs, sources: belief.basis.source_refs })),
      sources: unique(records.flatMap(({ basis }) => basis.source_refs), JSON.stringify).map(citedSource),
      proposal: { operationId: judgment.operationId, runId: analysis.recordedBy, actor: analysis.summary.actor },
      ...(ticketId !== example.trace.ticketId && { review: { ...example.trace.review, at: finding.publishedAt, reason: null } }),
      reuse: judgments().flatMap(({ summary, results }) =>
        results
          .filter(({ premises }) => premises.some(ref => keyOf(ref) === keyOf(answer)))
          .map(({ assessment, belief }) => ({ ...example.trace.reuse[0]!, headline: belief?.claim ?? null, belief: answer, operationId: summary.operationId, judgmentDisplayId: summary.displayId, recordedAt: summary.recordedAt, assessment })),
      ),
    }
  }

  // The trace as one graph, with everything that the fixture knows about the answer.
  function graphOf(ticketId: string, viewerId: string): Result<"getTicketGraph"> {
    const { roots, reuse, proposal, review } = traceOf(ticketId)
    const { target, premises, reason } = ticketOf(ticketId).detail
    const ticket: EntityRef = { kind: EntityKind.Ticket, ticketId }
    const beliefOf = (belief: BeliefRef): EntityRef => ({ kind: EntityKind.Belief, belief })
    const judgmentOf = (operationId: string): EntityRef => ({ kind: EntityKind.Judgment, operationId })
    const answers = named(answerOf(ticketId)) ? [answerOf(ticketId)] : []
    const records: Belief[] = []
    for (const waiting = [...roots, ...answers]; waiting.length > 0; ) {
      const record = named(waiting.pop()!)
      if (!record || records.includes(record)) continue
      records.push(record)
      waiting.push(...record.basis.premise_refs)
    }
    const judged = judgments().filter(({ summary }) => [proposal.operationId, ...reuse.map(({ operationId }) => operationId)].includes(summary.operationId))
    const nodes: GraphNode[] = [
      { id: entityKey(ticket), kind: "ticket", finding: findingOf(ticketOf(ticketId), viewerId) },
      ...records.map(record => ({ id: entityKey(beliefOf(refOf(record))), kind: "belief" as const, ref: refOf(record), belief: summaryOf(record) })),
      ...records.flatMap(({ basis }) => basis.source_refs).map(ref => ({ id: `source:${ref.source_id}`, kind: "source" as const, displayId: displayId("S", ref.source_id), source: sources.get(ref.source_id)!.source })),
      ...judged.map(({ summary }) => ({ id: entityKey(judgmentOf(summary.operationId)), kind: "judgment" as const, judgment: summary })),
    ]
    const links: GraphLink[] = [
      { type: GraphEdgeType.AskedBy, from: ticket, to: judgmentOf(proposal.operationId) },
      { type: GraphEdgeType.AsksAbout, from: ticket, to: beliefOf(target), reason },
      ...premises.map(ref => ({ type: GraphEdgeType.Adopts, from: ticket, to: beliefOf(ref), reason })),
      ...records.flatMap(evidenceLinksOf),
      ...answers.map(ref => ({ type: GraphEdgeType.AnsweredIn, from: beliefOf(ref), to: ticket })),
      ...reuse.map(({ operationId, belief }) => ({ type: GraphEdgeType.Adopts, from: judgmentOf(operationId), to: beliefOf(belief) })),
    ]
    return { root: entityKey(ticket), graph: toGraph(nodes, links), review }
  }

  // The fixture has no longer chain than one replacement.
  function replacementsOf(beliefId: string): Result<"getBeliefReplacements"> {
    const ref = { belief_id: beliefId }
    const belief = found(named(ref))
    const replacement = belief.retirement?.replaced_by
    const last = replacement ? named(replacement)! : belief
    const steps = [...beliefs.values()].flatMap(({ belief: { id, retirement }, belief: each, retired: origin }) =>
      retirement && (id === beliefId || retirement.replaced_by?.belief_id === beliefId)
        ? [{ retired: summaryOf(each), replacedBy: retirement.replaced_by ? citedBelief(retirement.replaced_by) : null, reason: retirement.reason, retiredAt: retirement.at, origin }]
        : [],
    )
    return { ref, current: last.state === "active" ? summaryOf(last) : null, steps, missing: [] }
  }

  const pinnedBy = new Set(["alex"])
  function topicView(viewerId: string): Result<"getTopic"> {
    const findings = findingsOf(viewerId, ({ finding }) => finding.topics.some(({ id }) => id === example.topic.id))
    const adopted = unique(findings.flatMap(({ id }) => [ticketOf(id).detail.target, ...ticketOf(id).detail.premises]), keyOf)
    const active = adopted.filter(ref => named(ref)?.state === "active").length
    return {
      ...example.topic,
      findings: findings.length,
      beliefs: { active, retired: adopted.length - active },
      unreadPriority: findings.filter(({ delivery, isRead }) => delivery === "notify" && !isRead).length,
      isPinned: pinnedBy.has(viewerId),
    }
  }

  function activity(viewerId: string): Result<"listActivity">["items"] {
    const none = { judgmentId: null, ticketIds: [], beliefs: [], intake: null }
    const feedback = [...tickets.values()].flatMap(ticket => {
      const resolution = resolutionView(ticket)
      return resolution ? [{ ticketId: ticket.detail.finding.id, resolution }] : []
    })
    return [
      ...EXAMPLES.listActivity.response.items.filter(({ type }) => type === ActivityType.Intake),
      { ...none, id: "maintenance:dream-1", type: ActivityType.Maintenance, at: correction.at, actor: { kind: "dream" as const, id: "dream" }, headline: guess.claim, outcome: "retired", beliefs: [refOf(guess)] },
      ...judgments().map(({ summary: { operationId, recordedAt, actor, headline, aligned, ticketIds } }) => ({
        ...none,
        id: `investigation:${operationId}`,
        type: ActivityType.Investigation,
        at: recordedAt,
        actor,
        headline: headline ?? operationId,
        outcome: aligned > 0 ? "aligned" : "finding",
        judgmentId: operationId,
        ticketIds,
      })),
      ...findingsOf(viewerId).map(({ id, publishedAt, proposer, question }) => ({
        ...none,
        id: `publication:${id}`,
        type: ActivityType.Publication,
        at: publishedAt,
        actor: proposer,
        headline: question,
        outcome: "published",
        judgmentId: ticketOf(id).detail.judgment.operationId,
        ticketIds: [id],
      })),
      ...feedback.map(({ ticketId, resolution: { resolvedAt, resolver, conclusion, processing } }) => ({
        ...none,
        id: `feedback:${ticketId}`,
        type: ActivityType.Feedback,
        at: resolvedAt,
        actor: resolver,
        headline: conclusion,
        outcome: processing.state,
        ticketIds: [ticketId],
        beliefs: processing.state === ProcessingState.Admitted ? [answerOf(ticketId)] : [],
      })),
    ].sort((a, b) => b.at.localeCompare(a.at))
  }

  const conflict = (message: string) => new ApiError(ApiErrorCode.Conflict, message)
  const present = () => new Date(now()).toISOString()
  const { memberOf, workspaceOf, ...organization } = createFixtureOrganization(present)

  // The setup starts with its first document being read, so that an Admin can complete it. Its steps stay as they are.
  let completion: { completedAt: string; completedBy: string } | null = null
  const setupOf = ({ role }: Principal): Result<"getSetup"> => {
    const completionBlock = completion ? "completed" : role === MemberRole.Admin ? null : "not_admin"
    return { ...EXAMPLES.getSetup.response, ...completion, canComplete: completionBlock === null, completionBlock }
  }
  const acknowledged = new Map<string, string>()
  const onboardingOf = (viewerId: string): Result<"getOnboarding"> => {
    const acknowledgedAt = acknowledged.get(viewerId) ?? null
    const missingProfileFields: "title"[] = memberOf(viewerId).title ? [] : ["title"]
    return { acknowledgedAt, isFirstVisit: acknowledgedAt === null, isProfileComplete: missingProfileFields.length === 0, missingProfileFields }
  }

  // Those of the example that still apply, and that this member can do.
  function nextStepsOf({ memberId, role }: Principal): NextStep[] {
    const unread = findingsOf(memberId).filter(({ delivery, isRead }) => delivery === "notify" && !isRead).length
    return EXAMPLES.listNextSteps.response.steps.flatMap(step => {
      if (step.scope === "shared") return role === MemberRole.Admin && completion === null ? [step] : []
      if (step.code === "acknowledge_welcome") return acknowledged.has(memberId) ? [] : [step]
      if (step.code === "read_priority_findings") return unread > 0 ? [{ ...step, count: unread }] : []
      return [step]
    })
  }

  const handlers: Partial<Handlers<ApiOperations>> = {
    listNextSteps: async ({ principal }) => ({ steps: nextStepsOf(principal) }),
    getSetup: async ({ principal }) => setupOf(principal),
    async getReadiness({ principal, viewerId }) {
      const { isReady, stages, prerequisites } = EXAMPLES.getReadiness.response
      const forCaller = <P extends { action: ReadinessAction | null }>(part: P): P => ({ ...part, action: part.action && { ...part.action, canAct: part.action.by === "member" || (part.action.by === "admin" && principal.role === MemberRole.Admin) } })
      const { installation } = stages
      return {
        isReady,
        stages: { installation, activation: completion ? installation : forCaller(stages.activation), welcome: acknowledged.has(viewerId) ? installation : forCaller(stages.welcome) },
        prerequisites: prerequisites.map(forCaller),
      }
    },
    completeSetup: async ({ principal }) => {
      completion ??= { completedAt: present(), completedBy: principal.memberId }
      return setupOf(principal)
    },
    getOnboarding: async ({ viewerId }) => onboardingOf(viewerId),
    acknowledgeOnboarding: async ({ viewerId }) => {
      if (!acknowledged.has(viewerId)) acknowledged.set(viewerId, present())
      return onboardingOf(viewerId)
    },
    getSession: async ({ viewerId, principal }) => ({
      ...EXAMPLES.getSession.response,
      workspace: workspaceOf(),
      setupCompletedAt: completion?.completedAt ?? null,
      onboardedAt: acknowledged.get(viewerId) ?? null,
      permissions: [...PERMISSIONS[principal.role]],
      member: memberOf(viewerId),
      pollSeconds: POLL_SECONDS,
      serverTime: present(),
    }),
    listFindings: async ({ query, viewerId }) => {
      const items = filterFindings(findingsOf(viewerId), query)
      if (query.sort === "last_resolved") items.sort((a, b) => (b.resolvedAt ?? "").localeCompare(a.resolvedAt ?? ""))
      return page(query.sort === "oldest" ? items.reverse() : items, query)
    },
    countFindings: async ({ query, viewerId }) => {
      const items = filterFindings(findingsOf(viewerId), query)
      const count = (matches: (finding: FindingSummary) => boolean) => items.filter(matches).length
      return {
        total: items.length,
        unread: count(({ isRead }) => !isRead),
        priority: count(({ delivery }) => delivery === "notify"),
        priorityUnread: count(({ delivery, isRead }) => delivery === "notify" && !isRead),
        open: count(({ status }) => status === "open"),
        resolved: count(({ status }) => status === "resolved"),
        difference: count(({ classification }) => classification === "difference"),
        openQuestion: count(({ classification }) => classification === "open_question"),
      }
    },
    markFindings: async ({ body: { ticketIds, read }, viewerId }) => {
      const marked = ticketIds.filter(id => tickets.has(id))
      for (const id of marked) ticketOf(id).readers[read ? "add" : "delete"](viewerId)
      return { marked }
    },
    getTicket: async ({ params, viewerId }) => ticketView(params.ticketId, viewerId),
    addComment: async ({ params: { ticketId }, body: { text, mentions, references }, viewerId }) => {
      const { detail, resolution } = ticketOf(ticketId)
      if (resolution) throw conflict("The Ticket is resolved")
      if (references.some(ref => !named(ref))) throw new ApiError(ApiErrorCode.InvalidInput, "A reference names no Belief of the fixture")
      detail.discussion = [...detail.discussion, { speaker: human(viewerId), text, createdAt: present(), mentions: mentions.map(human), references }]
      return ticketView(ticketId, viewerId)
    },
    resolveTicket: async ({ params: { ticketId }, body: { conclusion }, viewerId }) => {
      const ticket = ticketOf(ticketId)
      ticket.resolution ??= { by: viewerId, conclusion, at: present(), attempts: 1, pendingUntil: now() + processingMs }
      if (ticket.resolution.by !== viewerId || ticket.resolution.conclusion !== conclusion) throw conflict("The Ticket is resolved")
      return ticketView(ticketId, viewerId)
    },
    retryResolution: async ({ params: { ticketId }, viewerId }) => {
      const ticket = ticketOf(ticketId)
      if (!ticket.resolution) throw conflict("The Ticket is not resolved")
      if (processingOf(ticket)!.canRetry) Object.assign(ticket.resolution, { attempts: 2, pendingUntil: now() + processingMs })
      return ticketView(ticketId, viewerId)
    },

    listBeliefs: async ({ query: { state, kind, text, sourceId, repository, number, document, version, ...query } }) => {
      if ((number && !repository) || (version && !document) || (repository && document)) throw new ApiError(ApiErrorCode.InvalidInput, "Name one repository or one document")
      const isOf = (id: string) => {
        const record = recordOf(id)
        if (repository) return record !== null && "repository" in record && record.repository === repository.toLowerCase() && (!number || record.number === number)
        return !document || (record !== null && "document" in record && record.document === document && (!version || record.version === version))
      }
      const matching = allBeliefs()
        .filter(({ basis }) => (!sourceId && !repository && !document) || basis.source_refs.some(ref => (!sourceId || ref.source_id === sourceId) && isOf(ref.source_id)))
        .map(summaryOf)
        .filter(summary => mentions(summary, text))
      const count = (counted: string) => {
        const of = (kind: string) => matching.filter(summary => summary.state === counted && summary.kind === kind).length
        return { observed: of("observed"), asserted: of("asserted"), inferred: of("inferred") }
      }
      const items = matching.filter(summary => (!state || summary.state === state) && (!kind || summary.kind === kind))
      return { ...page(items, query), counts: { active: count("active"), retired: count("retired") } }
    },
    getBelief: async ({ params: { beliefId: { belief_id: beliefId } }, viewerId }) => {
      const { belief, created, retired } = found(beliefs.get(beliefId))
      const replacement = belief.retirement?.replaced_by
      return {
        belief,
        displayId: displayId("B", belief.id),
        created,
        retired,
        replacedBy: replacement ? summaryOf(named(replacement)!) : null,
        replaces: allBeliefs().filter(({ retirement }) => retirement?.replaced_by?.belief_id === beliefId).map(summaryOf),
        premises: belief.basis.premise_refs.map(citedBelief),
        sources: belief.basis.source_refs.map(citedSource),
        citedBy: allBeliefs().filter(({ basis }) => has(basis.premise_refs, belief)).map(summaryOf),
        findings: findingsOf(viewerId, isAbout(belief)),
      }
    },
    getSource: async ({ params: { sourceId }, viewerId }) => {
      const { source, text } = found(sources.get(sourceId))
      const citations = allBeliefs().flatMap(belief => belief.basis.source_refs.filter(ref => ref.source_id === sourceId).map(ref => ({ ref, belief })))
      return {
        source,
        displayId: displayId("S", source.id),
        lineCount: linesOf(text).length,
        intake: recordOf(source.id),
        citedBy: citations.map(({ ref, belief }) => ({ ref, belief: summaryOf(belief) })),
        findings: findingsOf(viewerId, detail => citations.some(({ belief }) => isAbout(belief)(detail))),
      }
    },
    getSourceFragment: async ({ params: { sourceId }, query: { locator, context } }) => {
      const { source, text } = found(sources.get(sourceId))
      const lines = linesOf(text).map((line, index) => ({ number: index + 1, text: line }))
      const [start = 1, end = start] = locator?.match(/\d+/g)?.map(Number) ?? [1, lines.length]
      if (end > lines.length) throw new ApiError(ApiErrorCode.InvalidInput, `The capture has ${lines.length} lines`)
      return {
        ref: { source_id: sourceId, ...(locator && { locator }) },
        source,
        lineCount: lines.length,
        lines: lines
          .filter(({ number }) => number >= start - context && number <= end + context)
          .map(line => ({ ...line, isCited: locator !== undefined && line.number >= start && line.number <= end })),
        isComplete: true,
      }
    },
    listJudgments: async ({ query }) => {
      const outcomeOf = ({ ticketIds, aligned }: JudgmentDetail["summary"]) => (ticketIds.length > 0 ? "finding" : aligned > 0 ? "aligned" : "none")
      const summaries = judgments().map(({ summary }) => summary)
      return page(summaries.filter(summary => !query.outcome || outcomeOf(summary) === query.outcome), query)
    },
    getJudgment: async ({ params }) => found(judgments().find(({ summary }) => summary.operationId === params.operationId)),
    getTicketTrace: async ({ params }) => traceOf(params.ticketId),
    getTicketGraph: async ({ params, viewerId }) => graphOf(params.ticketId, viewerId),
    getBeliefReplacements: async ({ params }) => replacementsOf(params.beliefId.belief_id),
    // The fixture has the attempts of this one pull request only.
    getProvenance: async ({ query: { sourceId, repository, number } }) => {
      const { response } = EXAMPLES.getProvenance
      const isIts = sourceId === undefined ? repository === "acme/gateway" && number === 412 : sourceId === pullSource.id
      return found(isIts ? response : undefined)
    },
    listActivity: async ({ query, viewerId }) => {
      const events = activity(viewerId)
      const count = (type: ActivityType) => events.filter(event => event.type === type).length
      return {
        ...page(events.filter(({ type }) => !query.type || type === query.type), query),
        counts: { investigation: count("investigation"), publication: count("publication"), intake: count("intake"), feedback: count("feedback"), maintenance: count("maintenance") },
      }
    },
    search: async ({ query: { q, kind, limit }, viewerId }) => {
      const matching = <T>(of: typeof kind, items: T[]) => {
        const hits = items.filter(item => mentions(item, q))
        return { items: kind === undefined || kind === of ? hits.slice(0, limit) : [], total: hits.length }
      }
      return {
        findings: matching("finding", findingsOf(viewerId)),
        beliefs: matching("belief", allBeliefs().map(summaryOf)),
        judgments: matching("judgment", judgments().map(({ summary }) => summary)),
        topics: matching("topic", [topicView(viewerId)]),
      }
    },

    listTopics: async ({ query, viewerId }) => {
      const view = topicView(viewerId)
      return page(mentions(view, query.text) && (query.pinned === undefined || view.isPinned === query.pinned) ? [view] : [], query)
    },
    getTopic: async ({ params, viewerId }) => found(params.topicId === example.topic.id ? topicView(viewerId) : null),
    pinTopic: async ({ params, body, viewerId }) => {
      if (params.topicId !== example.topic.id) throw new ApiError(ApiErrorCode.NotFound, "The fixture has no such Topic")
      pinnedBy[body.pinned ? "add" : "delete"](viewerId)
      return topicView(viewerId)
    },
  }
  // A conclusion whose wait is over is admitted by the next request, whichever that is.
  const settling = Object.entries(handlers).map(([name, handler]) => [
    name,
    async (input: never) => {
      for (const ticket of tickets.values()) processingOf(ticket)
      return handler(input)
    },
  ])
  const models = createFixtureModels(now)
  const runtime = createFixtureRuntime(now)
  return withSettingsOverview({
    ...fixtureHandlers,
    // Which operations are planned is told as a live server would, although a fixture answers them too.
    getCapabilities: async ({ principal }) => capabilitiesOf(EXAMPLES.getStatus.response, principal),
    ...fixtureAudit,
    ...createFixtureIntake({ now }),
    ...models,
    ...runtime,
    // A key that was cleared or a broken role shows here until somebody corrects it, as on the real server. The assistant holds up nothing.
    async getStatus(input) {
      const status = await runtime.getStatus(input)
      const { roles } = await models.getModelSettings({ params: {}, query: {}, body: undefined, principal: input.principal, viewerId: input.viewerId })
      const sharedProblems = roles.filter(({ role, problem }) => role !== "assistant" && problem !== null)
      if (sharedProblems.length === 0) return status
      const providersWithoutKey = [...new Set(sharedProblems.flatMap(({ provider, problem }) => (provider && problem === "key_missing" ? [provider] : [])))]
      const unconfigured =
        providersWithoutKey.length > 0
          ? ({ state: "unconfigured", reason: "model_key_missing", action: { code: "store_model_key", by: "admin", operation: "setModelCredential" } } as const)
          : ({ state: "unconfigured", reason: "model_rejected", action: { code: "change_model_settings", by: "admin", operation: "updateModelSettings" } } as const)
      return { ...status, model: { ...status.model, ...(status.model.reason !== "paused" && unconfigured), isConfigured: false, providersWithoutKey } }
    },
    ...organization.handlers,
    ...createFixtureNotifications(now),
    ...createFixtureSessions(),
    ...createFixtureAssistant({ now, stepMs: answerStepMs }),
    ...Object.fromEntries(settling),
  })
}

// The overview of the settings, as the operation of each area answers now. Wrap the handlers again if others replace some.
export function withSettingsOverview(handlers: Handlers<ApiOperations>): Handlers<ApiOperations> {
  const summary = (area: SettingsArea, { version, origin, updatedAt, updatedBy }: Omit<SettingsSummary, "area" | "secrets">, secrets: SettingsSummary["secrets"] = {}): SettingsSummary => ({ area, version, origin, updatedAt, updatedBy, secrets })
  return {
    ...handlers,
    async listSettings({ principal, viewerId }) {
      const input = { params: {}, query: {}, body: undefined, principal, viewerId }
      const github = await handlers.getGitHubSettings(input)
      const models = await handlers.getModelSettings(input)
      const signIn = await handlers.getSignInSettings(input)
      return {
        areas: [
          summary("github", github, { token: github.token }),
          summary("models", models, Object.fromEntries(models.providers.filter(({ baseUrl }) => baseUrl !== null).map(({ name, credential }) => [name, credential]))),
          summary("runtime", await handlers.getRuntimeSettings(input)),
          summary("sign_in", signIn, { clientSecret: signIn.clientSecret }),
          summary("workspace", await handlers.getWorkspace(input)),
        ],
      }
    },
  }
}

type FindingFilters = Partial<Pick<FindingSummary, "delivery" | "classification" | "status">> & { proposer?: string; processing?: ProcessingState; text?: string; unread?: boolean; topic?: string; untagged?: boolean; from?: string; to?: string }

const filterFindings = (items: FindingSummary[], { text, delivery, classification, status, proposer, processing, unread, topic, untagged, from, to }: FindingFilters) =>
  items.filter(
    finding =>
      mentions(finding.question, text) &&
      (!delivery || finding.delivery === delivery) &&
      (!classification || finding.classification === classification) &&
      (!status || finding.status === status) &&
      (!proposer || finding.proposer.kind === proposer) &&
      (!processing || finding.processing === processing) &&
      (!from || finding.publishedAt >= from) &&
      (!to || finding.publishedAt < to) &&
      (unread === undefined || finding.isRead !== unread) &&
      (!topic || finding.topics.some(({ id }) => id === topic)) &&
      (untagged === undefined || (finding.topics.length === 0) === untagged),
  )

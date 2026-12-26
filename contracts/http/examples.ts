import type { Belief } from "../cognition/belief"
import type { Source } from "../cognition/source"
import { type ApiOperations, displayId, type OperationInput, type OperationResult } from "./index"
import { MEMBER_EXAMPLES, MEMBERS } from "./member-examples"
import { SETUP_EXAMPLES } from "./setup-examples"
import { STATUS_EXAMPLES } from "./status-examples"

// One invented scenario, told once through every operation: a rule allows uploads of 50 MB, a merged pull request sets
// the web gateway to 20 MB, two members discuss it and one of them resolves it. The tests validate every example.
// It is fixture data. No model or service produced it, and it proves nothing about the system.

type Example<K extends keyof ApiOperations> = Partial<OperationInput<ApiOperations[K]>> & { response: OperationResult<ApiOperations[K]> }
export type Examples = { [K in keyof ApiOperations]: Example<K> }

const at = (minute: number) => new Date(Date.UTC(2026, 11, 20, 9, minute)).toISOString()
const hash = (digit: string) => `sha256:${digit.repeat(64)}`

const person = (id: string) => ({ kind: "human" as const, id })
const provider = { kind: "provider" as const, id: "provider" }
const skeptic = { kind: "skeptic" as const, id: "skeptic" }

const ruleSource: Source = {
  id: "source-upload-rules-1",
  media_type: "text/markdown",
  content_hash: hash("a"),
  captured_at: at(0),
  origin: { location: "document:upload-rules.md", version: "1" },
  coverage: "The whole text of the document.",
}
const pullSource: Source = {
  id: "source-pull-412",
  media_type: "text/x-diff",
  content_hash: hash("b"),
  captured_at: at(10),
  origin: { location: "https://github.com/acme/gateway/pull/412", version: "9f1c2d3" },
  coverage: "The whole diff of the pull request.",
}
const answerSource: Source = {
  id: "source-resolution-1",
  media_type: "text/plain",
  content_hash: hash("c"),
  captured_at: at(31),
  origin: { location: "human:resolution-ticket-1" },
  coverage: "The whole discussion with its conclusion.",
}

const belief = (id: string, minute: number, fields: Omit<Belief, "id" | "revision" | "recorded_at" | "state" | "confidence">): Belief => ({
  id,
  revision: 1,
  state: "active",
  confidence: "high",
  recorded_at: at(minute),
  ...fields,
})
const rule = belief("belief-rule", 1, {
  subject: "Upload size",
  aspect: "Limit",
  claim: "Every client accepts uploads of up to 50 MB.",
  scope: "All clients",
  kind: "asserted",
  basis: { source_refs: [{ source_id: ruleSource.id, locator: "L3" }], premise_refs: [], reason: "The document states the limit." },
})
const observed = belief("belief-gateway", 11, {
  subject: "Web gateway",
  aspect: "Upload limit",
  claim: "The web gateway refuses request bodies above 20 MB.",
  scope: "acme/gateway main at 9f1c2d3",
  kind: "observed",
  basis: { source_refs: [{ source_id: pullSource.id, locator: "L8-L9" }], premise_refs: [], reason: "The diff sets the limit." },
})
const inferred = belief("belief-gap", 14, {
  subject: "Upload size",
  aspect: "Limit in the web client",
  claim: "Web users cannot upload files between 20 MB and 50 MB, although the rule allows it.",
  scope: "Web client",
  kind: "inferred",
  basis: { source_refs: [], premise_refs: [{ belief_id: rule.id, revision: 1 }, { belief_id: observed.id, revision: 1 }], reason: "The gateway is stricter than the rule." },
})
const answer = belief("belief-answer", 31, {
  subject: "Web gateway",
  aspect: "Upload limit",
  claim: "The web gateway has to accept uploads of up to 50 MB.",
  scope: "Web client",
  kind: "asserted",
  basis: { source_refs: [{ source_id: answerSource.id, locator: "L6" }], premise_refs: [], reason: "Alex Chen confirmed it." },
})
const origins = { [rule.id]: ruleSource, [observed.id]: pullSource, [answer.id]: answerSource }
const refOf = ({ id, revision }: Belief) => ({ belief_id: id, revision })
const summaryOf = (record: Belief) => ({
  ref: refOf(record),
  displayId: displayId("B", record.id),
  kind: record.kind,
  state: record.state,
  subject: record.subject,
  aspect: record.aspect,
  claim: record.claim,
  scope: record.scope,
  confidence: record.confidence,
  recordedAt: record.recorded_at,
  origins: origins[record.id] ? [origins[record.id]!.origin.location] : [],
})
const citedSource = (source: Source, locator: string) => ({ ref: { source_id: source.id, locator }, displayId: displayId("S", source.id), source })

const topic = { id: "topic-upload-limits", name: "Upload limits" }
const topicSummary = { ...topic, description: "How large an upload may be, per client", findings: 2, beliefs: { active: 3, retired: 0 }, unreadPriority: 1, isPinned: true }
const question = "The rule allows uploads of 50 MB, but the web gateway refuses more than 20 MB. Is the lower limit intended?"
const openFinding = {
  id: "ticket-1",
  displayId: displayId("F", "ticket-1"),
  question,
  classification: "difference" as const,
  delivery: "notify" as const,
  proposer: skeptic,
  publishedAt: at(26),
  topics: [topic],
  isRead: false,
  status: "open" as const,
  resolvedAt: null,
  processing: null,
  commentCount: 1,
}
const resolvedFinding = { ...openFinding, isRead: true, status: "resolved" as const, resolvedAt: at(30), processing: "admitted" as const }
const ordinary = {
  ...openFinding,
  id: "ticket-2",
  displayId: displayId("F", "ticket-2"),
  question: "Has anybody measured whether the virus scanner copes with files of 50 MB?",
  classification: "open_question" as const,
  delivery: "board" as const,
  topics: [],
  publishedAt: at(25),
  commentCount: 0,
}
const comment = { speaker: person("robin"), text: "The default of the proxy is 20 MB. @Alex Chen, did we ever want that?", createdAt: at(28), mentions: [person("alex")], references: [refOf(observed)] }
const cited = (record: Belief, roles: ("target" | "premise" | "discussion")[]) => ({ ref: refOf(record), displayId: displayId("B", record.id), roles, belief: record, isActive: true, current: record, sources: record.basis.source_refs.map(ref => ({ ref, displayId: displayId("S", ref.source_id), location: origins[record.id]!.origin.location })) })
const judgmentId = "challenge-2-1"
const openTicket = {
  finding: openFinding,
  reason: "The rule covers all clients and names no exception for the web.",
  judgment: { operationId: judgmentId, displayId: displayId("J", judgmentId) },
  target: refOf(inferred),
  premises: [refOf(rule), refOf(observed)],
  sources: [],
  cited: [cited(inferred, ["target"]), cited(rule, ["premise"]), cited(observed, ["premise", "discussion"])],
  discussion: [comment],
  resolution: null,
  canComment: true,
}
const conclusion = "The lower limit was a mistake. The web gateway has to accept uploads of up to 50 MB."
const processing = { state: "pending" as const, attempts: 0, lastFailure: null, nextAttemptAt: at(30), canRetry: false, beliefs: [], sources: [] }
const resolvedTicket = {
  ...openTicket,
  finding: resolvedFinding,
  resolution: { resolver: person("alex"), conclusion, resolvedAt: at(30), processing: { ...processing, state: "admitted" as const, attempts: 1, nextAttemptAt: null, beliefs: [{ ref: refOf(answer), displayId: displayId("B", answer.id), belief: answer }], sources: [{ source_id: answerSource.id }] } },
  canComment: false,
}

const page = <T>(items: T[]) => ({ items, total: items.length, limit: 50, offset: 0 })
const judgmentSummary = { operationId: judgmentId, displayId: displayId("J", judgmentId), actor: skeptic, recordedAt: at(14), seeds: 1, aligned: 0, unresolved: 0, inferences: 1, ticketIds: ["ticket-1"], headline: observed.claim }
const alignedId = "investigate-7-1"
const alignedJudgment = { ...judgmentSummary, operationId: alignedId, displayId: displayId("J", alignedId), actor: { kind: "investigator" as const, id: "investigator" }, recordedAt: at(50), aligned: 1, inferences: 0, ticketIds: [], headline: "The mobile gateway accepts request bodies of up to 50 MB." }
const tokens = (known: number, unknownCalls = 0) => ({ known, unknownCalls })
const usage = [{ model: "deepseek/deepseek-flash", purpose: "judgment" as const, calls: 2, failed: 0, inputTokens: tokens(9120), cachedInputTokens: tokens(4096), outputTokens: tokens(830, 1), totalTokens: tokens(9950, 1) }]

const processed = { state: "admitted" as const, attempts: 1, failure: null, settledAt: at(11), canRetry: false }
const counts = { pending: 0, admitted: 1, empty: 0, failed: 0 }
const repository = {
  repository: "acme/gateway",
  branch: "main",
  enabled: true,
  access: { status: "authorized" as const, checkedAt: at(9) },
  collectFrom: at(0),
  lastSyncedAt: at(10),
  isSyncing: false,
  nextSyncAt: at(15),
  pausedUntil: null,
  failure: null,
  pullRequests: counts,
  backfill: null,
}
const repositoryPath = { owner: "acme", name: "gateway" }
const pullRequest = { repository: "acme/gateway", number: 412, title: "Set a request limit in the gateway", url: "https://github.com/acme/gateway/pull/412", headRevision: "9f1c2d3", mergedAt: at(8), foundAt: at(10), processing: processed, beliefCount: 1 }
const linkedFindings = [{ ticketId: "ticket-1", displayId: openFinding.displayId, question, isResolved: false }]
const text = "# Upload rules\n\nEvery client accepts uploads of up to 50 MB.\n"
const content = { format: "markdown" as const, contentHash: ruleSource.content_hash, lines: 3, bytes: 61, coverage: ruleSource.coverage }
const version = { ...content, document: "upload-rules.md", version: 1, addedAt: at(0), processing: { ...processed, settledAt: at(1) }, beliefCount: 1, maintenance: null }
const document = { name: "upload-rules.md", guidance: false, addedAt: at(0), versions: [version] }

const filters = { delivery: "notify" as const }

export const EXAMPLES: Examples = {
  ...MEMBER_EXAMPLES,
  ...SETUP_EXAMPLES,
  ...STATUS_EXAMPLES,
  getSession: {
    response: {
      mode: "fixture",
      modeNote: "Invented examples. No model or service produced them.",
      workspace: { id: "default", name: "BeliefLoop" },
      authentication: "simulated",
      member: MEMBERS[0]!,
      permissions: ["participate", "manage_workspace", "manage_sources", "manage_members"],
      expiresAt: null,
      setupCompletedAt: at(0),
      onboardedAt: null,
      features: { switchWorkspace: false, signOut: true, push: false },
      pollSeconds: 10,
      serverTime: at(29),
    },
  },
  listFindings: { query: {}, response: page([openFinding, ordinary]) },
  countFindings: { query: filters, response: { total: 1, unread: 1, priority: 1, priorityUnread: 1, open: 1, resolved: 0, difference: 1, openQuestion: 0 } },
  markFindings: { body: { ticketIds: ["ticket-1"], read: true }, response: { marked: ["ticket-1"] } },
  getTicket: { params: { ticketId: "ticket-1" }, response: openTicket },
  addComment: { params: { ticketId: "ticket-1" }, body: { text: comment.text, mentions: ["alex"], references: [refOf(observed)] }, response: openTicket },
  resolveTicket: {
    params: { ticketId: "ticket-1" },
    body: { conclusion },
    response: { ...resolvedTicket, finding: { ...resolvedFinding, processing: "pending" }, resolution: { ...resolvedTicket.resolution, processing } },
  },
  retryResolution: { params: { ticketId: "ticket-1" }, body: {}, response: resolvedTicket },

  listBeliefs: {
    query: { state: "active" },
    response: {
      ...page([inferred, observed, rule].map(summaryOf)),
      counts: { active: { observed: 1, asserted: 1, inferred: 1 }, retired: { observed: 0, asserted: 0, inferred: 0 } },
    },
  },
  getBelief: {
    params: { beliefKey: "belief-gateway@1" },
    response: {
      belief: observed,
      displayId: displayId("B", observed.id),
      isCurrent: true,
      head: refOf(observed),
      revisions: [{ belief: observed, origin: { operationId: "pull-acme-gateway-412", actor: provider, at: at(11), ticketId: null } }],
      replacedBy: null,
      replaces: [],
      premises: [],
      sources: [citedSource(pullSource, "L8-L9")],
      citedBy: [summaryOf(inferred)],
      findings: [openFinding],
    },
  },
  getSource: { params: { sourceId: ruleSource.id }, response: { source: ruleSource, displayId: displayId("S", ruleSource.id), lineCount: 3, citedBy: [{ ref: { source_id: ruleSource.id, locator: "L3" }, belief: summaryOf(rule) }], findings: [openFinding] } },
  getSourceFragment: {
    params: { sourceId: ruleSource.id },
    query: { locator: "L3" },
    response: {
      ref: { source_id: ruleSource.id, locator: "L3" },
      source: ruleSource,
      lineCount: 3,
      lines: text.trimEnd().split("\n").map((line, index) => ({ number: index + 1, text: line, isCited: index === 2 })),
      isComplete: true,
    },
  },
  listJudgments: { query: {}, response: page([alignedJudgment, judgmentSummary]) },
  getJudgment: {
    params: { operationId: judgmentId },
    response: {
      summary: judgmentSummary,
      causes: ["pull-acme-gateway-412"],
      results: [
        {
          seed: refOf(observed),
          belief: summaryOf(observed),
          status: "covered",
          assessment: null,
          reason: null,
          premises: [],
          sources: [],
          outputs: [
            { type: "inferred", belief: summaryOf(inferred), claim: inferred.claim, premises: [refOf(rule), refOf(observed)], sources: [], reason: inferred.basis.reason },
            { type: "review", ticketId: "ticket-1", question, classification: "difference", delivery: "notify", premises: [refOf(rule), refOf(observed)], sources: [], reason: openTicket.reason },
          ],
        },
      ],
      runs: [
        {
          runId: "run-7",
          actor: skeptic,
          startedAt: at(12),
          endedAt: at(14),
          status: "completed",
          failure: null,
          projections: [{ projection: "hybrid", checkpoint: 2, status: "ready" }],
          searches: [{ operation: "search", query: "upload size limit", hits: [refOf(rule), refOf(observed)], contributions: [{ projection: "hybrid", status: "ready", checkpoint: 2, limitations: [] }] }],
          evidence: [
            { record: { belief: refOf(rule) }, stage: "adopted", seeds: [refOf(observed)] },
            { record: { source: { source_id: ruleSource.id, locator: "L3" } }, stage: "opened", seeds: "unknown" },
          ],
          usage,
        },
      ],
      recordedBy: "run-7",
      beliefs: [observed, rule, inferred].map(record => ({ ref: refOf(record), belief: summaryOf(record) })),
      sources: [citedSource(ruleSource, "L3")],
    },
  },
  getTicketTrace: {
    params: { ticketId: "ticket-1" },
    response: {
      ticketId: "ticket-1",
      roots: [refOf(inferred), refOf(rule), refOf(observed)],
      nodes: [inferred, rule, observed].map(record => ({ ref: refOf(record), belief: summaryOf(record), premises: record.basis.premise_refs, sources: record.basis.source_refs })),
      sources: [citedSource(ruleSource, "L3"), citedSource(pullSource, "L8-L9")],
      proposal: { operationId: judgmentId, runId: "run-7", actor: skeptic },
      review: { runId: "run-9", actor: skeptic, at: at(26), reason: "Both records are current, and nothing explains the lower limit." },
      reuse: [{ belief: refOf(answer), judgment: { runId: "run-12", sequence: 14 }, operationId: alignedId, resultIndex: 0, ticketId: null, headline: alignedJudgment.headline, judgmentDisplayId: alignedJudgment.displayId, recordedAt: at(50), assessment: "aligned" }],
      usage,
      missing: [],
    },
  },
  listActivity: {
    query: {},
    response: {
      ...page([
        { id: `investigation:${alignedId}`, type: "investigation" as const, at: at(50), actor: alignedJudgment.actor, headline: alignedJudgment.headline, outcome: "aligned", judgmentId: alignedId, ticketIds: [], beliefs: [], intake: null },
        { id: "feedback:ticket-1", type: "feedback" as const, at: at(30), actor: person("alex"), headline: conclusion, outcome: "admitted", judgmentId: null, ticketIds: ["ticket-1"], beliefs: [refOf(answer)], intake: null },
        { id: "publication:ticket-1", type: "publication" as const, at: at(26), actor: skeptic, headline: question, outcome: "published", judgmentId, ticketIds: ["ticket-1"], beliefs: [], intake: null },
        { id: "intake:pull-request/acme/gateway/412", type: "intake" as const, at: at(11), actor: provider, headline: pullRequest.title, outcome: "admitted", judgmentId: null, ticketIds: [], beliefs: [refOf(observed)], intake: { repository: "acme/gateway", number: 412 } },
      ]),
      counts: { investigation: 1, publication: 1, intake: 1, feedback: 1, maintenance: 0 },
    },
  },
  search: {
    query: { q: "upload" },
    response: { findings: { items: [openFinding], total: 1 }, beliefs: { items: [summaryOf(rule), summaryOf(observed)], total: 2 }, judgments: { items: [judgmentSummary], total: 1 }, topics: { items: [topicSummary], total: 1 } },
  },

  listTopics: { query: {}, response: page([topicSummary]) },
  getTopic: { params: { topicId: topic.id }, response: topicSummary },
  pinTopic: { params: { topicId: topic.id }, body: { pinned: true }, response: topicSummary },

  getIntakeCapabilities: {
    response: {
      github: { branch: "main", mergedPullRequests: true, scheduledSync: true, manualSync: true, backfill: true, retry: true, openPullRequests: false, draftPullRequests: false, otherBranches: false, relevanceFilter: false, webhooks: false, syncEverySeconds: 300, hasToken: false },
      documents: {
        formats: [
          { format: "markdown", mediaType: "text/markdown", extensions: [".md", ".markdown"] },
          { format: "text", mediaType: "text/plain", extensions: [".txt"] },
        ],
        encoding: "UTF-8",
        maxBytes: 262144,
        maxBeliefsPerVersion: 40,
        locators: "lines",
      },
    },
  },
  listRepositories: { response: { repositories: [repository] } },
  addRepository: { body: { repository: "acme/gateway" }, response: repository },
  getRepository: { params: repositoryPath, response: repository },
  setRepository: { params: repositoryPath, body: { enabled: false }, response: { ...repository, enabled: false, nextSyncAt: null } },
  checkRepository: { params: repositoryPath, body: {}, response: repository },
  syncRepository: { params: repositoryPath, body: {}, response: repository },
  backfillRepository: { params: repositoryPath, body: { since: at(0) }, response: { ...repository, backfill: { since: at(0), startedAt: at(12), reachedBackTo: null, finishedAt: null, pullRequests: counts } } },
  listPullRequests: { params: repositoryPath, query: {}, response: page([pullRequest]) },
  getPullRequest: {
    params: { ...repositoryPath, number: 412 },
    response: { pullRequest, admitted: { operationId: "pull-acme-gateway-412", sources: [{ source_id: pullSource.id }], beliefs: [{ ref: refOf(observed), claim: observed.claim, kind: "observed", locators: ["L8-L9"], isActive: true }], linkedFindings } },
  },
  retryPullRequest: { params: { ...repositoryPath, number: 412 }, body: {}, response: { ...pullRequest, processing: { state: "pending", attempts: 0, failure: null, settledAt: null, canRetry: false }, beliefCount: 0 } },

  listDocuments: { response: { documents: [document] } },
  previewDocument: { body: { name: "upload-rules.md", content: { text } }, response: { name: "upload-rules.md", ...content, text, omissions: [] } },
  addDocument: { body: { name: "upload-rules.md", content: { text } }, response: document },
  getDocument: { params: { document: "upload-rules.md" }, response: document },
  setDocument: { params: { document: "upload-rules.md" }, body: { guidance: true }, response: { ...document, guidance: true, versions: [{ ...version, maintenance: "pending" }] } },
  addDocumentVersion: {
    params: { document: "upload-rules.md" },
    body: { content: { text: text.replace("50", "100") } },
    response: { ...document, versions: [{ ...version, version: 2, contentHash: hash("d"), addedAt: at(40), processing: { state: "pending", attempts: 0, failure: null, settledAt: null, canRetry: false }, beliefCount: 0 }, version] },
  },
  getDocumentVersion: {
    params: { document: "upload-rules.md", version: 1 },
    response: { version, text, admitted: { operationId: "document-upload-rules-1", sources: [{ source_id: ruleSource.id }], beliefs: [{ ref: refOf(rule), claim: rule.claim, kind: "asserted", locators: ["L3"], isActive: true }], linkedFindings } },
  },
  retryDocumentVersion: { params: { document: "upload-rules.md", version: 1 }, body: {}, response: version },
}

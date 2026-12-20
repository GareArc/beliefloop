import {
  ActorKind,
  type AuthorizationContext,
  type Belief,
  type BeliefDraft,
  BeliefKind,
  BeliefState,
  type Commit,
  Confidence,
  type InvocationContext,
  type MutationBatch,
  MutationType,
  type PreparedSource,
  type Review,
  ReviewDelivery,
  ReviewState,
  type Source,
} from "../../contracts"
import { contentHash } from "../doubles/cognitive-core"

const NOW = "2026-01-05T09:00:00.000Z"
export const LABEL = "demo-team"

const actor = (kind: ActorKind) => ({ kind, id: `${kind}-1` })

export function authorization(kind: ActorKind, overrides: Partial<AuthorizationContext> = {}): AuthorizationContext {
  return { workspaceId: "demo", actor: actor(kind), accessLabels: [LABEL], ...overrides }
}

export function prepared(id: string, text: string, overrides: Partial<Source> = {}): PreparedSource {
  const bytes = new TextEncoder().encode(text)
  const source = {
    id,
    media_type: "text/plain",
    content_hash: contentHash(bytes),
    captured_at: NOW,
    origin: { location: `example/${id}` },
    coverage: "The complete file",
    access_labels: [LABEL],
    ...overrides,
  }
  return { source, bytes }
}

export function draft(overrides: Partial<BeliefDraft> = {}): BeliefDraft {
  return {
    subject: "Community publishing",
    aspect: "Default visibility",
    claim: "Publications are public unless the caller chooses otherwise",
    scope: "createPublication at ce-4a1f. Other entry points are unknown.",
    kind: BeliefKind.Observed,
    state: BeliefState.Held,
    confidence: Confidence.High,
    basis: { source_refs: [{ source_id: "S-1" }], premise_refs: [], reason: "The fallback value is `public`" },
    ...overrides,
  }
}

export function belief(overrides: Partial<Belief> = {}): Belief {
  return { id: "B-1", revision: 1, ...draft(), recorded_at: NOW, ...overrides }
}

export function batch(overrides: Partial<MutationBatch> = {}): MutationBatch {
  return {
    operation_id: "op-1",
    actor: actor(ActorKind.Provider),
    root_id: "signal-1",
    cause_id: "signal-1",
    sources: [prepared("S-1", "visibility: public\n")],
    mutations: [{ type: MutationType.Create, draft: draft() }],
    ...overrides,
  }
}

export const commit: Commit = {
  operation_id: "op-1",
  watermark: 1,
  actor: actor(ActorKind.Provider),
  root_id: "signal-1",
  cause_id: "signal-1",
  changes: [{ before: null, after: { belief_id: "B-1", revision: 1 } }],
}

export const invocation: InvocationContext = {
  taskId: "task-1",
  rootId: "signal-1",
  causeId: "op-1",
  causes: ["op-1"],
  authorization: authorization(ActorKind.Investigator),
  budget: { maxTokens: 5000, maxModelCalls: 7, timeoutMs: 60_000 },
}

export const review: Review = {
  id: "R-1",
  operationId: "op-1",
  reviewIndex: 0,
  judgment: { runId: "run-1", sequence: 4 },
  target: { belief_id: "B-1", revision: 1 },
  accessLabels: [LABEL],
  question: "Is the difference intended?",
  reason: "The two editions choose different defaults",
  delivery: ReviewDelivery.Board,
  state: ReviewState.Open,
  replies: [],
  createdAt: NOW,
}

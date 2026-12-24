import { describe, expect, test } from "bun:test"
import { z } from "zod"
import * as contracts from "../../contracts"
import { batch, belief, commit, draft, invocation, prepared, review } from "./examples"

const { MutationType } = contracts
const ref = { belief_id: "B-1", revision: 1 }
const trace = { runId: "run-1", sequence: 0 }
const usage = { inputTokens: 10, cachedInputTokens: 4, outputTokens: 5, reasoningTokens: null, totalTokens: 15 }
const retire = { type: MutationType.Retire, target: ref, reason: "Superseded by B-2" }
const basis = draft().basis
const inferred = { type: "inferred", draft: draft({ kind: "inferred" }), reads: [trace] }
const intent = { target: { outputIndex: 0 }, question: "Is this intended?", reason: "Defaults differ", delivery: "board" }
const question = { type: "review", intent, reads: [] }
const aboutRef = { type: "review", intent: { ...intent, target: { ref } }, basis, reads: [trace] }
const covered = (...outputs: object[]) => ({ seed: ref, status: "covered", outputs })
const decided = { ...covered(), basis, reads: [trace] }
const unresolved = { seed: ref, status: "unresolved", reason: "Out of budget", outputs: [] }
const record = { operationId: "op-1", results: [covered(inferred, question)] }
const asksOnly = { operationId: "op-1", results: [covered(aboutRef)] }
const BOUND = "a question must cite its own basis or target an inference of the same seed"
const OWN_COMMIT = "must be the commit of this judgment"
const contribution = {
  projection: "terms",
  checkpoint: 3,
  status: "ready",
  coverage: "All heads",
  limitations: [],
  hits: [ref],
}
const signal = {
  submissionId: "reply-1",
  author: { kind: "human", id: "ana" },
  turns: [{ speaker: { kind: "human", id: "ana" }, text: "It is intended." }],
}
const asked = { speaker: { kind: "investigator", id: "investigator" }, text: "Is the default intended?" }

type Case = {
  schema: z.ZodType
  valid: Record<string, unknown>
  // Each malformed value is paired with text its error must contain, so it cannot pass by failing elsewhere.
  malformed: Record<string, [value: unknown, error: string]>
}

const cases: Record<string, Case> = {
  Timestamp: {
    schema: contracts.Timestamp,
    valid: { "UTC milliseconds": "2026-01-05T09:00:00.000Z" },
    malformed: {
      "other precision": ["2026-01-05T09:00:00Z", "ISO datetime"],
      "local offset": ["2026-01-05T09:00:00.000+08:00", "ISO datetime"],
    },
  },
  Source: {
    schema: contracts.Source,
    valid: { text: prepared("S-1", "a").source, image: { ...prepared("S-1", "a").source, media_type: "image/png" } },
    malformed: {
      "unprefixed hash": [{ ...prepared("S-1", "a").source, content_hash: "ab12" }, "content_hash"],
      "missing coverage": [{ ...prepared("S-1", "a").source, coverage: " " }, "coverage"],
      "storage path": [{ ...prepared("S-1", "a").source, bucket: "raw" }, "bucket"],
    },
  },
  SourceRef: {
    schema: contracts.SourceRef,
    valid: { "whole capture": { source_id: "S-1" }, lines: { source_id: "S-1", locator: "L2-L4" } },
    malformed: {
      "free text locator": [{ source_id: "S-1", locator: "near the top" }, "L<line>"],
      "line zero": [{ source_id: "S-1", locator: "L0" }, "L<line>"],
      "reversed range": [{ source_id: "S-1", locator: "L4-L2" }, "end before it starts"],
    },
  },
  BeliefDraft: {
    schema: contracts.BeliefDraft,
    valid: {
      observed: draft(),
      asserted: draft({ kind: "asserted" }),
      "inferred from premises": draft({ kind: "inferred", basis: { ...basis, source_refs: [], premise_refs: [ref] } }),
    },
    malformed: {
      "unknown kind": [{ ...draft(), kind: "risk" }, "kind"],
      "unknown state": [{ ...draft(), state: "archived" }, "state"],
      "retired state": [{ ...draft(), state: "retired" }, "state"],
      "numeric confidence": [{ ...draft(), confidence: 0.8 }, "confidence"],
      "blank claim": [{ ...draft(), claim: "  " }, "claim"],
      "missing scope": [{ ...draft(), scope: undefined }, "scope"],
      "assigned ID": [{ ...draft(), id: "B-9" }, "id"],
      "empty basis": [
        { ...draft(), kind: "inferred", basis: { ...basis, source_refs: [] } },
        "must cite a source or a premise",
      ],
      "basis without a reason": [{ ...draft(), basis: { ...basis, reason: "" } }, "reason"],
      "observation without a source": [
        { ...draft(), basis: { ...basis, source_refs: [], premise_refs: [ref] } },
        "must cite a source directly",
      ],
    },
  },
  Belief: {
    schema: contracts.Belief,
    valid: {
      active: belief(),
      retired: belief({ revision: 2, state: "retired", retirement_reason: "Superseded" }),
      replaced: belief({ revision: 2, state: "retired", retirement_reason: "Superseded", replaced_by: { belief_id: "B-2", revision: 1 } }),
    },
    malformed: {
      "revision zero": [belief({ revision: 0 }), "revision"],
      "fractional revision": [belief({ revision: 1.5 }), "revision"],
      "retired without a reason": [belief({ state: "retired" }), "exactly when the Belief is retired"],
      "reason without retirement": [belief({ retirement_reason: "Old" }), "exactly when the Belief is retired"],
      "active and replaced": [belief({ replaced_by: { belief_id: "B-2", revision: 1 } }), "only a retired Belief can be replaced"],
      "replaced by itself": [
        belief({ revision: 2, state: "retired", retirement_reason: "Superseded", replaced_by: ref }),
        "only by another one",
      ],
      "an old state word": [{ ...belief(), state: "held" }, "state"],
      "premise on itself": [belief({ basis: { ...basis, premise_refs: [ref] } }), "must not rest on itself"],
    },
  },
  MutationBatch: {
    schema: contracts.MutationBatch,
    valid: {
      admission: batch(),
      "create and retire": batch({
        sources: undefined,
        mutations: [
          { type: "create", draft: draft() },
          { type: "retire", target: { belief_id: "B-2", revision: 3 }, reason: "Too wide", replacement: { mutationIndex: 0 } },
          { type: "retire", target: { belief_id: "B-3", revision: 1 }, reason: "Says the same", replacement: { ref } },
        ],
      }),
    },
    malformed: {
      "no mutations": [batch({ sources: [], mutations: [] }), "must contain a mutation"],
      "unknown mutation": [{ ...batch(), mutations: [{ type: "delete", target: ref }] }, "type"],
      "retire without a reason": [{ ...batch(), mutations: [{ ...retire, reason: "" }] }, "reason"],
      revise: [{ ...batch(), mutations: [{ type: "revise", target: ref, draft: draft() }] }, "type"],
      "an old state word": [{ ...batch(), mutations: [{ type: "create", draft: { ...draft(), state: "open" } }] }, "state"],
      "two retirements of one Belief": [
        batch({ sources: undefined, mutations: [retire, { ...retire, target: { ...ref, revision: 2 } }] as never }),
        "same Belief twice",
      ],
      "a replacement that it retires too": [
        batch({ sources: undefined, mutations: [retire, { ...retire, target: { belief_id: "B-2", revision: 1 }, replacement: { ref } }] as never }),
        "a replacement must be",
      ],
      "a replacement that nothing creates": [
        batch({ sources: undefined, mutations: [{ ...retire, replacement: { mutationIndex: 0 } }] as never }),
        "a replacement must be",
      ],
      "repeated snapshot": [
        batch({ sources: [prepared("S-1", "a"), prepared("S-1", "b")] }),
        "must not repeat a snapshot ID",
      ],
      "uncited capture": [
        batch({ sources: [prepared("S-1", "a"), prepared("S-2", "b")] }),
        "must not carry a capture that no draft cites",
      ],
    },
  },
  Commit: {
    schema: contracts.Commit,
    valid: { create: commit, retire: { ...commit, changes: [{ before: ref, after: { ...ref, revision: 2 } }] } },
    malformed: {
      "watermark zero": [{ ...commit, watermark: 0 }, "watermark"],
      "skipped revision": [
        { ...commit, changes: [{ before: ref, after: { ...ref, revision: 3 } }] },
        "advance one Belief by one revision",
      ],
      "changed identity": [
        { ...commit, changes: [{ before: ref, after: { belief_id: "B-2", revision: 2 } }] },
        "advance one Belief by one revision",
      ],
    },
  },
  MutationResult: {
    schema: contracts.MutationResult,
    valid: {
      committed: { status: "committed", commit },
      conflict: { status: "conflict", conflicts: [{ target: ref, head: { ...ref, revision: 2 } }] },
      mismatch: { status: "idempotency_mismatch", operation_id: "op-1" },
    },
    malformed: {
      "conflict without heads": [{ status: "conflict", conflicts: [] }, "conflicts"],
      "unknown status": [{ status: "skipped" }, "status"],
    },
  },
  PreparedIngestion: {
    schema: contracts.PreparedIngestion,
    valid: {
      "one draft": { sources: [prepared("S-1", "a")], drafts: [draft()] },
      "no drafts": { sources: [prepared("S-1", "a")], drafts: [] },
    },
    malformed: {
      "uncited capture": [
        { sources: [prepared("S-1", "a"), prepared("S-2", "b")], drafts: [draft()] },
        "must not carry a capture that no draft cites",
      ],
      "bytes as text": [{ sources: [{ ...prepared("S-1", "a"), bytes: "a" }], drafts: [draft()] }, "bytes"],
    },
  },
  AdmissionResult: {
    schema: contracts.AdmissionResult,
    valid: {
      admitted: { status: "admitted", commit, sources: [{ source_id: "S-1" }] },
      empty: { status: "empty" },
      rejected: { status: "rejected", rejection: { status: "forbidden", reason: "provider cannot create inferred Beliefs" } },
      failed: { status: "failed", failure: { code: "refused", message: "Model refused", retryable: false } },
    },
    malformed: {
      "empty with a commit": [{ status: "empty", commit }, "commit"],
      "committed as a rejection": [{ status: "rejected", rejection: { status: "committed", commit } }, "rejection"],
    },
  },
  SearchQuery: {
    schema: contracts.SearchQuery,
    valid: { minimal: { text: "default visibility" } },
    malformed: {
      "unbounded limit": [{ text: "a", limit: 10_000 }, "limit"],
      "limit above fifty": [{ text: "a", limit: 51 }, "limit"],
    },
  },
  SearchResult: {
    schema: contracts.SearchResult,
    valid: {
      "one hit": { hits: [ref], contributions: [contribution] },
      "nothing ready": { hits: [], contributions: [{ ...contribution, status: "not_ready", hits: [] }] },
    },
    malformed: {
      "repeated hit": [{ hits: [ref, ref], contributions: [contribution] }, "must not repeat a reference"],
      "unexplained hit": [{ hits: [ref], contributions: [] }, "must come from a contribution"],
      "unknown readiness": [{ hits: [], contributions: [{ ...contribution, status: "stale" }] }, "status"],
    },
  },
  InvocationContext: {
    schema: contracts.InvocationContext,
    valid: {
      complete: invocation,
      "nothing left to spend": { ...invocation, budget: { maxTokens: 0, maxModelCalls: 0, timeoutMs: 1000 } },
    },
    malformed: {
      "negative budget": [{ ...invocation, budget: { ...invocation.budget, maxTokens: -1 } }, "maxTokens"],
      "no deadline": [{ ...invocation, budget: { ...invocation.budget, timeoutMs: undefined } }, "timeoutMs"],
      "unknown actor": [{ ...invocation, actor: { kind: "admin", id: "a" } }, "kind"],
      "stored root": [{ ...invocation, rootId: "signal-1" }, "rootId"],
    },
  },
  CognitiveWorkUnit: {
    schema: contracts.CognitiveWorkUnit,
    valid: { "one seed": { seeds: [ref], minWatermark: 1 } },
    malformed: {
      "no seeds": [{ seeds: [], minWatermark: 1 }, "must contain a seed"],
      "repeated seed": [{ seeds: [ref, ref], minWatermark: 1 }, "must not repeat a seed"],
    },
  },
  ModelUsage: {
    schema: contracts.ModelUsage,
    valid: { partial: usage },
    malformed: {
      "wrong total": [{ ...usage, totalTokens: 16 }, "must equal input plus output"],
      "cache above input": [{ ...usage, cachedInputTokens: 11 }, "must not exceed input"],
      "reasoning above output": [{ ...usage, reasoningTokens: 6 }, "must not exceed output"],
    },
  },
  RunUsage: {
    schema: contracts.RunUsage,
    valid: { unknown: { runId: "run-1", model: "vendor/model", calls: 2, usage: null } },
    malformed: {
      "cost of unknown usage": [
        { runId: "run-1", model: "vendor/model", calls: 2, usage: null, estimatedCost: 0.1 },
        "must be omitted when usage is unknown",
      ],
    },
  },
  ModelAttempt: {
    schema: contracts.ModelAttempt,
    valid: {
      "a stated purpose": { model: "vendor/model", profile: "standard", attempt: 2, purpose: "planning" },
      "no stated purpose": { model: "vendor/model", profile: "standard", attempt: 1, purpose: null },
    },
    malformed: {
      "attempt zero": [{ model: "vendor/model", profile: "standard", attempt: 0, purpose: null }, "attempt"],
      "a purpose left out": [{ model: "vendor/model", profile: "standard", attempt: 1 }, "purpose"],
      "an unknown purpose": [{ model: "vendor/model", profile: "standard", attempt: 1, purpose: "thinking" }, "purpose"],
    },
  },
  ModelCharge: {
    schema: contracts.ModelCharge,
    valid: { priced: { model: "vendor/model", usage, estimatedCost: 0.001 } },
    malformed: {
      "cost of unknown usage": [
        { model: "vendor/model", usage: null, estimatedCost: 0.1 },
        "must be omitted when usage is unknown",
      ],
    },
  },
  "run.ended": {
    schema: contracts.TRACE_EVENT_DATA["run.ended"],
    valid: {
      completed: { status: "completed", failure: null },
      failed: { status: "failed", failure: { code: "unavailable", message: "Connection lost", retryable: true } },
    },
    malformed: {
      "failure without a cause": [{ status: "failed", failure: null }, "exactly when the run did not complete"],
    },
  },
  SeedResult: {
    schema: contracts.SeedResult,
    valid: {
      "no finding": covered(),
      "an inference with a question about it": covered(inferred, question),
      "a question before its inference": covered({ ...question, intent: { ...intent, target: { outputIndex: 1 } } }, inferred),
      "a question about an existing Belief": covered(aboutRef),
      "a question that adds its own basis": covered(inferred, { ...question, basis }),
      "no finding, with the evidence for it": decided,
      unresolved,
    },
    malformed: {
      "an unresolved seed with an output": [{ ...unresolved, outputs: [inferred] }, "an unresolved seed cannot have outputs"],
      "an unresolved seed with a basis": [{ ...unresolved, basis, reads: [trace] }, "basis"],
      "a decision without its reads": [{ ...decided, reads: undefined }, "together"],
      "a decision without its basis": [{ ...decided, basis: undefined }, "together"],
      "a decision that cites nothing": [{ ...decided, basis: { ...basis, source_refs: [] } }, "must cite a source or a premise"],
      "a decision without a rationale": [{ ...decided, basis: { ...basis, reason: "" } }, "reason"],
      "an output beside evidence for the whole result": [{ ...decided, outputs: [inferred] }, "outputs carry their own evidence"],
      "an unresolved seed without a reason": [{ ...unresolved, reason: undefined }, "reason"],
      "an observation as an output": [covered({ ...inferred, draft: draft() }), "must be an inferred Belief"],
      "an index out of range": [covered(inferred, { ...question, intent: { ...intent, target: { outputIndex: 2 } } }), BOUND],
      "a question about a question": [covered(aboutRef, question), BOUND],
      "a question about an existing Belief without a basis": [covered({ ...aboutRef, basis: undefined }), BOUND],
      "a question with an empty basis": [
        covered({ ...aboutRef, basis: { ...basis, source_refs: [] } }),
        "must cite a source or a premise",
      ],
      "a negative index": [covered(inferred, { ...question, intent: { ...intent, target: { outputIndex: -1 } } }), "target"],
      "both targets": [covered(inferred, { ...question, intent: { ...intent, target: { outputIndex: 0, ref } } }), "target"],
      "no target": [covered({ ...question, intent: { ...intent, target: {} } }), "target"],
      "a blank question": [covered(inferred, { ...question, intent: { ...intent, question: "" } }), "question"],
      "an unknown delivery": [covered(inferred, { ...question, intent: { ...intent, delivery: "email" } }), "delivery"],
    },
  },
  JudgmentRecord: {
    schema: contracts.JudgmentRecord,
    valid: { complete: record, "nothing found and nothing settled": { operationId: "op-1", results: [covered(), { ...unresolved, seed: { ...ref, revision: 2 } }] } },
    malformed: {
      "no results": [{ ...record, results: [] }, "must answer a seed"],
      "a seed answered twice": [{ ...record, results: [covered(), unresolved] }, "must not answer a seed twice"],
      "outputs outside a result": [{ ...record, outputs: [] }, "outputs"],
      "a stored work unit": [{ ...record, unit: { seeds: [ref], minWatermark: 1 } }, "unit"],
    },
  },
  RecordedMaintenance: {
    schema: contracts.RecordedMaintenance,
    valid: { retirement: { operationId: "op-1", changes: [{ mutation: retire, reads: [trace] }] } },
    malformed: { "no changes": [{ operationId: "op-1", changes: [] }, "changes"] },
  },
  Review: {
    schema: contracts.Review,
    valid: {
      open: review,
      "open with an uncertain reply": {
        ...review,
        replies: [{ submissionId: "reply-1", author: signal.author, turns: [{ speaker: signal.author, text: "Not sure." }], admitted: null }],
      },
    },
    malformed: {
      "answered without a claim": [{ ...review, state: "answered" }, "needs a reply that was admitted"],
      "resolved without a claim": [{ ...review, state: "resolved" }, "needs a reply that was admitted"],
      "unknown state": [{ ...review, state: "closed" }, "state"],
    },
  },
  ReviewPublication: {
    schema: contracts.ReviewPublication,
    valid: {
      committed: { judgment: trace, record, commit },
      "existing Beliefs": { judgment: trace, record: asksOnly, commit: null },
    },
    malformed: {
      "inferences without their commit": [{ judgment: trace, record, commit: null }, OWN_COMMIT],
      "commit without inferences": [{ judgment: trace, record: asksOnly, commit }, OWN_COMMIT],
      "commit of another operation": [{ judgment: trace, record: { ...record, operationId: "op-2" }, commit }, OWN_COMMIT],
      "commit of fewer inferences": [
        { judgment: trace, record: { ...record, results: [covered(inferred, inferred)] }, commit },
        OWN_COMMIT,
      ],
    },
  },
  HumanSignal: {
    schema: contracts.HumanSignal,
    valid: {
      teach: signal,
      "teach as a conversation": { ...signal, turns: [asked, ...signal.turns] },
      answer: { ...signal, turns: [asked, ...signal.turns], reviewId: "R-1", target: ref },
      "JSON in a turn is text": { ...signal, turns: [{ speaker: signal.author, text: '{"format":"x","turns":[]}' }] },
    },
    malformed: {
      "content instead of turns": [{ submissionId: "reply-1", author: signal.author, content: "It is intended." }, "turns"],
      "no turns": [{ ...signal, turns: [] }, "turns"],
      "a blank turn": [{ ...signal, turns: [{ speaker: signal.author, text: " " }] }, "must not be blank"],
      "final turn by someone else": [{ ...signal, turns: [...signal.turns, asked] }, "the final turn must be the author's"],
      "answer without its question": [
        { ...signal, reviewId: "R-1", target: ref },
        "must carry the question it answers",
      ],
      "answer without a target": [{ ...signal, reviewId: "R-1" }, "exact revision its Review targets"],
      "answer from a role": [{ ...signal, author: { kind: "investigator", id: "i" } }, "must be a person or an agent"],
    },
  },
  TraceEvent: {
    schema: contracts.TraceEvent,
    valid: {
      known: { ...trace, timestamp: review.createdAt, name: "run.ended", links: [], data: {} },
      "name from a later version": { ...trace, timestamp: review.createdAt, name: "run.paused", links: [], data: null },
    },
    malformed: {
      "negative sequence": [
        { ...trace, sequence: -1, timestamp: review.createdAt, name: "run.ended", links: [], data: {} },
        "sequence",
      ],
    },
  },
  TraceResolution: {
    schema: contracts.TraceResolution,
    valid: {
      "missing branch": {
        events: [],
        beliefs: [belief()],
        sources: [],
        commits: [commit],
        reviews: [review],
        unavailable: [{ source_id: "S-1" }],
      },
      "missing operation": {
        events: [],
        beliefs: [],
        sources: [],
        commits: [commit],
        reviews: [],
        unavailable: [{ operationId: "op-0" }],
      },
      "missing Ticket": { events: [], beliefs: [], sources: [], commits: [], reviews: [], tickets: [], reuse: [], unavailable: [{ ticketId: "T-0" }] },
      "reuse by a result without outputs": {
        ...{ events: [], beliefs: [], sources: [], commits: [], reviews: [], tickets: [], unavailable: [] },
        reuse: [{ belief: { belief_id: "B-1", revision: 1 }, judgment: { runId: "run-1", sequence: 3 }, operationId: "op-1", resultIndex: 0, outputIndex: null, ticketId: null }],
      },
    },
    malformed: {
      "silent gap": [{ events: [], beliefs: [], sources: [], commits: [], reviews: [] }, "unavailable"],
      "missing operation with a guess": [
        { events: [], beliefs: [], sources: [], commits: [], reviews: [], unavailable: [{ operationId: "op-0", reason: "lost" }] },
        "unavailable",
      ],
    },
  },
}

describe.each(Object.entries(cases))("%s", (_, { schema, valid, malformed }) => {
  test.each(Object.entries(valid))("accepts %s", (_, value) => {
    expect(schema.safeParse(value).error).toBeUndefined()
  })

  test.each(Object.entries(malformed))("rejects %s", (_, [value, expected]) => {
    expect(schema.safeParse(value).error?.message).toContain(expected)
  })
})

test.each(["BeliefDraft", "Judgment", "ReviewIntent", "SearchQuery", "BeliefRef", "SourceRef"] as const)(
  "derives a closed JSON Schema for %s",
  name => {
    const derived = z.toJSONSchema(contracts[name], { io: "input" })
    expect(derived).toMatchObject({ type: "object", additionalProperties: false })
    expect(contracts.JsonSchema.safeParse(derived).error).toBeUndefined()
  },
)

test("a search returns ten current Beliefs unless the caller asks for more", () => {
  expect(contracts.SearchQuery.parse({ text: "default" })).toEqual({ text: "default", limit: 10, include_retired: false })
  expect(contracts.SearchQuery.safeParse({ text: "default", limit: 50 }).success).toBe(true)
})

test("another try can help after these failures only", () => {
  const codes = Object.values(contracts.OperationErrorCode)
  const retryable = codes.filter(code => new contracts.OperationError(code, "Failed").toFailure().retryable)
  expect(retryable).toEqual(["already_decided", "unavailable", "timeout", "malformed_output", "truncated_output"])
})

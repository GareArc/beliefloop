import { describe, expect, test } from "bun:test"
import { z } from "zod"
import * as contracts from "../../contracts"
import { authorization, batch, belief, commit, draft, invocation, prepared, review } from "./examples"

const { MutationType } = contracts
const ref = { belief_id: "B-1", revision: 1 }
const trace = { runId: "run-1", sequence: 0 }
const usage = { inputTokens: 10, cachedInputTokens: 4, outputTokens: 5, reasoningTokens: null, totalTokens: 15 }
const create = { type: MutationType.Create, draft: draft() }
const retire = { type: MutationType.Retire, target: ref, reason: "Superseded by B-2" }
const intent = { target: { mutationIndex: 0 }, question: "Is this intended?", reason: "Defaults differ", delivery: "board" }
const record = {
  operationId: "op-1",
  mutations: [create],
  reviews: [intent],
  outputs: [{ mutationIndex: 0, reads: [trace], reason: "Both defaults were read" }],
}
const covered = { seed: ref, status: "covered", mutationIndexes: [0], reviewIndexes: [0], reason: "Defaults differ" }
const quiet = { ...covered, mutationIndexes: [], reviewIndexes: [] }
const unresolved = { ...quiet, status: "unresolved", reason: "Out of budget" }
const recorded = { unit: { seeds: [ref], minWatermark: 1 }, judgment: record, seeds: [covered], unknowns: [] }
const adopted = { source_refs: [], premise_refs: [ref] }
const aboutRef = { ...intent, target: { ref } }
const binding = { reads: [trace], reason: "Read together" }
const questions = {
  operationId: "op-1",
  mutations: [],
  reviews: [aboutRef, aboutRef],
  outputs: [0, 1].map(reviewIndex => ({ reviewIndex, ...binding, adopted })),
}
const tenSeeds = Array.from({ length: 10 }, (_, index) => ({ belief_id: `B-${index}`, revision: 1 }))
const answers = (seeds: object[]) => ({
  unit: { seeds: tenSeeds, minWatermark: 1 },
  judgment: { operationId: "op-1", mutations: [], reviews: [], outputs: [] },
  seeds,
  unknowns: [],
})
const answered = tenSeeds.map(seed => ({ ...quiet, seed }))
const ONCE = "must answer every requested seed revision exactly once"
const BOUND = "must bind each mutation and each question about an existing Belief exactly once"
const contribution = {
  projection: "terms",
  checkpoint: 3,
  status: "ready",
  coverage: "All heads",
  limitations: [],
  hits: [ref],
}
const signal = { submissionId: "reply-1", author: { kind: "human", id: "ana" }, content: "It is intended." }
const basis = draft().basis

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
      "no access label": [{ ...prepared("S-1", "a").source, access_labels: [] }, "must name an audience"],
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
    valid: { held: belief(), retired: belief({ revision: 2, state: "retired", retirement_reason: "Superseded" }) },
    malformed: {
      "revision zero": [belief({ revision: 0 }), "revision"],
      "fractional revision": [belief({ revision: 1.5 }), "revision"],
      "retired without a reason": [belief({ state: "retired" }), "exactly when the Belief is retired"],
      "reason without retirement": [belief({ retirement_reason: "Old" }), "exactly when the Belief is retired"],
      "premise on itself": [belief({ basis: { ...basis, premise_refs: [ref] } }), "must not rest on itself"],
    },
  },
  MutationBatch: {
    schema: contracts.MutationBatch,
    valid: {
      admission: batch(),
      "revise and retire": batch({
        sources: undefined,
        mutations: [
          { type: "revise", target: ref, draft: draft() },
          { type: "retire", target: { belief_id: "B-2", revision: 3 }, reason: "Merged into B-1" },
        ],
      }),
    },
    malformed: {
      "no mutations": [batch({ sources: [], mutations: [] }), "must contain a mutation"],
      "unknown mutation": [{ ...batch(), mutations: [{ type: "delete", target: ref }] }, "type"],
      "retire without a reason": [{ ...batch(), mutations: [{ ...retire, reason: "" }] }, "reason"],
      "two changes to one Belief": [
        batch({ sources: undefined, mutations: [retire, { type: "revise", target: ref, draft: draft() }] as never }),
        "same Belief twice",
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
    valid: { create: commit, revise: { ...commit, changes: [{ before: ref, after: { ...ref, revision: 2 } }] } },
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
      rejected: { status: "rejected", rejection: { status: "forbidden", reason: "Label is not granted" } },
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
      "lowered watermark": [{ text: "a", minWatermark: 0 }, "minWatermark"],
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
      "unknown actor": [
        { ...invocation, authorization: { ...authorization("dream"), actor: { kind: "admin", id: "a" } } },
        "kind",
      ],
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
      deferred: { status: "failed", failure: { code: "behind", message: "Index is at 99 of 100", retryable: true } },
    },
    malformed: {
      "failure without a cause": [{ status: "failed", failure: null }, "exactly when the run did not complete"],
    },
  },
  Judgment: {
    schema: contracts.Judgment,
    valid: {
      "nothing to do": { mutations: [], reviews: [] },
      "new inference with a question": { mutations: [create], reviews: [intent] },
      "question about an existing Belief": { mutations: [], reviews: [{ ...intent, target: { ref } }] },
    },
    malformed: {
      "index out of range": [{ mutations: [create], reviews: [{ ...intent, target: { mutationIndex: 1 } }] }, "reviews"],
      "negative index": [{ mutations: [create], reviews: [{ ...intent, target: { mutationIndex: -1 } }] }, "target"],
      "both targets": [{ mutations: [create], reviews: [{ ...intent, target: { mutationIndex: 0, ref } }] }, "target"],
      "no target": [{ mutations: [create], reviews: [{ ...intent, target: {} }] }, "target"],
      "blank question": [{ mutations: [create], reviews: [{ ...intent, question: "" }] }, "question"],
      "unknown delivery": [{ mutations: [create], reviews: [{ ...intent, delivery: "email" }] }, "delivery"],
    },
  },
  JudgmentRecord: {
    schema: contracts.JudgmentRecord,
    valid: {
      "a question that reuses its mutation's binding": record,
      "no read": { ...record, outputs: [{ ...record.outputs[0], reads: [] }] },
      "two questions about existing Beliefs": questions,
      "a question about a retirement": { ...record, mutations: [retire], outputs: [{ ...record.outputs[0], adopted }] },
      "a retirement on its reason alone": { ...record, mutations: [retire], reviews: [] },
    },
    malformed: {
      "unbound mutation": [{ ...record, outputs: [] }, BOUND],
      "mutation bound twice": [{ ...record, outputs: [record.outputs[0], record.outputs[0]] }, BOUND],
      "unbound question": [{ ...questions, outputs: questions.outputs.slice(1) }, BOUND],
      "question bound twice": [{ ...questions, outputs: [questions.outputs[0], questions.outputs[0]] }, BOUND],
      "question that does not exist": [
        { ...questions, outputs: [questions.outputs[0], { ...questions.outputs[1], reviewIndex: 2 }] },
        BOUND,
      ],
      "evidence repeated for a question about a mutation": [
        { ...record, outputs: [...record.outputs, { ...questions.outputs[0] }] },
        BOUND,
      ],
      "binding to a mutation and a question": [
        { ...questions, outputs: [{ ...questions.outputs[0], mutationIndex: 0 }, questions.outputs[1]] },
        "outputs",
      ],
      "question without adopted evidence": [
        { ...questions, outputs: [{ reviewIndex: 0, ...binding }, questions.outputs[1]] },
        "outputs",
      ],
      "question with empty evidence": [
        {
          ...questions,
          outputs: [{ ...questions.outputs[0], adopted: { source_refs: [], premise_refs: [] } }, questions.outputs[1]],
        },
        "outputs",
      ],
      "question about a retirement that hides its evidence": [
        { ...record, mutations: [retire] },
        "must list the evidence of a retirement that a question is about",
      ],
      "draft evidence outside its basis": [
        { ...record, outputs: [{ ...record.outputs[0], adopted }] },
        "must leave the evidence of a draft in its basis",
      ],
    },
  },
  SeedOutcome: {
    schema: contracts.SeedOutcome,
    valid: {
      finding: covered,
      "no finding": quiet,
      unresolved,
    },
    malformed: { "unresolved with outputs": [{ ...covered, status: "unresolved" }, "cannot have outputs"] },
  },
  RecordedJudgment: {
    schema: contracts.RecordedJudgment,
    valid: {
      complete: recorded,
      "ten seeds without a finding": answers(answered),
      "two of ten seeds left unresolved": answers([
        ...answered.slice(0, 8),
        ...tenSeeds.slice(8).map(seed => ({ ...unresolved, seed })),
      ]),
    },
    malformed: {
      "eight answers for ten seeds": [answers(answered.slice(0, 8)), ONCE],
      "repeated seed": [answers([...answered, answered[0]!]), ONCE],
      "repeated seed in place of another": [answers([...answered.slice(0, 9), answered[0]!]), ONCE],
      "seed that was not requested": [answers([...answered, { ...quiet, seed: { belief_id: "B-99", revision: 1 } }]), ONCE],
      "another revision of a seed": [
        answers([...answered.slice(0, 9), { ...quiet, seed: { ...tenSeeds[9], revision: 2 } }]),
        ONCE,
      ],
      "unresolved seed with an output": [
        { ...recorded, seeds: [{ ...covered, status: "unresolved" }] },
        "an unresolved seed cannot have outputs",
      ],
      "outputs of an unresolved seed, left unlinked": [
        { ...recorded, seeds: [unresolved] },
        "must trace every output to a seed",
      ],
      "mutation without a seed": [
        { ...recorded, seeds: [{ ...covered, mutationIndexes: [] }] },
        "must trace every output to a seed",
      ],
      "question without a seed": [
        { ...recorded, seeds: [{ ...covered, reviewIndexes: [] }] },
        "must trace every output to a seed",
      ],
      "unknown output": [{ ...recorded, seeds: [{ ...covered, reviewIndexes: [0, 1] }] }, "outputs of this judgment"],
    },
  },
  Review: {
    schema: contracts.Review,
    valid: {
      open: review,
      "open with an uncertain reply": {
        ...review,
        replies: [{ submissionId: "reply-1", author: signal.author, content: "Not sure.", admitted: null }],
      },
    },
    malformed: {
      "answered without a claim": [{ ...review, state: "answered" }, "needs a reply that was admitted"],
      "unknown state": [{ ...review, state: "closed" }, "state"],
      "empty audience": [{ ...review, accessLabels: [] }, "must name an audience"],
      "no audience": [{ ...review, accessLabels: undefined }, "accessLabels"],
    },
  },
  ReviewPublication: {
    schema: contracts.ReviewPublication,
    valid: {
      committed: { judgment: trace, record, commit },
      "existing Beliefs": { judgment: trace, record: questions, commit: null },
    },
    malformed: {
      "mutations without their commit": [{ judgment: trace, record, commit: null }, "must be the commit of this judgment"],
      "commit without mutations": [{ judgment: trace, record: questions, commit }, "must be the commit of this judgment"],
      "commit of another operation": [
        { judgment: trace, record: { ...record, operationId: "op-2" }, commit },
        "must be the commit of this judgment",
      ],
      "commit of fewer mutations": [
        {
          judgment: trace,
          record: { ...record, mutations: [create, create], outputs: [0, 1].map(mutationIndex => ({ mutationIndex, ...binding })) },
          commit,
        },
        "must be the commit of this judgment",
      ],
    },
  },
  HumanSignal: {
    schema: contracts.HumanSignal,
    valid: { teach: signal, answer: { ...signal, reviewId: "R-1", target: ref } },
    malformed: {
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
      "restricted branch": {
        events: [],
        beliefs: [belief()],
        sources: [],
        commits: [commit],
        reviews: [review],
        unavailable: [{ reference: { source_id: "S-1" }, reason: "restricted" }],
      },
    },
    malformed: {
      "silent gap": [{ events: [], beliefs: [], sources: [], commits: [], reviews: [] }, "unavailable"],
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

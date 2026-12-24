import { expect, test } from "bun:test"
import {
  ActorKind,
  BeliefDraft,
  type BeliefRef,
  Judgment,
  JudgmentRecord,
  Maintenance,
  type Mutation,
  OperationErrorCode,
  RecordedMaintenance,
  referencesIn,
  type TraceEvent,
  TraceEventName,
} from "../../contracts"
import { productionOf } from "../../src/modules/trace/links"
import { SimulatedTrace } from "../doubles/execution"
import { traceHarness } from "../trace-harness"
import { as, belief, draft } from "./examples"
import { createMemoryTraceStore } from "./memory-trace-store"

// What version 0.5 recorded. `tests/integration/legacy-upgrade.test.ts` reads a whole database that it wrote.
const TARGET: BeliefRef = { belief_id: "B-1", revision: 1 }
const READ = { runId: "run-1", sequence: 1 }
const inferred = draft({ kind: "inferred", basis: { source_refs: [], premise_refs: [{ belief_id: "B-2", revision: 1 }], reason: "Follows" } })
const old = (state: string) => ({ ...inferred, state })
const judgment = (state: string) => ({
  results: [
    {
      seed: TARGET,
      status: "covered",
      outputs: [
        { type: "inferred", draft: old(state), reads: [] },
        { type: "review", intent: { target: { outputIndex: 0 }, question: "Why?", reason: "Unknown", delivery: "board" }, reads: [] },
      ],
    },
  ],
})
const maintenance = (state: string) => ({
  operationId: "op-1",
  changes: [{ mutation: { type: "revise", target: TARGET, draft: old(state) }, reads: [READ] }],
})
const event = (name: string, data: unknown): TraceEvent => ({ ...READ, timestamp: "2026-01-05T09:00:00.000Z", name, links: [], data: data as TraceEvent["data"] })

test.each(["open", "held"])("a recorded judgment and a recorded revise with the state %s are read, and cannot be recorded again", async state => {
  const record = JudgmentRecord.parse({ operationId: "op-1", ...judgment(state) })
  // Nothing but the state word differs, and a question that nobody classified stays unclassified.
  expect(record).toEqual({ operationId: "op-1", ...judgment("active") } as unknown as JudgmentRecord)
  expect(RecordedMaintenance.parse(maintenance(state))).toEqual(maintenance("active") as unknown as RecordedMaintenance)
  expect(Judgment.safeParse(judgment(state)).success).toBe(false)
  expect(BeliefDraft.safeParse(old(state)).success).toBe(false)
  // The state is not the only difference: a new question also has to say what it is about.
  expect(Judgment.safeParse(judgment("active")).error?.issues).toMatchObject([{ message: "every question needs a classification" }])
  for (const word of [state, "active"]) expect(Maintenance.safeParse(maintenance(word)).success).toBe(false)

  const store = createMemoryTraceStore()
  for (const trace of [new SimulatedTrace(), traceHarness(store, store.lose)]) {
    const refused = { code: OperationErrorCode.InvalidInput }
    const investigating = trace.recorder("run-1", { taskId: "op-1", ...as(ActorKind.Investigator) })
    await expect(investigating.recordJudgment({ seeds: [TARGET], minWatermark: 0 }, judgment(state) as never)).rejects.toMatchObject(refused)
    const dreaming = trace.recorder("run-2", { taskId: "op-1", ...as(ActorKind.Dream) })
    const data = maintenance(state) as never
    await expect(dreaming.record({ name: TraceEventName.MaintenanceRecorded, data })).rejects.toMatchObject(refused)
  }
})

test.each(["open", "held"])("a recorded read of a Belief that was %s still says what it returned", state => {
  const value = { belief: { ...belief(), state }, head: TARGET }
  const read = event(TraceEventName.CallEnded, { callId: "call-1", output: { status: "ok", value }, failure: null })
  expect(referencesIn(read)).toEqual({ candidates: [], beliefs: [{ ref: TARGET, kind: "observed", isCurrent: true }], sources: [] })
})

const COMMIT = { operation_id: "op-1", watermark: 1, ...as(ActorKind.Dream), causes: [], changes: [{ before: TARGET, after: { ...TARGET, revision: 2 } }] }

test("a recorded revise is proven to be what wrote its revision, by its content", () => {
  const revised = belief({ ...inferred, revision: 2 })
  const recorded = (claim: string) => {
    const data = maintenance("held")
    data.changes[0]!.mutation.draft.claim = claim
    return [event(TraceEventName.MaintenanceRecorded, data)]
  }
  expect(productionOf(COMMIT, 0, revised, recorded(revised.claim))).toMatchObject({ reads: [READ] })
  expect(productionOf(COMMIT, 0, revised, recorded("Something else"))).toBeNull()
})

// Two things that cannot be read are not equal. A state that no version knows stands for any damage to a stored row.
test("content that cannot be read proves nothing", () => {
  const unreadable = { ...belief({ ...inferred, revision: 2 }), state: "unknown" as never }
  const { id: _, revision: __, recorded_at: ___, ...content } = unreadable
  const decision = { operationId: "op-1", changes: [{ mutation: { type: "retire", target: TARGET, reason: "Old" } as Mutation, reads: [READ] }] }
  expect(BeliefDraft.safeParse(content).success).toBe(false)
  expect(productionOf(COMMIT, 0, unreadable, [event(TraceEventName.MaintenanceRecorded, maintenance("held"))])).toBeNull()
  expect(productionOf(COMMIT, 0, unreadable, [event(TraceEventName.MaintenanceRecorded, decision)])).toBeNull()
})

test("a retirement is proven by its reason and its replacement", () => {
  const replaced_by = { belief_id: "B-9", revision: 1 }
  const retired = belief({ ...inferred, revision: 2, state: "retired", retirement_reason: "Old", replaced_by })
  const by = (replacement?: object) =>
    productionOf(COMMIT, 0, retired, [
      event(TraceEventName.MaintenanceRecorded, { operationId: "op-1", changes: [{ mutation: { type: "retire", target: TARGET, reason: "Old", ...(replacement && { replacement }) }, reads: [READ] }] }),
    ])
  expect(by({ ref: replaced_by })).toMatchObject({ reads: [READ] })
  expect(by({ ref: { ...replaced_by, belief_id: "B-8" } })).toBeNull()
  expect(by()).toBeNull()
})

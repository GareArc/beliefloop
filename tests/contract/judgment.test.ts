import { expect, test } from "bun:test"
import { z } from "zod"
import {
  ActorKind,
  beliefKey,
  BeliefKind,
  type BeliefRef,
  createsOf,
  evidenceOf,
  type ExecutionContext,
  findJudgmentProblem,
  findSeedGaps,
  findSkepticProblem,
  Judgment,
  type JudgmentOutput,
  MutationStatus,
  OperationErrorCode,
  outputsOf,
  referencesIn,
  type ReturnedReferences,
  reviewTarget,
  SeedStatus,
  TraceEventName,
  type TraceRef,
} from "../../contracts"
import { SimulatedCore } from "../doubles/cognitive-core"
import { SimulatedRead } from "../doubles/cognitive-read"
import { SimulatedTrace, simulatedExecution, traceReads } from "../doubles/execution"
import { RecordingReviewDesk } from "../doubles/interaction"
import { ScriptedModel } from "../doubles/model"
import { as, batch, draft } from "./examples"

const belief = (id: number, revision = 1): BeliefRef => ({ belief_id: `B-${id}`, revision })
const basisOn = (...premise_refs: BeliefRef[]) => ({ source_refs: [], premise_refs, reason: "They differ" })
const infer = (premises: BeliefRef[], claim = "They differ", overrides = {}): JudgmentOutput => ({
  type: "inferred",
  draft: draft({ kind: "inferred", state: "open", claim, basis: basisOn(...premises), ...overrides }),
  reads: [],
})
const ask = (target: { outputIndex: number } | { ref: BeliefRef }, premises?: BeliefRef[], delivery = "board"): JudgmentOutput =>
  ({
    type: "review",
    intent: { target, question: "Which holds?", reason: "They differ", delivery },
    ...(premises && { basis: basisOn(...premises) }),
    reads: [],
  }) as JudgmentOutput
const covered = (seed: BeliefRef, ...outputs: JudgmentOutput[]) => ({ seed, status: SeedStatus.Covered, outputs })
const unresolved = (seed: BeliefRef) => ({ seed, status: SeedStatus.Unresolved, reason: "Out of budget", outputs: [] })

// Two seeds whose outputs interleave: inferences and questions, some about the inferences and one about an old Belief.
const MIXED = Judgment.parse({
  results: [
    covered(belief(1), ask({ outputIndex: 1 }), infer([belief(1)], "first")),
    unresolved(belief(2)),
    covered(belief(3), infer([belief(3)], "second"), infer([belief(4)], "third"), ask({ outputIndex: 1 }), ask({ ref: belief(9) }, [belief(5)])),
  ],
})

test("inferences become creates in result and output order, and each question finds its own target", async () => {
  expect(createsOf(MIXED).map(create => "draft" in create && create.draft.claim)).toEqual(["first", "second", "third"])
  expect(outputsOf(MIXED, "inferred").map(({ position }) => Object.values(position))).toEqual([[0, 1], [2, 0], [2, 1]])

  const after = [belief(11), belief(12), belief(13)]
  const commit = {
    operation_id: "op-1",
    watermark: 5,
    ...as(ActorKind.Investigator),
    causes: [],
    changes: after.map(ref => ({ before: null, after: ref })),
  }
  const publication = { judgment: { runId: "run-1", sequence: 9 }, record: { operationId: "op-1", ...MIXED }, commit }
  const desk = new RecordingReviewDesk()
  const reviews = await desk.publish(publication)
  expect(reviews.map(({ output, target }) => [...Object.values(output), target])).toEqual([
    [0, 0, after[0]!],
    [2, 2, after[2]!],
    [2, 3, belief(9)],
  ])
  // A retry gets the Reviews that exist, whatever it sends under the same operation.
  expect(await desk.publish({ ...publication, judgment: { runId: "run-2", sequence: 3 } })).toEqual(reviews)
  expect(await desk.get(reviews[1]!.id)).toMatchObject({ value: reviews[1]! })
  expect(() => reviewTarget(MIXED, { resultIndex: 0, outputIndex: 0 }, null)).toThrow("not committed")
})

test("each output resolves to its own evidence", () => {
  const read = (sequence: number) => ({ runId: "run-1", sequence })
  const { results } = structuredClone(MIXED)
  for (const [index, output] of results.flatMap(({ outputs }) => outputs).entries()) output.reads = [read(index)]
  const evidence = (resultIndex: number, outputIndex: number) => {
    const { basis, reads } = evidenceOf({ results }, { resultIndex, outputIndex })
    return [basis.premise_refs, reads.map(({ sequence }) => sequence)]
  }
  expect(evidence(0, 1)).toEqual([[belief(1)], [1]])
  // A question that leaves its basis out shares the evidence of its inference and adds its own reads.
  expect(evidence(0, 0)).toEqual([[belief(1)], [1, 0]])
  expect(evidence(2, 2)).toEqual([[belief(4)], [3, 4]])
  expect(evidence(2, 3)).toEqual([[belief(5)], [5]])
  expect(() => evidence(1, 0)).toThrow("no output 1.0")
})

test("names the seeds that a model left out or made up", () => {
  const requested = [belief(1), belief(2), belief(3)]
  expect(findSeedGaps(requested, [belief(3), belief(1), belief(2)])).toEqual({ missing: [], unexpected: [] })
  expect(findSeedGaps(requested, [belief(1), belief(1), belief(2, 2), belief(4)])).toEqual({
    missing: [belief(2), belief(3)],
    unexpected: [belief(2, 2), belief(4)],
  })
})

const READS: ReturnedReferences[] = [
  { candidates: [belief(5)], beliefs: [belief(1), belief(2)], sourceIds: [] },
  { candidates: [], beliefs: [], sourceIds: ["S-1"] },
]
const reading = (output: JudgmentOutput, ...sequences: number[]): JudgmentOutput => ({
  ...output,
  reads: sequences.map(sequence => ({ runId: "run-1", sequence })),
})
const onSource = infer([], "They differ", { basis: { source_refs: [{ source_id: "S-1" }], premise_refs: [], reason: "Read" } })

test.each<[string, unknown[], string | null]>([
  ["answers both seeds, one without a finding", [covered(belief(1)), unresolved(belief(2))], null],
  ["answers the seeds in another order", [covered(belief(2)), covered(belief(1))], null],
  ["leaves a seed out", [covered(belief(1))], "missing seeds: B-2@1"],
  ["adds a seed", [covered(belief(1)), covered(belief(2)), covered(belief(3))], "unexpected seeds: B-3@1"],
  ["answers another revision", [covered(belief(1)), covered(belief(2, 2))], "missing seeds: B-2@1"],
  ["cites what its read returned", [covered(belief(1), reading(infer([belief(2)]), 0)), covered(belief(2))], null],
  ["cites a Belief it knows only as a search hit", [covered(belief(1), reading(infer([belief(5)]), 0)), covered(belief(2))], "B-5@1"],
  ["cites another revision than it read", [covered(belief(1), reading(infer([belief(2, 2)]), 0)), covered(belief(2))], "B-2@2"],
  ["cites evidence without naming the read", [covered(belief(1), infer([belief(2)])), covered(belief(2))], "B-2@1"],
  ["names a read of another run", [covered(belief(1), reading(infer([belief(2)]), 7)), covered(belief(2))], "did not make"],
  ["cites a Source it read", [covered(belief(1), reading(onSource, 1)), covered(belief(2))], null],
  ["cites a Source it did not read", [covered(belief(1), reading(onSource, 0)), covered(belief(2))], "cites S-1"],
  [
    "asks about a Belief it did not read",
    [covered(belief(1), reading(ask({ ref: belief(9) }, [belief(1)]), 0)), covered(belief(2))],
    "B-9@1",
  ],
  [
    "asks on evidence it did not read",
    [covered(belief(1), reading(ask({ ref: belief(1) }, [belief(9)]), 0)), covered(belief(2))],
    "B-9@1",
  ],
])("a judgment that %s", (_, results, problem) => {
  const unit = { seeds: [belief(1), belief(2)], minWatermark: 1 }
  const found = findJudgmentProblem(unit, Judgment.parse({ results }), ({ sequence }) => READS[sequence] ?? null)
  if (problem === null) expect(found).toBeNull()
  else expect(found).toContain(problem)
})

test("only a judgment that the run's own reads support is recorded, and the unit is not stored", async () => {
  const core = new SimulatedCore()
  const admitted = await core.commit(batch(), as(ActorKind.Provider))
  if (admitted.status !== MutationStatus.Committed) throw new Error(admitted.status)
  const seed = admitted.commit.changes[0]!.after
  const trace = new SimulatedTrace()
  const run = (taskId: string, actor = ActorKind.Investigator as ActorKind) => {
    const context = simulatedExecution({ taskId, ...as(actor), trace })
    return { context, reads: traceReads(new SimulatedRead(core), context.trace) }
  }
  const { context, reads } = run("ask-1")
  const search = await reads.search({ text: "publishing" })
  const opened = await reads.get(seed)
  const source = await reads.readSource({ source_id: "S-1" })
  const missed = await reads.get(belief(404))
  await expect(reads.invoke("cluster", null)).rejects.toMatchObject({ code: OperationErrorCode.UnsupportedCapability })
  // A model can write something that looks like a read.
  const request = { instructions: "Simulated", messages: [], tools: [], output: z.unknown(), maxOutputTokens: 100 }
  const forged = await new ScriptedModel([{ output: opened.result }]).generate(request, context)

  const nothing = { candidates: [], beliefs: [], sourceIds: [] }
  const ended = trace.eventsOf(context.runId).filter(({ name }) => name === TraceEventName.CallEnded)
  expect(ended.map(referencesIn)).toEqual([
    { ...nothing, candidates: [seed] },
    { ...nothing, beliefs: [seed] },
    { ...nothing, sourceIds: ["S-1"] },
    nothing,
    null,
    null,
  ])
  expect(ended[4]).toMatchObject({ data: { output: null, failure: { code: OperationErrorCode.UnsupportedCapability } } })
  expect(referencesIn(trace.events[0]!)).toBeNull()

  const unit = { seeds: [seed], minWatermark: 1 }
  const judging = ({ trace: recorder }: ExecutionContext, output: JudgmentOutput, ...by: { trace: TraceRef }[]) =>
    recorder.recordJudgment(unit, {
      results: [covered(seed, { ...output, reads: by.map(({ trace }) => trace) })] as Judgment["results"],
    })
  const elsewhere = await run("ask-2").reads.get(seed)
  for (const read of [search, missed, elsewhere, source, forged]) {
    await expect(judging(context, infer([seed]), read)).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
  }
  for (const actor of [ActorKind.Provider, ActorKind.Dream, ActorKind.Distiller]) {
    const other = run("ask-3", actor)
    const asked = judging(other.context, ask({ ref: seed }, [seed]), await other.reads.get(seed))
    await expect(asked).rejects.toMatchObject({ code: OperationErrorCode.Forbidden })
  }
  expect((await trace.findJudgment("ask-1")).status).toBe("not_found")

  const { trace: event, record } = await judging(context, ask({ ref: seed }, [seed]), search, opened, missed, source)
  expect(await trace.findJudgment("ask-1")).toEqual({ status: "ok", value: { trace: event, record } })
  const stored = trace.eventsOf(context.runId).at(-1)?.data
  expect(Object.keys(stored as object).sort()).toEqual(["operationId", "results"])

  const renamed = { operationId: "someone-else", results: [unresolved(seed)] }
  const recorded = await run("ask-4").context.trace.recordJudgment(unit, renamed)
  expect(recorded.record.operationId).toBe("ask-4")
})

const PREMISES = [belief(1), belief(2)]
const INFERENCE = belief(3)
const KINDS = new Map<string, BeliefKind>([
  [beliefKey(belief(1)), BeliefKind.Observed],
  [beliefKey(belief(2)), BeliefKind.Asserted],
  [beliefKey(belief(1, 2)), BeliefKind.Observed],
  [beliefKey(INFERENCE), BeliefKind.Inferred],
])
const TENSION = infer(PREMISES)

test.each<[string, JudgmentOutput[], string | null]>([
  ["abstains", [], null],
  ["asks about a new open inference", [TENSION, ask({ outputIndex: 0 })], null],
  ["asks about an existing Belief", [ask({ ref: INFERENCE }, PREMISES)], null],
  ["creates without asking", [TENSION, ask({ ref: INFERENCE }, PREMISES)], "must ask a question"],
  ["notifies a person", [TENSION, ask({ outputIndex: 0 }, undefined, "notify")], "only on the board"],
  ["creates a held inference", [infer(PREMISES, "Held", { state: "held" }), ask({ outputIndex: 0 })], "only open Beliefs"],
  ["cites one premise", [infer(PREMISES.slice(0, 1)), ask({ outputIndex: 0 })], "two distinct"],
  ["cites two revisions of one Belief", [infer([belief(1), belief(1, 2)]), ask({ outputIndex: 0 })], "two distinct"],
  ["cites an inference as a premise", [infer([belief(1), INFERENCE]), ask({ outputIndex: 0 })], "two distinct"],
  ["cites a premise it never read", [infer([belief(1), belief(9)]), ask({ outputIndex: 0 })], "two distinct"],
  ["asks about an existing Belief on one premise", [ask({ ref: INFERENCE }, [belief(1)])], "two distinct"],
])("a Skeptic that %s", (_, outputs, problem) => {
  const found = findSkepticProblem(Judgment.parse({ results: [covered(belief(1), ...outputs)] }), KINDS)
  if (problem === null) expect(found).toBeNull()
  else expect(found).toContain(problem)
})

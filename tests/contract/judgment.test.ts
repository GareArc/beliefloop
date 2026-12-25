import { expect, test } from "bun:test"
import { z } from "zod"
import {
  ActorKind,
  type BeliefDraft,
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
  MutationType,
  OperationErrorCode,
  outputsOf,
  referencesIn,
  type ReturnedReferences,
  reviewTarget,
  type SeedResult,
  SeedStatus,
  type SourceRef,
  topicsOf,
  TraceEventName,
  type TraceRef,
} from "../../contracts"
import { SimulatedCore } from "../doubles/cognitive-core"
import { SimulatedRead } from "../doubles/cognitive-read"
import { SimulatedTrace, simulatedExecution, traceReads } from "../doubles/execution"
import { RecordingReviewDesk } from "../doubles/interaction"
import { ScriptedModel } from "../doubles/model"
import { as, batch, draft, prepared } from "./examples"

const belief = (id: number, revision = 1): BeliefRef => ({ belief_id: `B-${id}`, revision })
const basisOn = (...premise_refs: BeliefRef[]) => ({ source_refs: [], premise_refs, reason: "They differ" })
const infer = (premises: BeliefRef[], claim = "They differ", overrides = {}): JudgmentOutput => ({
  type: "inferred",
  draft: draft({ kind: "inferred", claim, basis: basisOn(...premises), ...overrides }),
  reads: [],
})
const ask = (target: { outputIndex: number } | { ref: BeliefRef }, premises?: BeliefRef[], delivery = "board"): JudgmentOutput =>
  ({
    type: "review",
    classification: "open_question",
    intent: { target, question: "Which holds?", reason: "They differ", delivery },
    ...(premises && { basis: basisOn(...premises) }),
    reads: [],
  }) as JudgmentOutput
type Covered = Extract<SeedResult, { status: "covered" }>
const covered = (seed: BeliefRef, ...outputs: JudgmentOutput[]): Covered => ({ seed, status: SeedStatus.Covered, outputs })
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

const opened = (ref: BeliefRef, kind: BeliefKind = BeliefKind.Observed) => ({ ref, kind, isCurrent: true })
const shown = (locator?: string, complete = true) => ({ ref: { source_id: "S-1", locator }, complete })
const NOTHING: ReturnedReferences = { candidates: [], beliefs: [], sources: [] }
const READS: ReturnedReferences[] = [
  { ...NOTHING, candidates: [belief(5)], beliefs: [opened(belief(1)), opened(belief(2))] },
  { ...NOTHING, sources: [shown()] },
  { ...NOTHING, sources: [{ ref: { source_id: "S-2" }, complete: true }] },
]
const readsAt = (...sequences: number[]) => sequences.map(sequence => ({ runId: "run-1", sequence }))
const reading = (output: JudgmentOutput, ...sequences: number[]): JudgmentOutput => ({ ...output, reads: readsAt(...sequences) })
const onSource = infer([], "They differ", { basis: { source_refs: [{ source_id: "S-1" }], premise_refs: [], reason: "Read" } })
const decided = (seed: BeliefRef, premises: BeliefRef[], ...sequences: number[]) => ({
  ...covered(seed),
  basis: basisOn(...premises),
  reads: readsAt(...sequences),
})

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
  ["cites another Source than it read", [covered(belief(1), reading(onSource, 2)), covered(belief(2))], "cites S-1"],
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
  ["finds nothing and says on what it rests", [decided(belief(1), [belief(1), belief(2)], 0), covered(belief(2))], null],
  ["finds nothing on a search hit", [decided(belief(1), [belief(1), belief(5)], 0), covered(belief(2))], "B-5@1"],
  ["finds nothing on another revision than it read", [decided(belief(1), [belief(2, 2)], 0), covered(belief(2))], "B-2@2"],
  ["finds nothing without naming the read", [decided(belief(1), [belief(1)]), covered(belief(2))], "B-1@1"],
  ["finds nothing on a read of something else", [decided(belief(1), [belief(1)], 1), covered(belief(2))], "B-1@1"],
  ["finds nothing on a read of another run", [decided(belief(1), [belief(1)], 7), covered(belief(2))], "did not make"],
])("a judgment that %s", (_, results, problem) => {
  const unit = { seeds: [belief(1), belief(2)], minWatermark: 1 }
  const run = { actor: ActorKind.Investigator, returned: ({ sequence }: TraceRef) => READS[sequence] ?? null }
  const found = findJudgmentProblem(unit, Judgment.parse({ results }), run)
  if (problem === null) expect(found).toBeNull()
  else expect(found).toContain(problem)
})

async function admitting(...drafts: BeliefDraft[]) {
  const core = new SimulatedCore()
  const mutations = drafts.map(draft => ({ type: MutationType.Create, draft }))
  const sources = [prepared("S-1", "one\ntwo\nthree\nfour\n")]
  const admitted = await core.commit(batch({ sources, mutations }), as(ActorKind.Provider))
  if (admitted.status !== MutationStatus.Committed) throw new Error(admitted.status)
  const trace = new SimulatedTrace()
  const run = (taskId: string, actor: ActorKind = ActorKind.Investigator) => {
    const context = simulatedExecution({ taskId, ...as(actor), trace })
    return { context, reads: traceReads(new SimulatedRead(core), context) }
  }
  const [seed, ...others] = admitted.commit.changes.map(({ after }) => after)
  const judge = ({ trace: recorder }: ExecutionContext, outputs: JudgmentOutput[], ...by: { trace: TraceRef }[]) => {
    const reads = by.map(({ trace }) => trace)
    const results = [covered(seed!, ...outputs.map(output => ({ ...output, reads })))]
    return recorder.recordJudgment({ seeds: [seed!], minWatermark: 1 }, { results })
  }
  return { core, trace, run, judge, seed: seed!, others }
}

test("only a judgment that the run's own reads support is recorded, and the unit is not stored", async () => {
  const { trace, run, judge, seed } = await admitting(draft())
  const { context, reads } = run("ask-1")
  const search = await reads.search({ text: "publishing" })
  const read = await reads.get(seed)
  const source = await reads.readSource({ source_id: "S-1" })
  const missed = await reads.get(belief(404))
  await expect(reads.invoke("cluster", null)).rejects.toMatchObject({ code: OperationErrorCode.UnsupportedCapability })
  // A model can write something that looks like a read.
  const request = { instructions: "Simulated", messages: [], tools: [], output: z.unknown(), maxOutputTokens: 100 }
  const forged = await new ScriptedModel([{ output: read.result }]).generate(request, context)

  const ended = trace.eventsOf(context.runId).filter(({ name }) => name === TraceEventName.CallEnded)
  expect(ended.map(referencesIn)).toEqual([
    { ...NOTHING, candidates: [seed] },
    { ...NOTHING, beliefs: [opened(seed)] },
    { ...NOTHING, sources: [shown()] },
    NOTHING,
    null,
    null,
  ])
  expect(ended[4]).toMatchObject({ data: { output: null, failure: { code: OperationErrorCode.UnsupportedCapability } } })
  expect(referencesIn(trace.events[0]!)).toBeNull()

  const elsewhere = await run("ask-2").reads.get(seed)
  for (const other of [search, missed, elsewhere, source, forged]) {
    await expect(judge(context, [infer([seed])], other)).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
  }
  for (const actor of [ActorKind.Provider, ActorKind.Dream, ActorKind.Distiller]) {
    const other = run("ask-3", actor)
    const asked = judge(other.context, [ask({ ref: seed }, [seed])], await other.reads.get(seed))
    await expect(asked).rejects.toMatchObject({ code: OperationErrorCode.Forbidden })
  }
  expect((await trace.findJudgment("ask-1")).status).toBe("not_found")

  const { trace: event, record } = await judge(context, [ask({ ref: seed }, [seed])], search, read, missed, source)
  expect(await trace.findJudgment("ask-1")).toEqual({ status: "ok", value: { trace: event, record } })
  const stored = trace.eventsOf(context.runId).at(-1)?.data
  expect(Object.keys(stored as object).sort()).toEqual(["operationId", "results"])

  const renamed = { operationId: "someone-else", results: [unresolved(seed)] }
  const recorded = await run("ask-4").context.trace.recordJudgment({ seeds: [seed], minWatermark: 1 }, renamed)
  expect(recorded.record.operationId).toBe("ask-4")
})

// The source has four lines. `maxBytes: 5` cuts a read inside its second line.
test.each<[string, SourceRef["locator"], { locator?: string; maxBytes?: number }[], boolean]>([
  ["the same range", "L2-L3", [{ locator: "L2-L3" }], true],
  ["a range inside the one it read", "L2", [{ locator: "L1-L3" }], true],
  ["a range of a source it read only as a whole", "L2-L3", [{}], false],
  ["a nonexistent range after a whole-source read", "L5-L6", [{}], false],
  ["a nonexistent range after a failed range read", "L5-L6", [{}, { locator: "L5-L6" }], false],
  ["a range read after a whole-source read", "L2-L3", [{}, { locator: "L2-L3" }], true],
  ["the whole source that it read", undefined, [{}], true],
  ["a disjoint range", "L4", [{ locator: "L1-L2" }], false],
  ["a range that ends after the one it read", "L2-L4", [{ locator: "L1-L3" }], false],
  ["a range that starts before the one it read", "L1-L3", [{ locator: "L2-L4" }], false],
  ["the whole source after reading a range", undefined, [{ locator: "L1-L4" }], false],
  ["a range that only two reads together show", "L2-L3", [{ locator: "L1-L2" }, { locator: "L3-L4" }], false],
  ["a range that was cut", "L2-L3", [{ locator: "L2-L3", maxBytes: 5 }], false],
  ["the whole source after a cut read", undefined, [{ maxBytes: 5 }], false],
  ["a range after a cut read of the whole source", "L1", [{ maxBytes: 5 }], false],
  ["a range that was cut and then read in full", "L2-L3", [{ maxBytes: 5 }, { locator: "L2-L3" }], true],
])("citing %s", async (_, locator, calls, supported) => {
  const { run, seed, trace } = await admitting(draft())
  const basis = { source_refs: [{ source_id: "S-1", ...(locator && { locator }) }], premise_refs: [], reason: "Read" }
  const bindings: Record<string, (reads: TraceRef[]) => SeedResult> = {
    inference: reads => covered(seed, { ...infer([], "They differ", { basis }), reads }),
    question: reads => covered(seed, { ...ask({ ref: seed }), basis, reads } as JudgmentOutput),
    decision: reads => ({ ...covered(seed), basis, reads }),
  }
  for (const [name, resting] of Object.entries(bindings)) {
    const { context, reads } = run(`cite-${name}`)
    const by = [(await reads.get(seed)).trace]
    for (const { maxBytes, ...range } of calls) {
      by.push((await reads.readSource({ source_id: "S-1", ...range }, { maxBytes })).trace)
    }
    const recorded = context.trace.recordJudgment({ seeds: [seed], minWatermark: 1 }, { results: [resting(by)] })
    if (supported) expect((await recorded).record.operationId).toBe(`cite-${name}`)
    else {
      await expect(recorded).rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining("cites S-1") })
      expect(await trace.findJudgment(`cite-${name}`)).toEqual({ status: "not_found" })
    }
  }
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
  ["asks about a new inference", [TENSION, ask({ outputIndex: 0 })], null],
  ["asks about an existing Belief", [ask({ ref: INFERENCE }, PREMISES)], null],
  ["creates without asking", [TENSION, ask({ ref: INFERENCE }, PREMISES)], "must ask a question"],
  ["notifies a person", [TENSION, ask({ outputIndex: 0 }, undefined, "notify")], "only on the board"],
  ["cites one premise", [infer(PREMISES.slice(0, 1)), ask({ outputIndex: 0 })], "two distinct"],
  ["cites two revisions of one Belief", [infer([belief(1), belief(1, 2)]), ask({ outputIndex: 0 })], "two distinct"],
  ["cites an inference as a premise", [infer([belief(1), INFERENCE]), ask({ outputIndex: 0 })], "two distinct"],
  ["cites a premise it never read", [infer([belief(1), belief(9)]), ask({ outputIndex: 0 })], "two distinct"],
  ["creates on one premise and asks on two", [infer([belief(1)]), ask({ outputIndex: 0 }, PREMISES)], "two distinct"],
  ["creates on two premises and asks on one", [TENSION, ask({ outputIndex: 0 }, [belief(1)])], "two distinct"],
  ["asks about an existing Belief on one premise", [ask({ ref: INFERENCE }, [belief(1)])], "two distinct"],
])("a Skeptic that %s", (_, outputs, problem) => {
  const found = findSkepticProblem(Judgment.parse({ results: [covered(belief(1), ...outputs)] }), KINDS)
  if (problem === null) expect(found).toBeNull()
  else expect(found).toContain(problem)
})

const FACTS = [draft(), draft({ subject: "Enterprise publishing", kind: "asserted" })]

test("a Skeptic's question about a tension it found is recorded, committed and put on the board", async () => {
  const { core, run, judge, seed, others } = await admitting(...FACTS)
  const { context, reads } = run("doubt-1", ActorKind.Skeptic)
  const by = [await reads.get(seed), await reads.get(others[0]!)]
  const { trace: judgment, record } = await judge(context, [infer([seed, ...others]), ask({ outputIndex: 0 })], ...by)

  const { taskId: operation_id, actor, causes } = context
  const written = await core.commit({ operation_id, actor, causes, mutations: createsOf(record) }, context)
  if (written.status !== MutationStatus.Committed) throw new Error(written.status)
  const reviews = await new RecordingReviewDesk().publish({ judgment, record, commit: written.commit })
  expect(reviews).toMatchObject([{ target: written.commit.changes[0]!.after, delivery: "board", state: "open" }])
})

test("a Skeptic's invalid judgment is never recorded, and the same judgment of an Investigator is", async () => {
  const { core, trace, run, judge, seed, others } = await admitting(...FACTS, draft({ subject: "Archive publishing" }))
  const [asserted, unread] = others as [BeliefRef, BeliefRef]
  const both = [seed, asserted]
  const investigator = as(ActorKind.Investigator)
  const creating = { operation_id: "op-2", causes: [], mutations: createsOf({ results: [covered(seed, infer(both))] }) }
  const created = await core.commit({ ...creating, ...investigator }, investigator)
  if (created.status !== MutationStatus.Committed) throw new Error(created.status)
  const inference = created.commit.changes[0]!.after
  const invalid: [string, JudgmentOutput[]][] = [
    ["must ask a question", [infer(both)]],
    ["only on the board", [infer(both), ask({ outputIndex: 0 }, undefined, "notify")]],
    ["only on the board", [ask({ ref: seed }, both, "notify")]],
    ["two distinct", [infer([seed]), ask({ outputIndex: 0 })]],
    ["two distinct", [ask({ ref: seed }, [asserted])]],
    ["two distinct", [ask({ ref: inference }, [asserted, inference])]],
  ]
  for (const [index, [problem, outputs]] of invalid.entries()) {
    const attempt = async (actor: ActorKind) => {
      const { context, reads } = run(`${actor}-${index}`, actor)
      return judge(context, outputs, await reads.get(seed), await reads.get(asserted), await reads.get(inference))
    }
    const rejection = { code: OperationErrorCode.InvalidInput, message: expect.stringContaining(problem) }
    await expect(attempt(ActorKind.Skeptic)).rejects.toMatchObject(rejection)
    expect(await trace.findJudgment(`skeptic-${index}`)).toEqual({ status: "not_found" })
    expect((await attempt(ActorKind.Investigator)).record.results[0]!.outputs).toHaveLength(outputs.length)
  }

  const { context, reads } = run("doubt-2", ActorKind.Skeptic)
  const fabricated = judge(context, [infer([seed, unread]), ask({ outputIndex: 0 })], await reads.get(seed))
  await expect(fabricated).rejects.toMatchObject({ message: expect.stringContaining(beliefKey(unread)) })
  // Finding nothing needs no pair.
  expect((await judge(context, [])).record.results).toEqual([covered(seed)])
})

test("a question may suggest a few Topics, and a judgment without any is as valid as before", () => {
  const question = ask({ ref: belief(1) }, [belief(1)])
  const suggesting = (topics: unknown) => Judgment.safeParse({ results: [covered(belief(1), { ...question, topics } as JudgmentOutput)] })
  const proposals = [{ tagId: "topic-1" }, { name: "Retention", description: "How long data is kept" }]
  const judgment = suggesting(proposals).data!
  expect(topicsOf(judgment, { resultIndex: 0, outputIndex: 0 })).toEqual(proposals)
  expect(topicsOf(MIXED, { resultIndex: 0, outputIndex: 0 })).toEqual([])
  expect(topicsOf(MIXED, { resultIndex: 0, outputIndex: 1 })).toEqual([])
  const named = (name: string) => ({ name, description: "An area" })
  for (const refused of [[...proposals, named("a"), named("b")], [named("x".repeat(61))], [{ name: "Retention" }], [{ tagId: "topic-1", name: "Retention" }]]) {
    expect(suggesting(refused).success).toBe(false)
  }
})

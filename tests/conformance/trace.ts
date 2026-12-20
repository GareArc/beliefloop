import { describe, expect, test } from "bun:test"
import {
  ActorKind,
  beliefKey,
  type BeliefDraft,
  type BeliefRef,
  type CognitiveRead,
  type Commit,
  createsOf,
  type ExecutionContext,
  type Id,
  type Judgment,
  type JudgmentOutput,
  type JsonValue,
  type ModelCharge,
  type MutationBatch,
  MutationStatus,
  OperationError,
  OperationErrorCode,
  type ReadOutcome,
  ReadStatus,
  type RecordedJudgment,
  referencesIn,
  type ReviewDesk,
  SeedStatus,
  type Traced,
  type TracedCognitiveRead,
  type TraceEvent,
  TraceEventName,
  type TraceReader,
  type TraceRecorder,
  type TraceRef,
  type TraceResolution,
} from "../../contracts"
import { as, draft, prepared } from "../contract/examples"
import { DamagedFacts, type Facts, simulatedFacts, SimulatedReplies } from "../doubles/canonical-facts"
import { SimulatedCore } from "../doubles/cognitive-core"
import { SimulatedRead } from "../doubles/cognitive-read"
import { simulatedExecution, traceReads } from "../doubles/execution"
import { RecordingReviewDesk } from "../doubles/interaction"
import type { CognitiveCore } from "./cognitive-core"

export type RecorderHarness = {
  // Where the history is written and looked up. Simulated if it is left out.
  canonical?: { core: CognitiveCore; facts: Facts }
  recorder(runId: Id, run: Pick<ExecutionContext, "taskId" | "actor">): TraceRecorder
  // Empty for a run that recorded nothing.
  eventsOf(runId: Id): Promise<TraceEvent[]>
  findJudgment(operationId: Id): Promise<ReadOutcome<RecordedJudgment>>
}
export type ReaderHarness = RecorderHarness & {
  reader(facts: Facts, reviews: Pick<ReviewDesk, "get" | "findByOperation">): TraceReader
}

const INVESTIGATOR = as(ActorKind.Investigator)
const DREAM = as(ActorKind.Dream)
const UNKNOWN: BeliefRef = { belief_id: "B-404", revision: 1 }
// PostgreSQL refuses both of these in JSONB.
const AWKWARD_TEXT = "nul \u0000, lone \ud800, 漢字"

const started = (callId: string, input: JsonValue = null) => ({
  name: TraceEventName.CallStarted,
  data: { callId, operation: "test", input },
})
const unresolved = (seed: BeliefRef, reason = "Out of budget"): Judgment => ({
  results: [{ seed, status: SeedStatus.Unresolved, reason, outputs: [] }],
})
const unit = (...seeds: BeliefRef[]) => ({ seeds, minWatermark: 0 })
const invalidInput = { code: OperationErrorCode.InvalidInput }

export function describeTraceRecorder(name: string, create: () => Promise<RecorderHarness>): void {
  describe(`trace recorder: ${name}`, () => {
    test("concurrent records of interleaved runs get unique sequences and stay in their own run", async () => {
      const harness = await create()
      const runs = ["run-a", "run-b"].map(runId => ({ runId, recorder: harness.recorder(runId, { taskId: runId, ...INVESTIGATOR }) }))
      const count = 100
      const recorded = await Promise.all(
        Array.from({ length: count }, (_, index) =>
          runs.map(async ({ runId, recorder }) => ({ callId: `${runId}-${index}`, trace: await recorder.record(started(`${runId}-${index}`)) })),
        ).flat(),
      )
      for (const { runId } of runs) {
        const events = await harness.eventsOf(runId)
        expect(events.map(({ sequence }) => sequence)).toEqual(Array.from({ length: count }, (_, index) => index))
        for (const { callId, trace } of recorded.filter(({ trace }) => trace.runId === runId)) {
          expect(events[trace.sequence]).toMatchObject({ runId, data: { callId } })
        }
      }
    })

    test("an event comes back exactly as it was recorded", async () => {
      const harness = await create()
      const recorder = harness.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR })
      const input = { z: 1, a: [null, 1e-7, "123", AWKWARD_TEXT], [AWKWARD_TEXT]: { nested: [] } }
      const links = [{ runId: "elsewhere", sequence: 3 }]
      const trace = await recorder.record({ ...started("call-1", input), links })
      const [event] = await harness.eventsOf("run-1")
      expect(event).toEqual({
        ...trace,
        name: TraceEventName.CallStarted,
        links,
        data: { callId: "call-1", operation: "test", input },
        timestamp: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
      })
      expect(JSON.stringify(event!.data)).toBe(JSON.stringify({ callId: "call-1", operation: "test", input }))
    })

    test.each<[string, unknown]>([
      ["data of another shape", { name: TraceEventName.CallStarted, data: { callId: "c" } }],
      ["an extra field", { name: TraceEventName.CallStarted, data: { ...started("c").data, secret: "x" } }],
      ["a name that is not defined", { name: "call.paused", data: {} }],
      ["a name that every object has", { name: "constructor", data: {} }],
      ["a judgment that bypasses its check", { name: TraceEventName.JudgmentRecorded, data: { operationId: "task-1", ...unresolved(UNKNOWN) } }],
      ["a link that is not a reference", { ...started("c"), links: [{ runId: "run-1" }] }],
    ])("rejects %s and stores nothing", async (_, event) => {
      const harness = await create()
      const recorder = harness.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR })
      await expect(recorder.record(event as Parameters<TraceRecorder["record"]>[0])).rejects.toMatchObject(invalidInput)
      expect(await harness.eventsOf("run-1")).toEqual([])
    })

    test("a run cannot be continued under another task", async () => {
      const harness = await create()
      await harness.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR }).record(started("c"))
      const other = harness.recorder("run-1", { taskId: "task-2", ...INVESTIGATOR })
      await expect(other.record(started("d"))).rejects.toMatchObject(invalidInput)
      await expect(other.recordJudgment(unit(UNKNOWN), unresolved(UNKNOWN))).rejects.toMatchObject(invalidInput)
      expect(await harness.eventsOf("run-1")).toHaveLength(1)
      expect(await harness.findJudgment("task-2")).toEqual({ status: ReadStatus.NotFound })
    })

    test("of many attempts that decide at once, the first wins and the others leave nothing behind", async () => {
      const harness = await create()
      const attempts = Array.from({ length: 12 }, (_, index) => ({ runId: `run-${index}`, reason: `attempt ${index}` }))
      const settled = await Promise.allSettled(
        attempts.map(({ runId, reason }) =>
          harness.recorder(runId, { taskId: "task-1", ...INVESTIGATOR }).recordJudgment(unit(UNKNOWN), unresolved(UNKNOWN, reason)),
        ),
      )
      const won = settled.flatMap(result => (result.status === "fulfilled" ? [result.value] : []))
      const lost = settled.flatMap(result => (result.status === "rejected" ? [result.reason] : []))
      expect(won).toHaveLength(1)
      expect(lost.map(({ code }) => code)).toEqual(Array(11).fill(OperationErrorCode.AlreadyDecided))
      expect(await harness.findJudgment("task-1")).toEqual({ status: ReadStatus.Ok, value: won[0]! })
      const events = (await Promise.all(attempts.map(({ runId }) => harness.eventsOf(runId)))).flat()
      expect(events).toHaveLength(1)
      // The stored decision does not include the unit.
      expect(Object.keys(events[0]!.data as object).sort()).toEqual(["operationId", "results"])
    })

    test("a lost decision leaves no gap in its run", async () => {
      const harness = await create()
      const [first, second] = ["run-1", "run-2"].map(runId => harness.recorder(runId, { taskId: "task-1", ...INVESTIGATOR }))
      await first!.recordJudgment(unit(UNKNOWN), unresolved(UNKNOWN))
      await second!.record(started("a"))
      await expect(second!.recordJudgment(unit(UNKNOWN), unresolved(UNKNOWN))).rejects.toMatchObject({
        code: OperationErrorCode.AlreadyDecided,
      })
      expect(await second!.record(started("b"))).toEqual({ runId: "run-2", sequence: 1 })
    })

    test("only a judging role decides, and only on what its own run read", async () => {
      const world = await createWorld(await create())
      const [seed] = world.premises
      const other = await world.run({ taskId: "other", ...INVESTIGATOR }, ({ reads }) => reads.get(seed!))
      await world.run({ taskId: "decide", ...INVESTIGATOR }, async ({ context, reads }) => {
        const read = await reads.get(seed!)
        const deciding = (by: TraceRef) => context.trace.recordJudgment(unit(seed!), world.judging(seed!, world.inferring([seed!], [by])))
        await expect(deciding(other.trace)).rejects.toMatchObject(invalidInput)
        await expect(deciding({ ...read.trace, sequence: 99 })).rejects.toMatchObject(invalidInput)
        expect((await deciding(read.trace)).record.operationId).toBe("decide")
      })
      await world.run({ taskId: "maintain", ...DREAM }, async ({ context }) => {
        await expect(context.trace.recordJudgment(unit(seed!), unresolved(seed!))).rejects.toMatchObject({
          code: OperationErrorCode.Forbidden,
        })
      })
    })

    test("a maintenance record names its own operation and completed reads of its own run", async () => {
      const world = await createWorld(await create())
      const target = world.premises[0]!
      const other = await world.run({ taskId: "other", ...DREAM }, ({ reads }) => reads.get(target))
      await world.run({ taskId: "maintain", ...DREAM }, async ({ context, reads }) => {
        const read = await reads.get(target)
        const recording = (operationId: Id, by: TraceRef) =>
          context.trace.record({
            name: TraceEventName.MaintenanceRecorded,
            data: { operationId, changes: [{ mutation: { type: "retire", target, reason: "Superseded" }, reads: [by] }] },
          })
        await expect(recording("another", read.trace)).rejects.toMatchObject(invalidInput)
        await expect(recording("maintain", other.trace)).rejects.toMatchObject(invalidInput)
        // The start of a call is not a completed read.
        await expect(recording("maintain", { ...read.trace, sequence: read.trace.sequence - 1 })).rejects.toMatchObject(invalidInput)
        expect((await recording("maintain", read.trace)).runId).toBe(context.runId)
      })
    })
  })
}

export type Instrumentation = {
  toJson(value: unknown): JsonValue
  tracedCall<T>(recorder: TraceRecorder, operation: string, input: unknown, call: () => Promise<T>): Promise<Traced<T>>
  traceReads(read: CognitiveRead, recorder: TraceRecorder): TracedCognitiveRead
}

export function describeInstrumentation(name: string, instrumentation: Instrumentation, create: () => Promise<RecorderHarness>): void {
  describe(`trace instrumentation: ${name}`, () => {
    test("bytes never enter a trace, whatever kind of array holds them", () => {
      const bytes = new Uint8Array([115, 101, 99])
      const value = { ref: { source_id: "S-1" }, bytes, nested: { buffer: Buffer.from(bytes) }, text: "kept" }
      expect(instrumentation.toJson(value)).toEqual({ ref: { source_id: "S-1" }, nested: {}, text: "kept" })
      expect(instrumentation.toJson(undefined)).toBeNull()
    })

    test("records a read so that it can serve as evidence, and a failure beside it", async () => {
      const harness = await create()
      const world = await createWorld(harness)
      const recorder = harness.recorder("reading", { taskId: "reading", ...INVESTIGATOR })
      const reads = instrumentation.traceReads(new SimulatedRead(world.core), recorder)
      const { result, trace } = await reads.readSource({ source_id: "S-1", locator: "L1" })
      expect(result).toMatchObject({ value: { bytes: expect.any(Uint8Array) } })
      await expect(reads.invoke("cluster", null)).rejects.toMatchObject({ code: OperationErrorCode.UnsupportedCapability })

      const events = await harness.eventsOf("reading")
      expect(referencesIn(events[trace.sequence]!)).toMatchObject({
        sources: [{ ref: { source_id: "S-1", locator: "L1" }, complete: true }],
      })
      expect(events.map(({ name }) => name)).toEqual(["call.started", "call.ended", "call.started", "call.ended"])
      expect(events[3]).toMatchObject({ data: { output: null, failure: { code: OperationErrorCode.UnsupportedCapability } } })
    })

    test("a call that a bug ends stays unfinished, and the trace does not repeat the message", async () => {
      const harness = await create()
      const recorder = harness.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR })
      const failing = instrumentation.tracedCall(recorder, "test", null, () => Promise.reject(new Error("hunter2")))
      await expect(failing).rejects.toThrow("hunter2")
      const events = await harness.eventsOf("run-1")
      expect(events.map(({ name }) => name)).toEqual([TraceEventName.CallStarted])
      expect(JSON.stringify(events)).not.toContain("hunter2")
    })
  })
}

type Step = { context: ExecutionContext; reads: TracedCognitiveRead }
type Invocation = Pick<ExecutionContext, "taskId" | "actor"> & { causes?: Id[]; attempt?: number }

function simulatedCanonical() {
  const core = new SimulatedCore()
  return { core, facts: simulatedFacts(core) }
}

// SIMULATED. A person wrote every claim and decision below. Three captures are admitted, S-1 to S-3.
export async function createWorld(harness: RecorderHarness) {
  const { core, facts: undamaged } = harness.canonical ?? simulatedCanonical()
  const index = new SimulatedRead(core)
  const desk = new RecordingReviewDesk()
  const facts = new DamagedFacts(undamaged)
  const reviews = new SimulatedReplies(desk)

  async function run<T>({ attempt = 1, causes = [], ...invocation }: Invocation, work: (step: Step) => Promise<T>): Promise<T> {
    const context = simulatedExecution({ ...invocation, causes, attempt, trace: harness })
    const { taskId, actor, budget, trace } = context
    await trace.record({ name: TraceEventName.RunStarted, data: { invocation: { taskId, causes, actor, budget } } })
    const result = await work({ context, reads: traceReads(index, trace) })
    await trace.record({ name: TraceEventName.RunEnded, data: { status: "completed", failure: null } })
    return result
  }

  async function commit(
    { taskId: operation_id, actor, causes }: ExecutionContext,
    request: Pick<MutationBatch, "mutations" | "sources">,
  ): Promise<Commit> {
    const result = await core.commit({ operation_id, actor, causes, ...request }, { actor })
    if (result.status !== MutationStatus.Committed) throw new Error(JSON.stringify(result))
    return result.commit
  }

  const admit = (invocation: Omit<Invocation, "actor">, sourceId: Id, overrides: Partial<BeliefDraft> = {}) =>
    run({ ...invocation, ...as(ActorKind.Provider) }, async ({ context }) => {
      const basis = { source_refs: [{ source_id: sourceId, locator: "L1" }], premise_refs: [], reason: `Line 1 of ${sourceId}` }
      const admitted = await commit(context, {
        sources: [prepared(sourceId, `publishing ${sourceId}\nsecond line\n`)],
        mutations: [{ type: "create", draft: draft({ subject: `Publishing ${sourceId}`, basis, ...overrides }) }],
      })
      return admitted.changes[0]!.after
    })

  const inferring = (premise_refs: BeliefRef[], reads: TraceRef[], claim = "They differ"): JudgmentOutput => ({
    type: "inferred",
    draft: draft({ kind: "inferred", state: "open", claim, basis: { source_refs: [], premise_refs, reason: `Compared: ${claim}` } }),
    reads,
  })
  const asking = (outputIndex: number): JudgmentOutput => ({
    type: "review",
    intent: { target: { outputIndex }, question: "Is it intended?", reason: "It matters", delivery: "board" },
    reads: [],
  })
  const judging = (seed: BeliefRef, ...outputs: JudgmentOutput[]): Judgment => ({
    results: [{ seed, status: SeedStatus.Covered, outputs }],
  })

  // Records the judgment, commits what it creates and publishes its questions.
  async function decide(context: ExecutionContext, judgment: Judgment) {
    const recorded = await context.trace.recordJudgment(unit(...judgment.results.map(({ seed }) => seed)), judgment)
    const mutations = createsOf(recorded.record)
    const committed = mutations.length > 0 ? await commit(context, { mutations }) : null
    const published = await desk.publish({ judgment: recorded.trace, record: recorded.record, commit: committed })
    return { ...recorded, commit: committed, reviews: published }
  }

  const premises: BeliefRef[] = []
  for (const id of ["S-1", "S-2", "S-3"]) premises.push(await admit({ taskId: `admit-${id}` }, id))
  return { core, index, desk, facts, reviews, premises, run, commit, admit, inferring, asking, judging, decide }
}
export type World = Awaited<ReturnType<typeof createWorld>>

// One run with two seeds. Each gets its own inference and the first one a question about it. A person answers it, and a
// later run rests on the answer.
export async function createHistory(harness: RecorderHarness) {
  const world = await createWorld(harness)
  const [first, second, third] = world.premises as [BeliefRef, BeliefRef, BeliefRef]
  const { run, decide, inferring, asking, judging, admit } = world

  const asked = await run({ taskId: "investigate-1", causes: ["admit-S-1", "admit-S-2"], ...INVESTIGATOR }, async ({ context, reads }) => {
    const [search, one, two] = await Promise.all([reads.search({ text: "publishing" }), reads.get(first), reads.get(second)])
    await expect(reads.invoke("cluster", null)).rejects.toMatchObject({ code: OperationErrorCode.UnsupportedCapability })
    const results = [
      ...judging(first, inferring([first], [search.trace, one.trace], "about the first"), asking(0)).results,
      ...judging(second, inferring([second], [two.trace], "about the second")).results,
    ]
    return { ...(await decide(context, { results })), reads: { search: search.trace, one: one.trace, two: two.trace } }
  })
  const review = asked.reviews[0]!
  const inferences = asked.commit!.changes.map(({ after }) => after) as [BeliefRef, BeliefRef]

  const answer = await admit({ taskId: "reply-1", causes: ["investigate-1"] }, "S-reply", { kind: "asserted", claim: "It is intended" })
  const author = { kind: ActorKind.Human, id: "ana" }
  const admitted = { sources: [{ source_id: "S-reply" }], beliefs: [answer] }
  world.reviews.reply(review.id, { submissionId: "submission-1", author, content: "It is intended", admitted })

  const later = await run({ taskId: "investigate-2", causes: ["reply-1"], ...INVESTIGATOR }, async ({ context, reads }) => {
    const [seed, stated] = [await reads.get(third), await reads.get(answer)]
    return decide(context, judging(third, inferring([third, answer], [seed.trace, stated.trace], "follows the answer")))
  })
  return { ...world, first, second, third, asked, review, inferences, answer, conclusion: later.commit!.changes[0]!.after }
}

const keysOf = ({ beliefs }: TraceResolution) => beliefs.map(({ id, revision }) => `${id}@${revision}`).sort()
const keys = (...refs: BeliefRef[]) => refs.map(beliefKey).sort()
const runsIn = ({ events }: TraceResolution) => [...new Set(events.map(({ runId }) => runId))].sort()
const operationsIn = ({ commits }: TraceResolution) => commits.map(({ operation_id }) => operation_id).sort()

const tokens = (inputTokens: number, outputTokens: number, parts: { cached?: number; reasoning?: number } = {}) => ({
  inputTokens,
  cachedInputTokens: parts.cached ?? null,
  outputTokens,
  reasoningTokens: parts.reasoning ?? null,
  totalTokens: inputTokens + outputTokens,
})

export function describeTraceReader(name: string, create: () => Promise<ReaderHarness>): void {
  const arrange = async () => {
    const harness = await create()
    const history = await createHistory(harness)
    return { harness, ...history, reader: harness.reader(history.facts, history.reviews) }
  }

  describe(`trace reader: ${name}`, () => {
    test("each output of one judgment leads to its own revision and evidence, not to the candidates or to the other output", async () => {
      const { reader, first, second, third, inferences, asked } = await arrange()
      const [one, two] = [await reader.resolve({ belief: inferences[0] }), await reader.resolve({ belief: inferences[1] })]
      expect(keysOf(one)).toEqual(keys(inferences[0], first))
      expect(keysOf(two)).toEqual(keys(inferences[1], second))
      expect(one.sources.map(({ id }) => id)).toEqual(["S-1"])
      expect(two.sources.map(({ id }) => id)).toEqual(["S-2"])

      // The search also returned the third Belief. It stays in the recorded snapshot only.
      const search = one.events.find(({ runId, sequence }) => runId === asked.trace.runId && sequence === asked.reads.search.sequence)
      expect(referencesIn(search!)?.candidates).toContainEqual(third)
      expect(one.events).toContainEqual(expect.objectContaining({ data: expect.objectContaining({ failure: expect.objectContaining({ code: "unsupported_capability" }) }) }))
      expect(one.unavailable).toEqual([])
    })

    test("a Review, a run and a revision lead through the feedback to the roots and the original sources", async () => {
      const { reader, first, second, third, inferences, answer, conclusion, review, asked } = await arrange()
      const origins = ["admit-S-1", "admit-S-2", "investigate-1", "reply-1"]

      const ofReview = await reader.resolve({ reviewId: review.id })
      expect(keysOf(ofReview)).toEqual(keys(first, inferences[0], answer))
      expect(operationsIn(ofReview)).toEqual(origins)
      expect(ofReview.reviews).toMatchObject([{ id: review.id, replies: [{ submissionId: "submission-1" }] }])

      const ofConclusion = await reader.resolve({ belief: conclusion })
      expect(keysOf(ofConclusion)).toEqual(keys(first, third, inferences[0], answer, conclusion))
      expect(operationsIn(ofConclusion)).toEqual([...origins, "admit-S-3", "investigate-2"].sort())
      expect(ofConclusion.sources.map(({ id }) => id).sort()).toEqual(["S-1", "S-3", "S-reply"])
      expect(ofConclusion.reviews.map(({ id }) => id)).toEqual([review.id])

      const ofRun = await reader.resolve({ runId: asked.trace.runId })
      expect(keysOf(ofRun)).toEqual(keys(first, second, ...inferences, answer))
      expect(runsIn(ofRun)).toContain("simulated-run-admit-S-1-1")
      for (const { unavailable } of [ofReview, ofConclusion, ofRun]) expect(unavailable).toEqual([])
    })

    test("a cause does not lead to the other work that it triggered", async () => {
      const { reader, second } = await arrange()
      const origin = await reader.resolve({ belief: second })
      expect(operationsIn(origin)).toEqual(["admit-S-2"])
      expect(keysOf(origin)).toEqual(keys(second))
    })

    test("replays the recorded snapshots after a premise was retired and the index changed", async () => {
      const { reader, harness, facts, reviews, run, commit, index, first, inferences, review, asked } = await arrange()
      const targets = [{ reviewId: review.id }, { belief: inferences[0] }, { runId: asked.trace.runId }]
      const resolveAll = async (from: TraceReader) => {
        const resolved = []
        for (const target of targets) resolved.push(await from.resolve(target))
        return resolved
      }
      const before = await resolveAll(reader)

      await run({ taskId: "maintain-1", ...DREAM }, ({ context }) =>
        commit(context, { mutations: [{ type: "retire", target: first, reason: "Superseded" }] }),
      )
      index.holdAt(0)
      index.unavailable = true
      expect(await facts.beliefs.get(first)).toMatchObject({ value: { head: { ...first, revision: 2 } } })
      expect((await index.search({ text: "publishing" })).hits).toEqual([])
      // A new reader over the same store. No model exists in this suite.
      expect(await resolveAll(harness.reader(facts, reviews))).toEqual(before)
    })

    test("a revision that Dream made leads to its own reads, its reason and the revisions before it", async () => {
      const { reader, run, commit, first, second, inferences } = await arrange()
      const [target, other] = inferences
      const changed = await run({ taskId: "maintain-1", causes: ["investigate-1"], ...DREAM }, async ({ context, reads }) => {
        const [one, two] = [await reads.get(target), await reads.get(second)]
        const basis = { source_refs: [], premise_refs: [first, second], reason: "Both support it" }
        const revise = { type: "revise" as const, target, draft: draft({ kind: "inferred", state: "open", claim: "Both", basis }) }
        const retire = { type: "retire" as const, target: other, reason: "Covered by the other" }
        const changes = [{ mutation: revise, reads: [one.trace, two.trace] }, { mutation: retire, reads: [two.trace] }]
        await context.trace.record({ name: TraceEventName.MaintenanceRecorded, data: { operationId: "maintain-1", changes } })
        return commit(context, { mutations: changes.map(({ mutation }) => mutation) })
      })
      const [revised, retired] = changed.changes.map(({ after }) => after) as [BeliefRef, BeliefRef]
      expect(keysOf(await reader.resolve({ belief: revised }))).toEqual(keys(revised, target, first, second))
      const ofRetired = await reader.resolve({ belief: retired })
      expect(keysOf(ofRetired)).toEqual(keys(retired, other, second))
      expect(ofRetired.beliefs).toContainEqual(expect.objectContaining({ state: "retired", retirement_reason: "Covered by the other" }))
    })

    test("lists what was referenced and not found, and still returns the rest", async () => {
      const { reader, facts, reviews, first, third, answer, conclusion, review, harness } = await arrange()
      facts.lost.add(beliefKey(answer)).add("S-3")
      const partial = await reader.resolve({ belief: conclusion })
      expect(partial.unavailable).toHaveLength(2)
      expect(partial.unavailable).toContainEqual({ belief: answer })
      expect(partial.unavailable).toContainEqual({ source_id: "S-3", locator: "L1" })
      expect(keysOf(partial)).toEqual(keys(conclusion, third))

      reviews.lost.add(review.id)
      const nothing = { events: [], beliefs: [], sources: [], commits: [], reviews: [] }
      const targets = [{ reviewId: review.id }, { reviewId: "R-404" }, { belief: UNKNOWN }, { runId: "run-404" }]
      for (const target of targets) {
        expect(await reader.resolve(target)).toEqual({ ...nothing, unavailable: [target] })
      }

      const missing = { runId: "simulated-run-link-1", sequence: 99 }
      const recorder = harness.recorder("simulated-run-link-1", { taskId: "link-1", ...INVESTIGATOR })
      await recorder.record({ ...started("c"), links: [missing, { runId: "run-404", sequence: 0 }] })
      const linked = await reader.resolve({ runId: "simulated-run-link-1" })
      expect(linked.unavailable).toEqual([missing, { runId: "run-404", sequence: 0 }])
      expect(linked.events).toHaveLength(1)
      expect((await reader.resolve({ belief: first })).unavailable).toEqual([])
    })

    test("a Review whose recorded judgment is gone says so", async () => {
      const { harness, facts, desk, review } = await arrange()
      const judgment = { runId: "run-404", sequence: 7 }
      const elsewhere = {
        findByOperation: (id: Id) => desk.findByOperation(id),
        get: async () => ({ status: ReadStatus.Ok, value: { ...review, judgment } }),
      }
      const resolved = await harness.reader(facts, elsewhere).resolve({ reviewId: review.id })
      expect(resolved.unavailable).toEqual([judgment])
      expect(keysOf(resolved)).toContain(beliefKey(review.target))
    })

    test("a run shows the evidence of a decision without outputs, of a question about an old Belief and of a seed nobody cited", async () => {
      const { reader, run, decide, judging, inferring, first, second, third, admit } = await arrange()
      const seeds = [await admit({ taskId: "admit-4" }, "S-4"), await admit({ taskId: "admit-5" }, "S-5")] as const
      const decided = await run({ taskId: "investigate-3", ...INVESTIGATOR }, async ({ context, reads }) => {
        const [one, two, three] = [await reads.get(first), await reads.get(second), await reads.get(third)]
        const basisOn = (ref: BeliefRef) => ({ source_refs: [], premise_refs: [ref], reason: "It explains the difference" })
        const question: JudgmentOutput = {
          type: "review",
          intent: { target: { ref: third }, question: "Still true?", reason: "It is old", delivery: "board" },
          basis: basisOn(second),
          reads: [two.trace, three.trace],
        }
        return decide(context, {
          results: [
            { seed: seeds[0], status: SeedStatus.Covered, outputs: [], basis: basisOn(first), reads: [one.trace] },
            { seed: seeds[1], status: SeedStatus.Covered, outputs: [question, ...judging(seeds[1], inferring([second], [two.trace])).results[0]!.outputs] },
          ],
        })
      })
      const created = decided.commit!.changes[0]!.after
      const ofRun = await reader.resolve({ runId: decided.trace.runId })
      expect(keysOf(ofRun)).toEqual(keys(...seeds, first, second, third, created))
      expect(keysOf(await reader.resolve({ reviewId: decided.reviews[0]!.id }))).toEqual(keys(seeds[1], second, third))
      expect(keysOf(await reader.resolve({ belief: created }))).toEqual(keys(seeds[1], second, created))
    })

    test("a question that was recorded but not published shows what it is about", async () => {
      const { reader, run, first, second, third } = await arrange()
      const { trace } = await run({ taskId: "investigate-3", ...INVESTIGATOR }, async ({ context, reads }) => {
        const opened = [(await reads.get(second)).trace, (await reads.get(third)).trace]
        const question: JudgmentOutput = {
          type: "review",
          intent: { target: { ref: third }, question: "Still true?", reason: "It is old", delivery: "board" },
          basis: { source_refs: [], premise_refs: [second], reason: "It says otherwise" },
          reads: opened,
        }
        const results = [{ seed: first, status: SeedStatus.Covered, outputs: [question] }]
        return context.trace.recordJudgment(unit(first), { results })
      })
      const resolved = await reader.resolve({ runId: trace.runId })
      expect(keysOf(resolved)).toEqual(keys(first, second, third))
      expect(resolved.reviews).toEqual([])
    })

    test("maintenance that was never written still shows what it wanted to change and why", async () => {
      const { reader, run, first, second } = await arrange()
      await run({ taskId: "maintain-1", ...DREAM }, async ({ context, reads }) => {
        const { trace } = await reads.get(first)
        const retire = { type: "retire" as const, target: first, reason: "Superseded" }
        const basis = { source_refs: [], premise_refs: [second], reason: "It covers both" }
        const create = { type: "create" as const, draft: draft({ kind: "inferred", basis }) }
        const changes = [retire, create].map(mutation => ({ mutation, reads: [trace] }))
        await context.trace.record({ name: TraceEventName.MaintenanceRecorded, data: { operationId: "maintain-1", changes } })
      })
      const resolved = await reader.resolve({ runId: "simulated-run-maintain-1-1" })
      expect(keysOf(resolved)).toEqual(keys(first, second))
      expect(operationsIn(resolved)).toEqual(["admit-S-1", "admit-S-2"])
    })

    test("ends on premises that form a cycle", async () => {
      const { reader, facts, first, second } = await arrange()
      for (const [ref, premise] of [[first, second], [second, first]] as const) {
        const read = await facts.beliefs.get(ref)
        if (read.status !== ReadStatus.Ok) throw new Error(read.status)
        const basis = { ...read.value.belief.basis, premise_refs: [premise, ref] }
        facts.altered.set(beliefKey(ref), { ...read.value.belief, basis })
      }
      expect(keysOf(await reader.resolve({ belief: first }))).toEqual(keys(first, second))
    })

    test("ends on operations that cause each other", async () => {
      const { reader, run } = await arrange()
      await run({ taskId: "a", causes: ["b"], ...INVESTIGATOR }, async () => {})
      await run({ taskId: "b", causes: ["a"], ...INVESTIGATOR }, async () => {})
      expect(runsIn(await reader.resolve({ runId: "simulated-run-a-1" }))).toEqual(["simulated-run-a-1", "simulated-run-b-1"])
    })

    test("a resumed operation shows the attempt that decided and the one that finished it", async () => {
      const { reader, harness, run, decide, judging, third, inferring } = await arrange()
      const invocation = { taskId: "investigate-3", causes: ["admit-S-3"], ...INVESTIGATOR }
      const stopped = run(invocation, async ({ context, reads }) => {
        const { trace } = await reads.get(third)
        await context.trace.recordJudgment(unit(third), judging(third, inferring([third], [trace])))
        throw new Error("process stopped")
      })
      await expect(stopped).rejects.toThrow("process stopped")
      const recovered = await harness.findJudgment("investigate-3")
      if (recovered.status !== ReadStatus.Ok) throw new Error(recovered.status)
      await run({ ...invocation, attempt: 2 }, async ({ context }) => {
        await expect(decide(context, unresolved(third))).rejects.toMatchObject({ code: OperationErrorCode.AlreadyDecided })
      })
      for (const attempt of [1, 2]) {
        const resolved = await reader.resolve({ runId: `simulated-run-investigate-3-${attempt}` })
        expect(runsIn(resolved)).toEqual(["simulated-run-admit-S-3-1", "simulated-run-investigate-3-1", "simulated-run-investigate-3-2"])
        expect(keysOf(resolved)).toEqual(keys(third))
      }
    })
  })

  describe(`trace usage: ${name}`, () => {
    const MODEL = "simulated/one"
    type Call = { callId: string; model: ModelCharge; failure?: OperationErrorCode; output?: JsonValue }
    // SIMULATED. The shapes that the gateway records, with made-up numbers.
    async function recording(calls: Call[]) {
      const harness = await create()
      const world = await createWorld(harness)
      const recorder = harness.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR })
      await recorder.record({ ...started("read"), data: { callId: "read", operation: "read.get", input: null } })
      await recorder.record({ name: TraceEventName.CallEnded, data: { callId: "read", output: null, failure: null } })
      for (const [index, { callId, model, failure, output = null }] of calls.entries()) {
        const input = { profile: "judge", model: MODEL, attempt: index + 1, instructions: "Simulated", messages: [] }
        await recorder.record({ name: TraceEventName.CallStarted, data: { callId, operation: "model.generate", input } })
        const data = { callId, output, failure: failure ? new OperationError(failure, "Simulated").toFailure() : null, model }
        await recorder.record({ name: TraceEventName.CallEnded, data })
      }
      return { reader: harness.reader(world.facts, world.reviews), recorder, harness }
    }
    const charge = (usage: ModelCharge["usage"], model = MODEL): ModelCharge => ({ model, usage })

    test.each<[string, Call[], object[]]>([
      [
        "a successful call",
        [{ callId: "a", model: charge(tokens(80, 20, { cached: 30, reasoning: 5 })), output: { content: "ok" } }],
        [{ model: MODEL, calls: 1, usage: tokens(80, 20, { cached: 30, reasoning: 5 }) }],
      ],
      [
        "a failed attempt and the retry that succeeds",
        [
          { callId: "a", model: charge(tokens(80, 0, { cached: 0, reasoning: 0 })), failure: "malformed_output", output: { content: "{" } },
          { callId: "b", model: charge(tokens(80, 20, { cached: 60, reasoning: 5 })) },
        ],
        [{ model: MODEL, calls: 2, usage: tokens(160, 20, { cached: 60, reasoning: 5 }) }],
      ],
      ["a call that was cancelled", [{ callId: "a", model: charge(null), failure: "cancelled" }], [{ model: MODEL, calls: 1, usage: null }]],
      [
        "a failed call with usage",
        [{ callId: "a", model: charge(tokens(80, 3)), failure: "refused" }],
        [{ model: MODEL, calls: 1, usage: tokens(80, 3) }],
      ],
      [
        "one unknown total among known ones",
        [{ callId: "a", model: charge(tokens(80, 20)) }, { callId: "b", model: charge(null) }],
        [{ model: MODEL, calls: 2, usage: null }],
      ],
      [
        "one unknown breakdown among known ones",
        [{ callId: "a", model: charge(tokens(80, 20, { cached: 10, reasoning: 5 })) }, { callId: "b", model: charge(tokens(10, 5, { cached: 2 })) }],
        [{ model: MODEL, calls: 2, usage: tokens(90, 25, { cached: 12 }) }],
      ],
      [
        "a call whose end was recorded twice",
        [{ callId: "a", model: charge(tokens(80, 20)) }, { callId: "a", model: charge(tokens(80, 20)) }],
        [{ model: MODEL, calls: 1, usage: tokens(80, 20) }],
      ],
      [
        "two models, one of them without usage",
        [{ callId: "a", model: charge(tokens(80, 20)) }, { callId: "b", model: charge(null, "simulated/two") }],
        [{ model: MODEL, calls: 1, usage: tokens(80, 20) }, { model: "simulated/two", calls: 1, usage: null }],
      ],
      [
        "estimates for every call",
        [
          { callId: "a", model: { ...charge(tokens(80, 20)), estimatedCost: 0.25 } },
          { callId: "b", model: { ...charge(tokens(80, 20)), estimatedCost: 0.5 } },
        ],
        [{ model: MODEL, calls: 2, usage: tokens(160, 40), estimatedCost: 0.75 }],
      ],
      [
        "an estimate for only one call",
        [{ callId: "a", model: { ...charge(tokens(80, 20)), estimatedCost: 0.25 } }, { callId: "b", model: charge(tokens(80, 20)) }],
        [{ model: MODEL, calls: 2, usage: tokens(160, 40) }],
      ],
      ["no model call", [], []],
    ])("adds up %s", async (_, calls, expected) => {
      const { reader } = await recording(calls)
      expect(await reader.usage("run-1")).toEqual(expected.map(entry => ({ runId: "run-1", ...entry })) as never)
    })

    test("reading a trace adds nothing to it, and a run that does not exist is an error", async () => {
      const { reader, harness } = await recording([{ callId: "a", model: charge(tokens(80, 20)) }])
      const before = { events: await harness.eventsOf("run-1"), usage: await reader.usage("run-1") }
      for (let time = 0; time < 3; time++) await reader.resolve({ runId: "run-1" })
      expect({ events: await harness.eventsOf("run-1"), usage: await reader.usage("run-1") }).toEqual(before)
      await expect(reader.usage("run-404")).rejects.toMatchObject(invalidInput)
    })
  })
}

import { expect, test } from "bun:test"
import {
  ActorKind,
  beliefKey,
  type BeliefRef,
  createsOf,
  SeedStatus,
  TraceEventName,
  TraceResolution,
} from "../../contracts"
import {
  createTraceReader,
  createTraceRecorder,
  explain,
  findMissingLinks,
  findUnfinishedCalls,
  toJson,
  tracedCall,
  traceReads,
  type TraceStore,
} from "../../src/modules/trace"
import {
  createHistory,
  createWorld,
  describeInstrumentation,
  describeTraceReader,
  describeTraceRecorder,
  type ReaderHarness,
  type RecorderHarness,
} from "../conformance/trace"
import { SimulatedFacts } from "../doubles/canonical-facts"
import { SimulatedCore } from "../doubles/cognitive-core"
import * as double from "../doubles/execution"
import { RecordingReviewDesk } from "../doubles/interaction"
import { as } from "./examples"
import { createMemoryTraceStore } from "./memory-trace-store"

const INVESTIGATOR = as(ActorKind.Investigator)
const DREAM = as(ActorKind.Dream)

async function simulated(): Promise<RecorderHarness> {
  const trace = new double.SimulatedTrace()
  return {
    recorder: (runId, run) => trace.recorder(runId, run),
    eventsOf: async runId => trace.eventsOf(runId),
    findJudgment: operationId => trace.findJudgment(operationId),
  }
}

function harnessOf(store: TraceStore): ReaderHarness {
  const reader: ReaderHarness["reader"] = (facts, reviews) => createTraceReader({ store, facts, reviews })
  const unused = new SimulatedFacts(new SimulatedCore())
  return {
    recorder: (runId, run) => createTraceRecorder({ store }, { runId, ...run }),
    eventsOf: async runId => (await store.findRun(runId))?.events ?? [],
    findJudgment: operationId => reader(unused, new RecordingReviewDesk()).findJudgment(operationId),
    reader,
  }
}

const inMemory = async () => harnessOf(createMemoryTraceStore())

describeTraceRecorder("SimulatedTrace", simulated)
describeTraceRecorder("in memory", inMemory)
describeInstrumentation("double", double, simulated)
describeInstrumentation("module", { toJson, tracedCall, traceReads }, inMemory)
describeTraceReader("in memory", inMemory)

async function history() {
  const harness = await inMemory()
  const world = await createHistory(harness)
  return { harness, ...world, reader: harness.reader(world.facts, world.reviews) }
}

test("explains a Belief from its resolution alone", async () => {
  const { reader, conclusion, inferences, first, third, answer } = await history()
  const explained = explain(conclusion, await reader.resolve({ belief: conclusion }))!
  expect(explained.belief).toMatchObject({ claim: "follows the answer", basis: { reason: "Compared: follows the answer" } })
  const cited = Object.entries(explained.cited).map(([kind, beliefs]) => [kind, beliefs.map(({ id }) => id)])
  expect(cited).toEqual([["observed", [third.belief_id]], ["asserted", [answer.belief_id]], ["inferred", []]])
  expect(explained.sources).toMatchObject([
    { ref: { source_id: "S-3", locator: "L1" }, source: { origin: { location: "example/S-3" } } },
    { ref: { source_id: "S-reply", locator: "L1" } },
  ])
  expect(explained.unknowns).toEqual({ searched: [], cut: [], unavailable: [], missing: [] })

  const searched = explain(inferences[0], await reader.resolve({ belief: inferences[0] }))!
  expect(searched.cited.observed.map(({ id }) => id)).toEqual([first.belief_id])
  expect(searched.unknowns.searched).toEqual([
    {
      projection: "simulated-term-overlap",
      checkpoint: 3,
      status: "ready",
      coverage: "Every head as of commit 3",
      limitations: ["Simulated: matches exact words only"],
    },
  ])
})

test("an explanation shows gaps instead of filling them", async () => {
  const { reader, facts, conclusion, answer, third, run, decide, judging, inferring } = await history()
  expect(explain({ belief_id: "B-404", revision: 1 }, await reader.resolve({ belief: conclusion }))).toBeNull()

  const committed = await run({ taskId: "investigate-3", causes: ["elsewhere"], ...INVESTIGATOR }, async ({ context, reads }) => {
    const [opened, cut] = [await reads.get(third), await reads.readSource({ source_id: "S-1" }, { maxBytes: 3 })]
    return decide(context, judging(third, inferring([third], [opened.trace, cut.trace])))
  })
  const ref = committed.commit!.changes[0]!.after
  expect(explain(ref, await reader.resolve({ belief: ref }))!.unknowns).toEqual({
    searched: [],
    cut: [{ source_id: "S-1" }],
    unavailable: [],
    missing: [{ operationId: "elsewhere", missing: "operation" }],
  })

  facts.lost.add(beliefKey(answer))
  const partial = explain(conclusion, await reader.resolve({ belief: conclusion }))!
  expect(partial.cited.asserted).toEqual([])
  expect(partial.unknowns.unavailable).toEqual([{ belief: answer }])
})

test("names an operation that is expected and missing, and not one that created nothing", async () => {
  const { reader, facts, reviews, review, inferences, asked, third, run, decide, admit } = await history()
  const missingIn = async (target: Parameters<typeof reader.resolve>[0]) => findMissingLinks(await reader.resolve(target))
  expect(await missingIn({ runId: asked.trace.runId })).toEqual([])

  const quiet = { results: [{ seed: third, status: SeedStatus.Covered, outputs: [] }] }
  await run({ taskId: "quiet", causes: ["admit-S-3"], ...INVESTIGATOR }, ({ context }) => decide(context, quiet))
  await run({ taskId: "idle", causes: ["quiet"], ...DREAM }, async () => {})
  expect(await missingIn({ runId: "simulated-run-idle-1" })).toEqual([])

  const orphan = await admit({ taskId: "admit-late", causes: ["gone"] }, "S-late")
  expect(await missingIn({ belief: orphan })).toEqual([{ operationId: "gone", missing: "operation" }])

  reviews.lost.add(review.id)
  expect(await missingIn({ runId: asked.trace.runId })).toEqual([{ operationId: "investigate-1", missing: "reviews" }])
  facts.lost.add("investigate-1")
  expect(await missingIn({ belief: inferences[0] })).toEqual([{ belief: inferences[0], missing: "commit" }])
  expect(await missingIn({ runId: asked.trace.runId })).toEqual([
    { operationId: "investigate-1", missing: "commit" },
    { operationId: "investigate-1", missing: "reviews" },
  ])
})

test("a commit without a recorded decision that fits it is reported, and nothing is guessed", async () => {
  const harness = await inMemory()
  const world = await createWorld(harness)
  const reader = harness.reader(world.facts, world.reviews)
  const { run, commit, premises, inferring, judging } = world
  const [first, second, third] = premises as [BeliefRef, BeliefRef, BeliefRef]
  const retiring = (target: BeliefRef) => ({ type: "retire" as const, target, reason: "Superseded" })

  const unrecorded = await run({ taskId: "maintain-1", causes: ["admit-S-2"], ...DREAM }, ({ context }) =>
    commit(context, { mutations: [retiring(first)] }),
  )
  const lost = createTraceReader({ store: createMemoryTraceStore(), facts: world.facts, reviews: world.reviews })
  const resolved = await lost.resolve({ belief: unrecorded.changes[0]!.after })
  expect(resolved.events).toEqual([])
  expect(resolved.commits.map(({ operation_id }) => operation_id)).toContain("admit-S-2")
  expect(findMissingLinks(resolved)).toEqual([{ operationId: "maintain-1", missing: "decision" }])

  const other = await run({ taskId: "maintain-2", ...DREAM }, async ({ context, reads }) => {
    const { trace } = await reads.get(third)
    const changes = [{ mutation: retiring(third), reads: [trace] }]
    await context.trace.record({ name: TraceEventName.MaintenanceRecorded, data: { operationId: "maintain-2", changes } })
    return commit(context, { mutations: [retiring(second)] })
  })
  const fewer = await run({ taskId: "investigate-1", ...INVESTIGATOR }, async ({ context, reads }) => {
    const { trace } = await reads.get(third)
    const outputs = [inferring([third], [trace], "one"), inferring([third], [trace], "two")]
    const { record } = await context.trace.recordJudgment({ seeds: [third], minWatermark: 0 }, judging(third, ...outputs))
    return commit(context, { mutations: createsOf(record).slice(0, 1) })
  })
  for (const { operation_id, changes } of [other, fewer]) {
    const found = await reader.resolve({ belief: changes[0]!.after })
    expect(findMissingLinks(found)).toEqual([{ operationId: operation_id, missing: "decision" }])
  }
})

test("a recorded read that is gone is listed as unavailable", async () => {
  const store = createMemoryTraceStore()
  const history = await createHistory(harnessOf(store))
  const { one } = history.asked.reads
  const damaged: TraceStore = {
    ...store,
    async findRun(runId) {
      const run = await store.findRun(runId)
      return run && { ...run, events: run.events.filter(({ sequence }) => runId !== one.runId || sequence !== one.sequence) }
    },
  }
  const reader = createTraceReader({ store: damaged, facts: history.facts, reviews: history.reviews })
  for (const target of [{ belief: history.inferences[0] }, { reviewId: history.review.id }]) {
    expect((await reader.resolve(target)).unavailable).toEqual([one])
  }
})

test("a call that never ended stays visible although usage cannot count it", async () => {
  const { harness, reader } = await history()
  const recorder = harness.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR })
  const start = (callId: string) =>
    recorder.record({ name: TraceEventName.CallStarted, data: { callId, operation: "model.generate", input: null } })
  await start("ended")
  await recorder.record({ name: TraceEventName.CallEnded, data: { callId: "ended", output: null, failure: null } })
  const open = await start("open")
  const { events } = await reader.resolve({ runId: "run-1" })
  expect(findUnfinishedCalls(events)).toMatchObject([open])
  expect(await reader.usage("run-1")).toEqual([])
})

test("an event of a later version is returned as it is", async () => {
  const store = createMemoryTraceStore()
  const world = await createWorld(await inMemory())
  const later = { timestamp: "2026-01-01T00:00:00.000Z", name: "call.paused", links: [], data: { anything: [1] } }
  await store.append({ runId: "run-1", taskId: "task-1" }, later)
  const resolved = await createTraceReader({ store, facts: world.facts, reviews: world.reviews }).resolve({ runId: "run-1" })
  expect(resolved).toMatchObject({ events: [later], unavailable: [] })
  expect(TraceResolution.parse(resolved)).toEqual(resolved)
})

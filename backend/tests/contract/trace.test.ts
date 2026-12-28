import { expect, test } from "bun:test"
import {
  ActorKind,
  beliefKey,
  type BeliefRef,
  createsOf,
  MutationStatus,
  SeedStatus,
  TraceEventName,
  TraceResolution,
} from "@beliefloop/contracts"
import {
  createTraceReader,
  explain,
  findMissingLinks,
  findUnfinishedCalls,
  toJson,
} from "../../src/modules/trace"
import { productionOf } from "../../src/modules/trace/links"
import {
  createHistory,
  createWorld,
  describeInstrumentation,
  describeJudgmentSearch,
  describeTraceReader,
  describeTraceRecorder,
  maintainTwice,
  type ReaderHarness,
  type RecorderHarness,
} from "../conformance/trace"
import * as double from "../doubles/execution"
import { judgmentSearchHarness, traceHarness } from "../trace-harness"
import { as, draft } from "./examples"
import { createMemoryTraceStore } from "./memory-trace-store"

const INVESTIGATOR = as(ActorKind.Investigator)
const DREAM = as(ActorKind.Dream)

async function simulated(): Promise<RecorderHarness> {
  const trace = new double.SimulatedTrace()
  return {
    instrumentation: double,
    recorder: (runId, run) => trace.recorder(runId, run),
    eventsOf: async runId => trace.eventsOf(runId),
    findJudgment: operationId => trace.findJudgment(operationId),
  }
}

async function inMemory(): Promise<ReaderHarness> {
  const store = createMemoryTraceStore()
  return traceHarness(store, store.lose)
}

describeTraceRecorder("SimulatedTrace", simulated)
describeTraceRecorder("in memory", inMemory)
describeInstrumentation("double", simulated)
describeInstrumentation("module", inMemory)
describeTraceReader("in memory", inMemory)
describeJudgmentSearch("in memory", async () => judgmentSearchHarness(createMemoryTraceStore()))

async function history() {
  const harness = await inMemory()
  const world = await createHistory(harness)
  return { harness, ...world, reader: harness.reader(world.facts, world.tickets) }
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
      coverage: "Every Belief as of commit 3",
      limitations: ["Simulated: matches exact words only"],
    },
  ])
})

test("an explanation shows gaps instead of filling them", async () => {
  const { reader, facts, conclusion, answer, third, run, decide, judging, inferring } = await history()
  expect(explain({ belief_id: "B-404" }, await reader.resolve({ belief: conclusion }))).toBeNull()

  const committed = await run({ taskId: "investigate-3", causes: ["elsewhere"], ...INVESTIGATOR }, async ({ context, reads }) => {
    const [opened, cut] = [await reads.get(third), await reads.readSource({ source_id: "S-1" }, { maxBytes: 3 })]
    return decide(context, judging(third, inferring([third], [opened.trace, cut.trace])))
  })
  const ref = committed.commit!.changes[0]!.belief
  expect(explain(ref, await reader.resolve({ belief: ref }))!.unknowns).toEqual({
    searched: [],
    cut: [{ source_id: "S-1" }],
    unavailable: [{ operationId: "elsewhere" }],
    missing: [],
  })

  facts.lost.add(beliefKey(answer))
  const partial = explain(conclusion, await reader.resolve({ belief: conclusion }))!
  expect(partial.cited.asserted).toEqual([])
  expect(partial.unknowns.unavailable).toEqual([{ belief: answer }])
})

test("names the part of an operation that is expected and missing, and not one that created nothing", async () => {
  const { reader, facts, tickets, ticket, inferences, asked, third, run, decide, admit } = await history()
  const missingIn = async (target: Parameters<typeof reader.resolve>[0]) => findMissingLinks(await reader.resolve(target))
  expect(await missingIn({ runId: asked.trace.runId })).toEqual([])

  const quiet = { results: [{ seed: third, status: SeedStatus.Covered, outputs: [] }] }
  await run({ taskId: "quiet", causes: ["admit-S-3"], ...INVESTIGATOR }, ({ context }) => decide(context, quiet))
  await run({ taskId: "idle", causes: ["quiet"], ...DREAM }, async () => {})
  expect(await missingIn({ runId: "simulated-run-idle-1" })).toEqual([])

  const orphan = await admit({ taskId: "admit-late", causes: ["gone"] }, "S-late")
  expect(await missingIn({ belief: orphan })).toEqual([])

  tickets.lost.add(ticket.id)
  expect(await missingIn({ runId: asked.trace.runId })).toEqual([{ operationId: "investigate-1", missing: "tickets" }])
  facts.lost.add("investigate-1")
  expect(await missingIn({ belief: inferences[0] })).toEqual([{ belief: inferences[0], missing: "commit" }])
  expect(await missingIn({ runId: asked.trace.runId })).toEqual([
    { operationId: "investigate-1", missing: "commit" },
    { operationId: "investigate-1", missing: "tickets" },
  ])
})

test("a retired Belief whose retirement no commit shows is reported, although its creation is there", async () => {
  const { reader, facts, run, commit, first } = await history()
  await run({ taskId: "maintain-1", ...DREAM }, async ({ context, reads }) => {
    const mutation = { type: "retire" as const, target: first, reason: "Superseded" }
    const changes = [{ mutation, reads: [(await reads.get(first)).trace] }]
    await context.trace.record({ name: TraceEventName.MaintenanceRecorded, data: { operationId: "maintain-1", changes } })
    return commit(context, { mutations: [mutation] })
  })
  expect(findMissingLinks(await reader.resolve({ belief: first }))).toEqual([])
  facts.lost.add("maintain-1")
  const resolved = await reader.resolve({ belief: first })
  expect(resolved.commits.map(({ operation_id }) => operation_id)).toEqual(["admit-S-1"])
  expect(findMissingLinks(resolved)).toEqual([{ belief: first, missing: "commit" }])
})

test("a commit without a recorded decision that fits it is reported, and nothing is guessed", async () => {
  const harness = await inMemory()
  const world = await createWorld(harness)
  const reader = harness.reader(world.facts, world.tickets)
  const { run, commit, premises, inferring, judging } = world
  const [first, second, third] = premises as [BeliefRef, BeliefRef, BeliefRef]
  const retiring = (target: BeliefRef) => ({ type: "retire" as const, target, reason: "Superseded" })

  const unrecorded = await run({ taskId: "maintain-1", causes: ["admit-S-2"], ...DREAM }, ({ context }) =>
    commit(context, { mutations: [retiring(first)] }),
  )
  const lost = createTraceReader({ store: createMemoryTraceStore(), facts: world.facts, tickets: world.tickets })
  const resolved = await lost.resolve({ belief: unrecorded.changes[0]!.belief })
  expect(resolved.events).toEqual([])
  expect(resolved.commits.map(({ operation_id }) => operation_id)).toContain("admit-S-2")
  expect(findMissingLinks(resolved)).toContainEqual({ operationId: "maintain-1", missing: "decision" })
  expect(findMissingLinks(resolved).filter(({ missing }) => missing === "run")).toEqual([
    { operationId: "admit-S-1", missing: "run" },
    { operationId: "maintain-1", missing: "run" },
    { operationId: "admit-S-2", missing: "run" },
  ])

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
    const found = await reader.resolve({ belief: changes[0]!.belief })
    expect(findMissingLinks(found)).toEqual([{ operationId: operation_id, missing: "decision" }])
  }
})

test.each([1, 2] as const)("of two attempts that recorded other changes, the written one explains the result: attempt %i", async written => {
  const world = await history()
  const { changed, cut } = await maintainTwice(world, written, attempt => `Attempt ${attempt}`)
  const [created, retired] = changed as [BeliefRef, BeliefRef]
  expect(explain(created, await world.reader.resolve({ belief: created }))!.unknowns).toMatchObject({ cut, missing: [] })
  // The explanation of a retired Belief is about its creation, which cut nothing. Its retirement is found too.
  const resolved = await world.reader.resolve({ belief: retired })
  const explained = explain(retired, resolved)!
  expect(explained.belief.retirement).toMatchObject({ reason: `Attempt ${written}`, replaced_by: created })
  expect(explained.unknowns).toMatchObject({ cut: [], missing: [] })
  const commit = resolved.commits.find(({ operation_id }) => operation_id === "maintain-1")!
  const { reads } = productionOf(commit, 1, explained.belief, resolved.events)!
  expect(reads.map(({ runId }) => runId)).toEqual([`simulated-run-maintain-1-${written}`])
})

test("two attempts that recorded the same changes leave open which one was written", async () => {
  const world = await history()
  const { changed } = await maintainTwice(world, 2, () => "The same words")
  for (const belief of changed) {
    const { unknowns } = explain(belief, await world.reader.resolve({ belief }))!
    expect(unknowns).toMatchObject({ cut: [], missing: [{ operationId: "maintain-1", missing: "decision" }] })
  }
})

test("does not claim that an operation has no run while a run lacks the event that names its operation", async () => {
  const { harness, reader, first } = await history()
  await harness.lose({ runId: "simulated-run-admit-S-1-1", sequence: 0 })
  const resolved = await reader.resolve({ belief: first })
  expect(resolved.unavailable).toEqual([{ runId: "simulated-run-admit-S-1-1", sequence: 0 }])
  expect(findMissingLinks(resolved)).toEqual([])
})

test("follows every read that a record names, even into a run that the store never had", async () => {
  const store = createMemoryTraceStore()
  const world = await createWorld(traceHarness(store, store.lose))
  const [first, second] = world.premises as [BeliefRef, BeliefRef]
  const gone = (sequence: number) => ({ runId: "run-404", sequence })
  const basis = { source_refs: [], premise_refs: [second], reason: "Simulated" }
  const question = { target: { ref: second }, question: "Still true?", reason: "It is old", delivery: "board" }
  const outputs = [world.inferring([second], [gone(1)]), { type: "review", classification: "open_question", intent: question, basis, reads: [gone(2)] }]
  const results = [
    { seed: first, status: SeedStatus.Covered, outputs: [], basis, reads: [gone(0)] },
    { seed: second, status: SeedStatus.Covered, outputs },
  ]
  const event = (name: string, data: unknown) => ({ name, data: toJson(data), links: [], timestamp: "2026-01-01T00:00:00.000Z" })
  // The recorder would refuse these, so they go to the store directly.
  await store.appendJudgment({ runId: "run-1", taskId: "op-1" }, event("judgment.recorded", { operationId: "op-1", results }))
  const changes = [{ mutation: { type: "retire", target: first, reason: "Superseded" }, reads: [gone(3)] }]
  await store.append({ runId: "run-2", taskId: "op-2" }, event("maintenance.recorded", { operationId: "op-2", changes }))

  const reader = createTraceReader({ store, facts: world.facts, tickets: world.tickets })
  expect((await reader.resolve({ runId: "run-1" })).unavailable).toEqual([gone(0), gone(1), gone(2)])
  expect((await reader.resolve({ runId: "run-2" })).unavailable).toEqual([gone(3)])

  const investigator = as(ActorKind.Investigator)
  const written = await world.core.commit(
    { operation_id: "op-1", ...investigator, causes: [], mutations: [{ type: "create", draft: draft({ kind: "inferred", claim: "They differ", basis: { ...basis, reason: "Compared: They differ" } }) }] },
    investigator,
  )
  if (written.status !== MutationStatus.Committed) throw new Error(written.status)
  expect((await reader.resolve({ belief: written.commit.changes[0]!.belief })).unavailable).toEqual([gone(1)])
})

test("an operation that starts while it is looked up is not missing", async () => {
  const { harness, facts, tickets, run } = await history()
  await run({ taskId: "idle", causes: ["starting"], ...INVESTIGATOR }, async () => {})
  const findCommit: typeof facts.log.findCommit = async operationId => {
    const found = await facts.log.findCommit(operationId)
    if (operationId === "starting") await run({ taskId: "starting", ...INVESTIGATOR }, async () => {})
    return found
  }
  const racing = { beliefs: facts.beliefs, sources: facts.sources, log: { ...facts.log, findCommit } }
  const { unavailable } = await harness.reader(racing, tickets).resolve({ runId: "simulated-run-idle-1" })
  expect(unavailable).toEqual([])
})

test("a commit that is only a cause is also checked for its decision", async () => {
  const { reader, run, commit, admit, third } = await history()
  await run({ taskId: "maintain-1", ...DREAM }, ({ context }) =>
    commit(context, { mutations: [{ type: "retire", target: third, reason: "Superseded" }] }),
  )
  const belief = await admit({ taskId: "admit-late", causes: ["maintain-1"] }, "S-late")
  expect(findMissingLinks(await reader.resolve({ belief }))).toEqual([{ operationId: "maintain-1", missing: "decision" }])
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
  const resolved = await createTraceReader({ store, facts: world.facts, tickets: world.tickets }).resolve({ runId: "run-1" })
  expect(resolved).toMatchObject({ events: [later], unavailable: [] })
  expect(TraceResolution.parse(resolved)).toEqual(resolved)
})

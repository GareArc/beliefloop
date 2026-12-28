import { expect, test } from "bun:test"
import { ActorKind, OperationErrorCode, type TraceEvent } from "@beliefloop/contracts"
import { breakDownUsage, type UsageLine } from "../../src/modules/trace"
import { createHistory, modelCalls, recordPlannedRun, tokens } from "../conformance/trace"
import { traceHarness } from "../trace-harness"
import { as } from "./examples"
import { createMemoryTraceStore } from "./memory-trace-store"

const INVESTIGATOR = as(ActorKind.Investigator)

// SIMULATED. The events have the shapes that the gateway records, with made-up numbers. No model ran.
async function recording(...runIds: string[]) {
  const store = createMemoryTraceStore()
  const harness = traceHarness(store, store.lose)
  const history = await createHistory(harness)
  const runs = runIds.map(runId => modelCalls(harness.recorder(runId, { taskId: runId, ...INVESTIGATOR })))
  const events = async () => (await Promise.all(runIds.map(harness.eventsOf))).flat()
  return { ...history, harness, runs, events, reader: harness.reader(history.facts, history.tickets) }
}

const counter = (known: number, unknownCalls = 0) => ({ known, unknownCalls })
const spent = (input: number, cached: number, output: number, reasoning: number): UsageLine["tokens"] => ({
  inputTokens: counter(input),
  cachedInputTokens: counter(cached),
  outputTokens: counter(output),
  reasoningTokens: counter(reasoning),
  totalTokens: counter(input + output),
})
const line = (overrides: Partial<UsageLine>): UsageLine => ({
  model: "simulated/one",
  operation: "model.generate",
  purpose: null,
  calls: 1,
  failed: 0,
  unfinished: 0,
  retries: counter(0),
  tokens: spent(0, 0, 0, 0),
  ...overrides,
})
const USED = tokens(10, 5, { cached: 4, reasoning: 2 })

const shuffled = (events: TraceEvent[]) =>
  events
    .map((event, index) => ({ event, at: (index * 7) % events.length }))
    .sort((a, b) => a.at - b.at)
    .map(({ event }) => event)

test("splits one model by purpose, keeps embeddings and other models apart, and adds up to the usage of the run", async () => {
  const { runs, events, reader } = await recording("run-1")
  await recordPlannedRun(runs[0]!)
  const lines = breakDownUsage(await events())
  expect(lines).toEqual([
    line({ model: "simulated/embedding", operation: "model.embed", calls: 2, tokens: spent(6, 0, 0, 0) }),
    line({ purpose: "judgment", calls: 2, failed: 1, retries: counter(1), tokens: spent(120, 30, 20, 8) }),
    line({ purpose: "planning", tokens: spent(50, 0, 10, 4) }),
    line({ purpose: "repair", tokens: spent(70, 20, 5, 0) }),
    line({ tokens: spent(9, 1, 1, 0) }),
    line({ model: "simulated/two", purpose: "judgment", tokens: spent(7, 0, 3, 0) }),
  ])

  const usage = await reader.usage("run-1")
  expect(usage).toHaveLength(3)
  for (const { model, calls, usage: total } of usage) {
    const parts = lines.filter(part => part.model === model)
    const added = (pick: (part: UsageLine) => number) => parts.reduce((sum, part) => sum + pick(part), 0)
    expect(added(part => part.calls)).toBe(calls)
    for (const name of Object.keys(total!) as (keyof UsageLine["tokens"])[]) {
      expect(added(part => part.tokens[name].known)).toBe(total![name]!)
    }
  }
})

test("does not depend on the order of the events or on how often they are passed", async () => {
  const { runs, events } = await recording("run-1", "run-2")
  await Promise.all(runs.map(recordPlannedRun))
  const recorded = await events()
  const lines = breakDownUsage(recorded)
  expect(lines.map(({ calls }) => calls)).toEqual([4, 4, 2, 2, 2, 2])
  for (const same of [recorded.toReversed(), shuffled(recorded), [...recorded, ...shuffled(recorded)]]) {
    expect(breakDownUsage(same)).toEqual(lines)
  }
})

test("calls with the same ID in two runs are two calls", async () => {
  const { runs, events } = await recording("run-1", "run-2")
  for (const { start, end } of runs) {
    await start("same")
    await end("same", USED)
  }
  expect(breakDownUsage(await events())).toEqual([line({ calls: 2, tokens: spent(20, 8, 10, 4) })])
})

test("a start and an end that were recorded again count once", async () => {
  const { runs, events, reader } = await recording("run-1")
  const { start, end } = runs[0]!
  for (let time = 0; time < 2; time++) await start("a", { attempt: 2 })
  for (let time = 0; time < 3; time++) await end("a", USED)
  expect(breakDownUsage(await events())).toEqual([line({ retries: counter(1), tokens: spent(10, 4, 5, 2) })])
  expect(await reader.usage("run-1")).toMatchObject([{ calls: 1, usage: USED }])
})

test("of events that repeat one call with other content, the first recorded one counts", async () => {
  const { runs, events, reader } = await recording("run-1")
  const { start, end } = runs[0]!
  await start("a", { purpose: "planning" })
  await end("a", USED)
  await start("a", { purpose: "repair", attempt: 2 })
  await end("a", tokens(900, 1), { model: "simulated/two" })
  const recorded = await events()
  for (const same of [recorded, recorded.toReversed()]) {
    expect(breakDownUsage(same)).toEqual([line({ purpose: "planning", tokens: spent(10, 4, 5, 2) })])
  }
  expect(await reader.usage("run-1")).toEqual([{ runId: "run-1", model: "simulated/one", calls: 1, usage: USED }])
})

test("keeps the known part when a call failed, was cancelled, never ended or reported no details", async () => {
  const { runs, events, reader } = await recording("run-1")
  const { start, end } = runs[0]!
  for (const callId of ["used", "failed", "cancelled", "open", "partial"]) await start(callId)
  await end("used", USED)
  await end("failed", tokens(3, 0, { cached: 0, reasoning: 0 }), { failure: OperationErrorCode.Refused })
  await end("cancelled", null, { failure: OperationErrorCode.Cancelled })
  await end("partial", tokens(20, 1))
  expect(breakDownUsage(await events())).toEqual([
    line({
      calls: 5,
      failed: 2,
      unfinished: 1,
      tokens: {
        inputTokens: counter(33, 2),
        cachedInputTokens: counter(4, 3),
        outputTokens: counter(6, 2),
        reasoningTokens: counter(2, 3),
        totalTokens: counter(39, 2),
      },
    }),
  ])
  expect(await reader.usage("run-1")).toMatchObject([{ calls: 4, usage: null }])
})

test("names the model that ran, and the requested one only for a call without an end", async () => {
  const { runs, events } = await recording("run-1")
  const { start, end } = runs[0]!
  await start("a")
  await end("a", USED, { model: "simulated/actual" })
  await start("b")
  expect(breakDownUsage(await events()).map(({ model, unfinished }) => [model, unfinished])).toEqual([
    ["simulated/actual", 0],
    ["simulated/one", 1],
  ])
})

test("a call whose start was lost is counted, with its operation and attempt unknown", async () => {
  const { runs, events, harness } = await recording("run-1")
  const { start, end } = runs[0]!
  const lost = await start("a", { purpose: "planning", attempt: 2 })
  await end("a", USED)
  await harness.lose(lost)
  expect(breakDownUsage(await events())).toEqual([
    line({ operation: null, retries: counter(0, 1), tokens: spent(10, 4, 5, 2) }),
  ])
})

test("adds up a cost only where a call has an estimate", async () => {
  const { runs, events } = await recording("run-1")
  const { start, end } = runs[0]!
  await start("a", { purpose: "planning" })
  await end("a", USED, { estimatedCost: 0.25 })
  await start("b", { purpose: "planning" })
  await end("b", USED)
  await start("c", { purpose: "repair" })
  await end("c", USED)
  const [planning, repair] = breakDownUsage(await events())
  expect(planning!.estimatedCost).toEqual(counter(0.25, 1))
  expect(repair).not.toHaveProperty("estimatedCost")
})

test("adds up the costs of several runs to the same number in any order", async () => {
  const { runs, events } = await recording("run-1", "run-2", "run-3")
  for (const [index, { start, end }] of runs.entries()) {
    await start("a")
    await end("a", USED, { estimatedCost: [0.1, 0.2, 0.3][index]! })
  }
  const recorded = await events()
  expect(breakDownUsage(recorded.toReversed())).toEqual(breakDownUsage(recorded))
})

test("leaves reads out, and counts a call once however many records lead to it", async () => {
  const { reader, asked, ticket, inferences, conclusion, harness } = await recording()
  const { runId } = asked.trace
  expect(breakDownUsage((await reader.resolve({ runId })).events)).toEqual([])

  const { start, end } = modelCalls(harness.recorder(runId, { taskId: "investigate-1", ...INVESTIGATOR }))
  await start("a", { purpose: "judgment" })
  await end("a", USED)
  const targets = [{ ticketId: ticket.id }, { belief: inferences[0] }, { belief: conclusion }, { runId }]
  const resolved = await Promise.all(targets.map(target => reader.resolve(target)))
  const expected = [line({ purpose: "judgment", tokens: spent(10, 4, 5, 2) })]
  for (const { events } of resolved) expect(breakDownUsage(events)).toEqual(expected)
  expect(breakDownUsage(resolved.flatMap(({ events }) => events))).toEqual(expected)
})

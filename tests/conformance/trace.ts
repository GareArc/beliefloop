import { describe, expect, test } from "bun:test"
import {
  ActorKind,
  AdmissionStatus,
  type Belief,
  beliefKey,
  type CallScope,
  type BeliefDraft,
  type BeliefRef,
  BeliefState,
  type CognitiveRead,
  type Commit,
  createsOf,
  type ExecutionContext,
  type Id,
  type Judgment,
  type JudgmentOutput,
  type JsonValue,
  type ModelAttempt,
  type ModelCharge,
  type ModelUsage,
  type MutationBatch,
  MutationStatus,
  OperationError,
  OperationErrorCode,
  OutputType,
  outputsOf,
  PublicationStatus,
  type ReadOutcome,
  ReadStatus,
  type RecordedJudgment,
  referencesIn,
  type RunScope,
  type SearchQueryInput,
  SeedStatus,
  type Ticket,
  type TicketReader,
  type TicketRecord,
  type Traced,
  type TracedCognitiveRead,
  type TraceEvent,
  TraceEventName,
  type TraceReader,
  type TraceRecorder,
  type TraceRef,
  type TraceResolution,
} from "../../contracts"
import { observationsIn, type TraceStore } from "../../src/modules/trace"
import { as, draft, prepared } from "../contract/examples"
import { DamagedFacts, type Facts, simulatedFacts } from "../doubles/canonical-facts"
import { SimulatedCore } from "../doubles/cognitive-core"
import { SimulatedRead } from "../doubles/cognitive-read"
import { simulatedExecution } from "../doubles/execution"
import { RecordingTickets, simulatedReviewer } from "../doubles/tickets"
import type { CognitiveCore } from "./cognitive-core"

export type Instrumentation = {
  toJson(value: unknown): JsonValue
  tracedCall<T>(recorder: TraceRecorder, operation: string, input: unknown, call: () => Promise<T>): Promise<Traced<T>>
  traceReads(read: CognitiveRead, scope: RunScope): TracedCognitiveRead
}

export type RecorderHarness = {
  instrumentation: Instrumentation
  // Where the history is written and looked up. Simulated if it is left out.
  canonical?: { core: CognitiveCore; facts: Facts }
  recorder(runId: Id, run: Pick<ExecutionContext, "taskId" | "actor">): TraceRecorder
  // Empty for a run that recorded nothing.
  eventsOf(runId: Id): Promise<TraceEvent[]>
  findJudgment(operationId: Id): Promise<ReadOutcome<RecordedJudgment>>
}
export type ReaderHarness = RecorderHarness & {
  // Deletes one stored event, as damage to the storage would.
  lose(event: TraceRef): Promise<void>
  reader(facts: Facts, tickets: TicketReader): TraceReader
}

const INVESTIGATOR = as(ActorKind.Investigator)
const DREAM = as(ActorKind.Dream)
const UNKNOWN: BeliefRef = { belief_id: "B-404" }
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

    test.each([
      ["NUL in the claim", { claim: "They \u0000 differ" }],
      ["an unpaired surrogate in the claim", { claim: "They \ud800 differ" }],
      ["NUL in the reason of the Basis", { reason: "Line \u0000 1" }],
      ["an unpaired surrogate in the reason of the Basis", { reason: "Line \udc00 1" }],
    ])("a grounded judgment with %s is refused before it is recorded, and the corrected one is not", async (_, broken) => {
      const harness = await create()
      const { run, premises, judging } = await createWorld(harness)
      const seed = premises[0]!
      await run({ taskId: "decide", ...INVESTIGATOR }, async ({ context, reads }) => {
        const source = { source_id: "S-1", locator: "L1" }
        const by = [(await reads.get(seed)).trace, (await reads.readSource(source)).trace]
        const inferred = ({ claim, reason }: { claim: string; reason: string }): JudgmentOutput => ({
          type: "inferred",
          draft: draft({ kind: "inferred", claim, basis: { source_refs: [source], premise_refs: [seed], reason } }),
          reads: by,
        })
        const words = { claim: "They differ \u{1f600}", reason: "Line 1" }
        const deciding = (changed: object) =>
          context.trace.recordJudgment(unit(seed), judging(seed, inferred({ ...words, ...changed })))

        await expect(deciding(broken)).rejects.toMatchObject(invalidInput)
        expect(await harness.findJudgment("decide")).toEqual({ status: ReadStatus.NotFound })
        const names = (await harness.eventsOf(context.runId)).map(({ name }) => name)
        expect(names).toEqual(["run.started", "call.started", "call.ended", "call.started", "call.ended"])

        const recorded = await deciding({})
        expect(await harness.findJudgment("decide")).toEqual({ status: ReadStatus.Ok, value: recorded })
        expect(recorded.record.results[0]!.outputs).toEqual([inferred(words)])
      })
    })

    test("a citation still needs a read that shows it", async () => {
      const { run, premises, judging } = await createWorld(await create())
      const seed = premises[0]!
      await run({ taskId: "decide", ...INVESTIGATOR }, async ({ context, reads }) => {
        const [whole, line] = [await reads.readSource({ source_id: "S-1" }), await reads.readSource({ source_id: "S-1", locator: "L1" })]
        const citing = (locator: string | undefined, { trace }: { trace: TraceRef }) => {
          const basis = { source_refs: [{ source_id: "S-1", ...(locator && { locator }) }], premise_refs: [], reason: "Read" }
          const output: JudgmentOutput = { type: "inferred", draft: draft({ kind: "inferred", basis }), reads: [trace] }
          return context.trace.recordJudgment(unit(seed), judging(seed, output))
        }
        await expect(citing("L1", whole)).rejects.toMatchObject(invalidInput)
        await expect(citing("L2", line)).rejects.toMatchObject(invalidInput)
        await expect(citing(undefined, line)).rejects.toMatchObject(invalidInput)
        expect((await citing("L1", line)).record.operationId).toBe("decide")
      })
    })

    test("a Skeptic is held to its own rules", async () => {
      const world = await createWorld(await create())
      const [seed] = world.premises
      const deciding = (actor: ActorKind) =>
        world.run({ taskId: `decide-${actor}`, ...as(actor) }, async ({ context, reads }) => {
          const { trace } = await reads.get(seed!)
          return context.trace.recordJudgment(unit(seed!), world.judging(seed!, world.inferring([seed!], [trace]), world.asking(0)))
        })
      await expect(deciding(ActorKind.Skeptic)).rejects.toMatchObject(invalidInput)
      expect((await deciding(ActorKind.Investigator)).trace.sequence).toBe(3)
    })

    test("a run starts under its own task", async () => {
      const harness = await create()
      const recorder = harness.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR })
      const starting = (taskId: Id) => {
        const budget = { maxTokens: 1, maxModelCalls: 1, timeoutMs: 1 }
        return recorder.record({ name: TraceEventName.RunStarted, data: { invocation: { taskId, causes: [], ...INVESTIGATOR, budget } } })
      }
      await expect(starting("task-2")).rejects.toMatchObject(invalidInput)
      expect(await starting("task-1")).toEqual({ runId: "run-1", sequence: 0 })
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

const scopeOf = (harness: RecorderHarness, runId: Id): RunScope => ({
  ...simulatedExecution({ taskId: runId, ...INVESTIGATOR, trace: harness }),
  trace: harness.recorder(runId, { taskId: runId, ...INVESTIGATOR }),
})

export function describeInstrumentation(name: string, create: () => Promise<RecorderHarness>): void {
  describe(`trace instrumentation: ${name}`, () => {
    test("records what each read was asked, returns the reference of its end and passes the scope of the run on", async () => {
      const harness = await create()
      const { core, premises } = await createWorld(harness)
      const scope = scopeOf(harness, "reading")
      const scopes: unknown[] = []
      const answer = { projection: "cluster", checkpoint: 3, status: "ready" as const, coverage: "All", limitations: [], hits: [] }
      const index = new SimulatedRead(core)
      const search = index.search.bind(index)
      const paid: CognitiveRead = Object.assign(index, {
        search: (query: SearchQueryInput, given: CallScope) => (scopes.push(given), search(query)),
        invoke: async (_name: string, _input: JsonValue, given: CallScope) => (scopes.push(given), answer),
      })
      const reads = harness.instrumentation.traceReads(paid, scope)

      const source = { source_id: "S-1", locator: "L1" }
      const query = { text: "publishing", limit: 2 }
      const calls: [string, unknown, Traced<unknown>][] = [
        ["read.search", query, await reads.search(query)],
        ["read.get", premises[0], await reads.get(premises[0]!)],
        ["read.source", { ref: source, maxBytes: 3 }, await reads.readSource(source, { maxBytes: 3 })],
        ["read.capabilities", null, await reads.listCapabilities()],
        ["read.invoke", { capability: "cluster", input: { depth: 2 } }, await reads.invoke("cluster", { depth: 2 })],
      ]
      expect(scopes).toEqual([scope, scope])
      const events = await harness.eventsOf("reading")
      expect(events).toHaveLength(2 * calls.length)
      for (const [index, [operation, input, { result, trace }]] of calls.entries()) {
        const [start, end] = [events[2 * index]!, events[2 * index + 1]!]
        expect(start).toMatchObject({ name: TraceEventName.CallStarted, data: { operation, input } })
        expect(trace).toEqual({ runId: "reading", sequence: end.sequence })
        const { callId } = start.data as { callId: string }
        expect(end.data).toEqual({ callId, output: harness.instrumentation.toJson(result), failure: null })
      }
    })

    test("refuses a number that JSON cannot hold instead of recording null", async () => {
      const { instrumentation, ...harness } = await create()
      const recorder = harness.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR })
      for (const number of [NaN, Infinity, -Infinity]) {
        const called = instrumentation.tracedCall(recorder, "test", { nested: [number] }, async () => "never")
        await expect(called).rejects.toMatchObject(invalidInput)
      }
      expect(await harness.eventsOf("run-1")).toEqual([])
    })

    test("a failed call keeps its own error when its end cannot be recorded either", async () => {
      const { instrumentation, ...harness } = await create()
      const recorder = harness.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR })
      const failing: TraceRecorder = {
        ...recorder,
        record: async event => {
          if (event.name === TraceEventName.CallEnded) throw new OperationError(OperationErrorCode.Unavailable, "No database")
          return recorder.record(event)
        },
      }
      const refuse = () => Promise.reject(new OperationError(OperationErrorCode.Refused, "No"))
      await expect(instrumentation.tracedCall(failing, "test", null, refuse)).rejects.toMatchObject({ code: OperationErrorCode.Refused })
      await expect(instrumentation.tracedCall(failing, "test", null, async () => "done")).rejects.toMatchObject({
        code: OperationErrorCode.Unavailable,
      })
      expect((await harness.eventsOf("run-1")).map(({ name }) => name)).toEqual(["call.started", "call.started"])
    })

    test("a failure whose message cannot be stored exactly is recorded with its code", async () => {
      const harness = await create()
      const recorder = harness.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR })
      const messages = [AWKWARD_TEXT, " ", "plain"]
      for (const message of messages) {
        const error = new OperationError(OperationErrorCode.Refused, message)
        await expect(harness.instrumentation.tracedCall(recorder, "test", null, () => Promise.reject(error))).rejects.toBe(error)
      }
      const ends = (await harness.eventsOf("run-1")).filter(({ name }) => name === TraceEventName.CallEnded)
      expect(ends.map(({ data }) => (data as { failure: { message: string } }).failure.message)).toEqual([
        OperationErrorCode.Refused,
        OperationErrorCode.Refused,
        "plain",
      ])
    })

    test("a result keeps such text exactly", async () => {
      const harness = await create()
      const recorder = harness.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR })
      const result = { [AWKWARD_TEXT]: [AWKWARD_TEXT] }
      const { trace } = await harness.instrumentation.tracedCall(recorder, "test", result, async () => result)
      const [start, end] = await harness.eventsOf("run-1")
      expect(start!.data).toMatchObject({ input: result })
      expect(end).toMatchObject({ ...trace, data: { output: result } })
    })

    test("bytes never enter a trace, whatever kind of array holds them", async () => {
      const { instrumentation } = await create()
      const bytes = new Uint8Array([115, 101, 99])
      const value = { ref: { source_id: "S-1" }, bytes, nested: { buffer: Buffer.from(bytes) }, text: "kept" }
      expect(instrumentation.toJson(value)).toEqual({ ref: { source_id: "S-1" }, nested: {}, text: "kept" })
      expect(instrumentation.toJson(undefined)).toBeNull()
    })

    test("records a read so that it can serve as evidence, and a failure beside it", async () => {
      const harness = await create()
      const world = await createWorld(harness)
      const reads = harness.instrumentation.traceReads(new SimulatedRead(world.core), scopeOf(harness, "reading"))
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
      const failing = harness.instrumentation.tracedCall(recorder, "test", null, () => Promise.reject(new Error("hunter2")))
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

// Damages what the Tickets answer. `lost` holds the IDs of records to withhold, `altered` changes a published Ticket into
// one that no publisher would store.
class DamagedTickets implements TicketReader {
  readonly lost = new Set<Id>()
  readonly altered = new Map<Id, Partial<Ticket>>()

  constructor(private readonly tickets: TicketReader) {}

  async get(ticketId: Id): Promise<ReadOutcome<TicketRecord>> {
    const read = await this.tickets.get(ticketId)
    if (read.status !== ReadStatus.Ok || this.lost.has(ticketId)) return { status: ReadStatus.NotFound }
    return { status: ReadStatus.Ok, value: this.changed(read.value) }
  }

  async findByOperation(operationId: Id): Promise<TicketRecord[]> {
    const records = await this.tickets.findByOperation(operationId)
    return records.filter(({ ticket }) => !this.lost.has(ticket.id)).map(record => this.changed(record))
  }

  private changed(record: TicketRecord): TicketRecord {
    return { ...record, ticket: { ...record.ticket, ...this.altered.get(record.ticket.id) } }
  }
}

// SIMULATED. A person wrote every claim and decision below. Three captures are admitted, S-1 to S-3.
export async function createWorld(harness: RecorderHarness) {
  const { core, facts: undamaged } = harness.canonical ?? simulatedCanonical()
  const index = new SimulatedRead(core)
  const desk = new RecordingTickets(core)
  const facts = new DamagedFacts(undamaged)
  const tickets = new DamagedTickets(desk)

  async function run<T>({ attempt = 1, causes = [], ...invocation }: Invocation, work: (step: Step) => Promise<T>): Promise<T> {
    const context = simulatedExecution({ ...invocation, causes, attempt, trace: harness })
    const { taskId, actor, budget, trace } = context
    await trace.record({ name: TraceEventName.RunStarted, data: { invocation: { taskId, causes, actor, budget } } })
    const result = await work({ context, reads: harness.instrumentation.traceReads(index, context) })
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
      return admitted.changes[0]!.belief
    })

  const inferring = (premise_refs: BeliefRef[], reads: TraceRef[], claim = "They differ"): JudgmentOutput => ({
    type: "inferred",
    draft: draft({ kind: "inferred", claim, basis: { source_refs: [], premise_refs, reason: `Compared: ${claim}` } }),
    reads,
  })
  const asking = (outputIndex: number): JudgmentOutput => ({
    type: "review",
    classification: "open_question",
    intent: { target: { outputIndex }, question: "Is it intended?", reason: "It matters", delivery: "board" },
    reads: [],
  })
  const judging = (seed: BeliefRef, ...outputs: JudgmentOutput[]): Judgment => ({
    results: [{ seed, status: SeedStatus.Covered, outputs }],
  })

  // Reviews every question of a judgment in a run of its own, which approves it, and publishes it.
  async function publish(recorded: RecordedJudgment, committed: Commit | null): Promise<Ticket[]> {
    const { record } = recorded
    const published: Ticket[] = []
    for (const { position: output } of outputsOf(record, OutputType.Review)) {
      const candidate = { operationId: record.operationId, output }
      const taskId = `review-${record.operationId}-${output.resultIndex}-${output.outputIndex}`
      const approval = await run({ taskId, causes: [record.operationId], ...as(ActorKind.Skeptic) }, ({ context }) =>
        simulatedReviewer(index).review({ candidate, recorded, commit: committed }, context),
      )
      const result = await desk.publish({ record, proposer: INVESTIGATOR.actor, commit: committed, approval })
      if (result.status !== PublicationStatus.Published) throw new Error(JSON.stringify(result))
      published.push(result.ticket)
    }
    return published
  }

  // Records the judgment, commits what it creates and publishes its questions.
  async function decide(context: ExecutionContext, judgment: Judgment) {
    const recorded = await context.trace.recordJudgment(unit(...judgment.results.map(({ seed }) => seed)), judgment)
    const mutations = createsOf(recorded.record)
    const committed = mutations.length > 0 ? await commit(context, { mutations }) : null
    return { ...recorded, commit: committed, tickets: await publish(recorded, committed) }
  }

  const premises: BeliefRef[] = []
  for (const id of ["S-1", "S-2", "S-3"]) premises.push(await admit({ taskId: `admit-${id}` }, id))
  return { core, index, desk, facts, tickets, premises, run, commit, admit, inferring, asking, judging, publish, decide }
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
  const ticket = asked.tickets[0]!
  const inferences = asked.commit!.changes.map(({ belief }) => belief) as [BeliefRef, BeliefRef]

  const answer = await admit({ taskId: "reply-1", causes: ["investigate-1"] }, "S-reply", { kind: "asserted", claim: "It is intended" })
  const answered = await world.core.findCommit("reply-1")
  if (answered.status !== ReadStatus.Ok) throw new Error(answered.status)
  world.desk.resolve(
    { ticketId: ticket.id, resolver: { kind: ActorKind.Human, id: "ana" }, conclusion: "It is intended", discussion: [], resolvedAt: "2026-01-02T00:00:00.000Z" },
    { ticketId: ticket.id, admission: { status: AdmissionStatus.Admitted, commit: answered.value, sources: [{ source_id: "S-reply" }] } },
  )

  const later = await run({ taskId: "investigate-2", causes: ["reply-1"], ...INVESTIGATOR }, async ({ context, reads }) => {
    const [seed, stated] = [await reads.get(third), await reads.get(answer)]
    return decide(context, judging(third, inferring([third, answer], [seed.trace, stated.trace], "follows the answer")))
  })
  return { ...world, first, second, third, asked, ticket, inferences, answer, conclusion: later.commit!.changes[0]!.belief }
}

// Two attempts of one maintenance task record a correction of the same inference, and only attempt `written` commits. Each
// reads a Source of its own incompletely, which shows later whose calls were attributed.
export async function maintainTwice(history: Awaited<ReturnType<typeof createHistory>>, written: 1 | 2, wording: (attempt: number) => string) {
  const { run, commit, first, inferences } = history
  const [target] = inferences
  const sourceOf = { 1: "S-1", 2: "S-2" } as const
  let changed: BeliefRef[] = []
  for (const attempt of [1, 2] as const) {
    await run({ taskId: "maintain-1", attempt, ...DREAM }, async ({ context, reads }) => {
      const { trace } = await reads.readSource({ source_id: sourceOf[attempt] }, { maxBytes: 3 })
      const basis = { source_refs: [{ source_id: "S-1", locator: "L1" }], premise_refs: [first], reason: "Same basis" }
      const create = { type: "create" as const, draft: draft({ kind: "inferred", claim: wording(attempt), basis }) }
      const retire = { type: "retire" as const, target, reason: wording(attempt), replacement: { mutationIndex: 0 } }
      const changes = [create, retire].map(mutation => ({ mutation, reads: [trace] }))
      await context.trace.record({ name: TraceEventName.MaintenanceRecorded, data: { operationId: "maintain-1", changes } })
      if (attempt === written) changed = (await commit(context, { mutations: [create, retire] })).changes.map(({ belief }) => belief)
    })
  }
  return { changed, cut: [{ source_id: sourceOf[written] }] }
}

const keysOf = ({ beliefs }: TraceResolution) => beliefs.map(({ id }) => id).sort()
const keys = (...refs: BeliefRef[]) => refs.map(beliefKey).sort()
const runsIn = ({ events }: TraceResolution) => [...new Set(events.map(({ runId }) => runId))].sort()
const operationsIn = ({ commits }: TraceResolution) => commits.map(({ operation_id }) => operation_id).sort()

export const tokens = (inputTokens: number, outputTokens: number, parts: { cached?: number; reasoning?: number } = {}) => ({
  inputTokens,
  cachedInputTokens: parts.cached ?? null,
  outputTokens,
  reasoningTokens: parts.reasoning ?? null,
  totalTokens: inputTokens + outputTokens,
})

type AttemptOptions = Partial<ModelAttempt> & { operation?: string }
type EndOptions = { model?: string; failure?: OperationErrorCode; estimatedCost?: number }

// SIMULATED. Records the two events of a model call as the gateway does. No model runs.
export function modelCalls(recorder: TraceRecorder) {
  return {
    start: (callId: Id, { operation = "model.generate", ...attempt }: AttemptOptions = {}) => {
      const model = { model: "simulated/one", profile: "simulated", attempt: 1, purpose: null, ...attempt }
      return recorder.record({ name: TraceEventName.CallStarted, data: { callId, operation, input: null, model } })
    },
    end: (callId: Id, usage: ModelUsage | null, { model = "simulated/one", failure, ...cost }: EndOptions = {}) => {
      const failed = failure ? new OperationError(failure, "Simulated").toFailure() : null
      const data = { callId, output: null, failure: failed, model: { model, usage, ...cost } }
      return recorder.record({ name: TraceEventName.CallEnded, data })
    },
  }
}

// SIMULATED. One run whose calls overlap: it plans, searches twice, judges with one retry, repairs, asks a second model
// and makes one call without a purpose. Every count is reported.
export async function recordPlannedRun({ start, end }: ReturnType<typeof modelCalls>): Promise<void> {
  const embedding = { model: "simulated/embedding" }
  const spent = (input: number, output: number, cached = 0, reasoning = 0) => tokens(input, output, { cached, reasoning })
  await start("plan", { purpose: "planning" })
  await Promise.all(["embed-1", "embed-2"].map(callId => start(callId, { ...embedding, operation: "model.embed" })))
  await end("plan", spent(50, 10, 0, 4))
  await start("judge-1", { purpose: "judgment" })
  await Promise.all(["embed-2", "embed-1"].map(callId => end(callId, spent(3, 0), embedding)))
  await end("judge-1", spent(60, 0), { failure: OperationErrorCode.Timeout })
  await start("other", { model: "simulated/two", purpose: "judgment" })
  await start("judge-2", { purpose: "judgment", attempt: 2 })
  await start("plain")
  await end("judge-2", spent(60, 20, 30, 8))
  await start("repair", { purpose: "repair" })
  await end("plain", spent(9, 1, 1))
  await end("repair", spent(70, 5, 20))
  await end("other", spent(7, 3), { model: "simulated/two" })
}

// The search for the judgments that name a Belief, by itself: the store decides what it matches.
export function describeJudgmentSearch(name: string, create: () => Promise<TraceStore>): void {
  // SIMULATED. Goes to the store directly, so the Belief needs no commit.
  const naming = (taskId: Id, seed: Id, reason = "Out of budget"): Parameters<TraceStore["appendJudgment"]> => {
    const data = { operationId: taskId, ...unresolved({ belief_id: seed }, reason) }
    return [{ runId: `run-${taskId}`, taskId }, { name: TraceEventName.JudgmentRecorded, data, links: [], timestamp: "2026-01-01T00:00:00.000Z" }]
  }

  describe(`judgment search: ${name}`, () => {
    test("finds a Belief by its whole ID, whatever characters the ID has", async () => {
      const store = await create()
      const ids = ["B-1", "B-10", "B-1-a", "xB-1", "b-1", 'B-1"', 'say-"B-1"', "back\\slash", "back\\\\slash", "percent%", "under_score", "underXscore", "漢字\u{1f600}", "\\u6f22"]
      for (const [index, id] of ids.entries()) await store.appendJudgment(...naming(`op-${index}`, id))
      const found = async (...wanted: Id[]) => (await store.findJudgmentsNaming(wanted)).map(({ runId }) => runId).sort()
      for (const [index, id] of ids.entries()) expect([id, await found(id)]).toEqual([id, [`run-op-${index}`]])
      expect(await found("B-1", "B-10", "B-404")).toEqual(["run-op-0", "run-op-1"])
      expect(await found("B-")).toEqual([])
      expect(await found()).toEqual([])
    })

    test("a text that only looks like a reference names no Belief", async () => {
      const store = await create()
      await store.appendJudgment(...naming("quoting", "B-2", 'It said "belief_id":"B-1" and {"belief_id":"B-1"}, also B-1'))
      expect(await store.findJudgmentsNaming(["B-1"])).toEqual([])
      expect(await store.findJudgmentsNaming(["B-2"])).toHaveLength(1)
    })
  })
}

export function describeTraceReader(name: string, create: () => Promise<ReaderHarness>): void {
  const arrange = async () => {
    const harness = await create()
    const history = await createHistory(harness)
    return { harness, ...history, reader: harness.reader(history.facts, history.tickets) }
  }

  describe(`trace reader: ${name}`, () => {
    test("each output of one judgment leads to its own Belief and evidence, not to the candidates or to the other output", async () => {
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

    test("a Ticket, a run and a Belief lead through the feedback to the roots and the original sources", async () => {
      const { reader, first, second, third, inferences, answer, conclusion, ticket, asked } = await arrange()
      const origins = ["admit-S-1", "admit-S-2", "investigate-1", "reply-1"]

      // A Ticket also leads on to the judgment that adopted its answer, and to the Seed of that judgment.
      const ofTicket = await reader.resolve({ ticketId: ticket.id })
      expect(keysOf(ofTicket)).toEqual(keys(first, inferences[0], answer, third))
      expect(operationsIn(ofTicket)).toEqual([...origins, "admit-S-3", "investigate-2"].sort())
      expect(ofTicket.tickets).toMatchObject([{ ticket: { id: ticket.id }, resolution: { conclusion: "It is intended" } }])
      expect(ofTicket.reuse).toMatchObject([{ belief: answer, operationId: "investigate-2", resultIndex: 0, outputIndex: 0, ticketId: null }])

      const ofConclusion = await reader.resolve({ belief: conclusion })
      expect(keysOf(ofConclusion)).toEqual(keys(first, third, inferences[0], answer, conclusion))
      expect(operationsIn(ofConclusion)).toEqual([...origins, "admit-S-3", "investigate-2"].sort())
      expect(ofConclusion.sources.map(({ id }) => id).sort()).toEqual(["S-1", "S-3", "S-reply"])
      expect(ofConclusion.tickets.map(found => found.ticket.id)).toEqual([ticket.id])

      const ofRun = await reader.resolve({ runId: asked.trace.runId })
      expect(keysOf(ofRun)).toEqual(keys(first, second, ...inferences, answer))
      expect(runsIn(ofRun)).toContain("simulated-run-admit-S-1-1")
      for (const { unavailable } of [ofTicket, ofConclusion, ofRun]) expect(unavailable).toEqual([])
    })

    test("a cause does not lead to the other work that it triggered", async () => {
      const { reader, second } = await arrange()
      const origin = await reader.resolve({ belief: second })
      expect(operationsIn(origin)).toEqual(["admit-S-2"])
      expect(keysOf(origin)).toEqual(keys(second))
    })

    test("replays the recorded snapshots after a premise was retired and the index changed", async () => {
      const { reader, harness, facts, tickets, run, commit, index, first, inferences, ticket, asked } = await arrange()
      const targets = [{ ticketId: ticket.id }, { belief: inferences[0] }, { runId: asked.trace.runId }]
      const resolveAll = async (from: TraceReader) => {
        const resolved = []
        for (const target of targets) resolved.push(await from.resolve(target))
        return resolved
      }
      const before = await resolveAll(reader)

      const { watermark } = await run({ taskId: "maintain-1", ...DREAM }, ({ context }) =>
        commit(context, { mutations: [{ type: "retire", target: first, reason: "Superseded" }] }),
      )
      index.holdAt(0)
      index.unavailable = true
      expect((await index.search({ text: "publishing" })).hits).toEqual([])
      // A new reader over the same store. No model exists in this suite.
      const after = await resolveAll(harness.reader(facts, tickets))
      const isPremise = ({ id }: Belief) => id === first.belief_id
      const byMaintenance = ({ runId }: TraceRef) => runId === "simulated-run-maintain-1-1"
      for (const [position, then] of before.entries()) {
        const now = after[position]!
        // The premise shows its present state and the commit that retired it. Nothing else differs.
        expect(now.beliefs.find(isPremise)).toEqual({
          ...then.beliefs.find(isPremise)!,
          state: BeliefState.Retired,
          retirement: { at: expect.any(String), watermark, reason: "Superseded" },
        })
        expect(now.beliefs.filter(belief => !isPremise(belief))).toEqual(then.beliefs.filter(belief => !isPremise(belief)))
        expect(operationsIn(now)).toEqual([...operationsIn(then), "maintain-1"].sort())
        const kept = now.events.filter(event => !byMaintenance(event))
        expect(kept).toHaveLength(then.events.length)
        expect(kept).toEqual(expect.arrayContaining(then.events))
        for (const part of ["sources", "tickets", "reuse", "unavailable"] as const) expect(now[part]).toEqual(then[part])
        // What the run saw of the premise stays what it was, with the time of that read.
        const read = then.events.find(({ runId, sequence }) => runId === asked.trace.runId && sequence === asked.reads.one.sequence)!
        const ofRun = now.events.filter(({ runId }) => runId === asked.trace.runId)
        expect(observationsIn(ofRun).get(beliefKey(first))).toEqual({ state: BeliefState.Active, at: read.timestamp })
      }
    })

    test("of several reads of one Belief in a run the last one says what the run saw", async () => {
      const { harness, run, commit, first, second } = await arrange()
      await run({ taskId: "looks-twice", ...INVESTIGATOR }, async ({ reads }) => {
        await reads.get(first)
        await run({ taskId: "maintain-1", ...DREAM }, ({ context }) =>
          commit(context, { mutations: [{ type: "retire", target: first, reason: "Superseded" }] }),
        )
        await Bun.sleep(3)
        await reads.get(first)
        await reads.search({ text: "publishing" })
      })
      const events = await harness.eventsOf("simulated-run-looks-twice-1")
      const ends = events.filter(event => (referencesIn(event)?.beliefs ?? []).length > 0)
      expect(ends).toHaveLength(2)
      expect(observationsIn(events.toReversed())).toEqual(observationsIn(events))
      expect(observationsIn(events).get(beliefKey(first))).toEqual({ state: BeliefState.Retired, at: ends[1]!.timestamp })
      // A search that only returned a Belief opened nothing.
      expect(referencesIn(events.at(-2)!)?.candidates).toContainEqual(second)
      expect(observationsIn(events).has(beliefKey(second))).toBe(false)
    })

    test("a correction by Dream leads to its own reads, and the retired inference to its reason and replacement", async () => {
      const { reader, run, commit, first, second, inferences } = await arrange()
      const [target] = inferences
      const changed = await run({ taskId: "maintain-1", causes: ["investigate-1"], ...DREAM }, async ({ context, reads }) => {
        const [one, two] = [await reads.get(target), await reads.get(second)]
        const basis = { source_refs: [], premise_refs: [first, second], reason: "Both support it" }
        const create = { type: "create" as const, draft: draft({ kind: "inferred", claim: "Both", basis }) }
        const retire = { type: "retire" as const, target, reason: "Rests on both", replacement: { mutationIndex: 0 } }
        const changes = [{ mutation: create, reads: [two.trace] }, { mutation: retire, reads: [one.trace, two.trace] }]
        await context.trace.record({ name: TraceEventName.MaintenanceRecorded, data: { operationId: "maintain-1", changes } })
        return commit(context, { mutations: changes.map(({ mutation }) => mutation) })
      })
      expect(changed.changes).toEqual([{ type: "create", belief: expect.any(Object) }, { type: "retire", belief: target }])
      const created = changed.changes[0]!.belief
      expect(keysOf(await reader.resolve({ belief: created }))).toEqual(keys(created, first, second))
      const ofRetired = await reader.resolve({ belief: target })
      expect(keysOf(ofRetired)).toEqual(keys(target, first, created, second))
      // Both commits of the one Belief are there: the one that created it and the one that retired it.
      expect(operationsIn(ofRetired)).toEqual(["admit-S-1", "admit-S-2", "investigate-1", "maintain-1"])
      expect(runsIn(ofRetired)).toEqual(expect.arrayContaining(["simulated-run-investigate-1-1", "simulated-run-maintain-1-1"]))
      const retirement = { watermark: changed.watermark, reason: "Rests on both", replaced_by: created }
      expect(ofRetired.beliefs.find(({ id }) => id === target.belief_id)).toMatchObject({ state: "retired", retirement })
      expect(ofRetired.unavailable).toEqual([])
    })

    test("a review of a candidate is recorded in its own run, and leads back to the judgment and its evidence", async () => {
      const { reader, harness, run, first, second, asked } = await arrange()
      const candidate = { operationId: "investigate-1", output: { resultIndex: 0, outputIndex: 1 } }
      const basis = { source_refs: [], premise_refs: [first, second], reason: "Read again" }
      const record = await run({ taskId: "review-1", causes: ["investigate-1"], ...as(ActorKind.Skeptic) }, async ({ context, reads }) => {
        const opened = [(await reads.get(first)).trace, (await reads.get(second)).trace]
        const approve = (own: TraceRef[]) =>
          context.trace.record({ name: TraceEventName.DispositionRecorded, data: { decision: "approve", candidate, basis, reads: own } })
        await expect(approve(opened)).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
        return approve([...opened, (await reads.search({ text: "publishing" })).trace])
      })
      const resolution = await reader.resolve({ runId: record.runId })
      expect(resolution.events).toContainEqual(expect.objectContaining({ ...record, name: TraceEventName.DispositionRecorded }))
      expect(runsIn(resolution)).toContain(asked.trace.runId)
      expect(keysOf(resolution)).toEqual(expect.arrayContaining(keys(first, second)))
      expect(resolution.unavailable).toEqual([])
      // The judgment stays the decision of its operation, and the review decided nothing about its own.
      expect(await harness.findJudgment("investigate-1")).toMatchObject({ value: { trace: asked.trace } })
      expect(await harness.findJudgment("review-1")).toEqual({ status: ReadStatus.NotFound })
    })

    test("lists what was referenced and not found, and still returns the rest", async () => {
      const { reader, facts, tickets, first, third, answer, conclusion, ticket, harness } = await arrange()
      facts.lost.add(beliefKey(answer)).add("S-3")
      const partial = await reader.resolve({ belief: conclusion })
      expect(partial.unavailable).toHaveLength(2)
      expect(partial.unavailable).toContainEqual({ belief: answer })
      expect(partial.unavailable).toContainEqual({ source_id: "S-3", locator: "L1" })
      expect(keysOf(partial)).toEqual(keys(conclusion, third))

      tickets.lost.add(ticket.id)
      const nothing = { events: [], beliefs: [], sources: [], commits: [], tickets: [], reuse: [] }
      const targets = [{ ticketId: ticket.id }, { ticketId: "T-404" }, { belief: UNKNOWN }, { runId: "run-404" }]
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

    test("a Ticket whose judgment nobody recorded says so", async () => {
      const { reader, tickets, ticket } = await arrange()
      tickets.altered.set(ticket.id, { candidate: { ...ticket.candidate, operationId: "gone" } })
      const resolved = await reader.resolve({ ticketId: ticket.id })
      expect(resolved.unavailable).toEqual([{ operationId: "gone" }])
      expect(keysOf(resolved)).toContain(beliefKey(ticket.target))
    })

    test("a run shows the evidence of a decision without outputs, of a question about an old Belief and of a seed nobody cited", async () => {
      const { reader, run, decide, judging, inferring, first, second, third, admit } = await arrange()
      const seeds = [await admit({ taskId: "admit-4" }, "S-4"), await admit({ taskId: "admit-5" }, "S-5")] as const
      const decided = await run({ taskId: "investigate-3", ...INVESTIGATOR }, async ({ context, reads }) => {
        const [one, two, three] = [await reads.get(first), await reads.get(second), await reads.get(third)]
        const basisOn = (ref: BeliefRef) => ({ source_refs: [], premise_refs: [ref], reason: "It explains the difference" })
        const question: JudgmentOutput = {
          type: "review",
          classification: "open_question",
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
      const created = decided.commit!.changes[0]!.belief
      const ofRun = await reader.resolve({ runId: decided.trace.runId })
      expect(keysOf(ofRun)).toEqual(keys(...seeds, first, second, third, created))
      expect(keysOf(await reader.resolve({ ticketId: decided.tickets[0]!.id }))).toEqual(keys(seeds[1], second, third))
      expect(keysOf(await reader.resolve({ belief: created }))).toEqual(keys(seeds[1], second, created))
    })

    test("a question that was recorded but not published shows what it is about", async () => {
      const { reader, run, first, second, third } = await arrange()
      const { trace } = await run({ taskId: "investigate-3", ...INVESTIGATOR }, async ({ context, reads }) => {
        const opened = [(await reads.get(second)).trace, (await reads.get(third)).trace]
        const question: JudgmentOutput = {
          type: "review",
          classification: "open_question",
          intent: { target: { ref: third }, question: "Still true?", reason: "It is old", delivery: "board" },
          basis: { source_refs: [], premise_refs: [second], reason: "It says otherwise" },
          reads: opened,
        }
        const results = [{ seed: first, status: SeedStatus.Covered, outputs: [question] }]
        return context.trace.recordJudgment(unit(first), { results })
      })
      const resolved = await reader.resolve({ runId: trace.runId })
      expect(keysOf(resolved)).toEqual(keys(first, second, third))
      expect(resolved.tickets).toEqual([])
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

    test("lists a cause without a run and without a commit once, and it stays listed after later work", async () => {
      const { reader, harness, facts, tickets, run, commit, admit, first } = await arrange()
      // Three runs and two commits name it.
      const belief = await admit({ taskId: "admit-a", causes: ["gone"] }, "S-a")
      await admit({ taskId: "admit-b", causes: ["gone", "admit-a"] }, "S-b")
      await run({ taskId: "idle", causes: ["gone", "admit-b"], ...INVESTIGATOR }, async () => {})
      const targets = [{ belief }, { runId: "simulated-run-idle-1" }]
      const resolveAll = (from: TraceReader) => Promise.all(targets.map(target => from.resolve(target)))
      const before = await resolveAll(reader)
      for (const { unavailable } of before) expect(unavailable).toEqual([{ operationId: "gone" }])

      await run({ taskId: "maintain-1", ...DREAM }, ({ context }) =>
        commit(context, { mutations: [{ type: "retire", target: first, reason: "Superseded" }] }),
      )
      expect(await resolveAll(harness.reader(facts, tickets))).toEqual(before)
    })

    test("a cause with only a run or only a commit is not missing", async () => {
      const { reader, harness, run, core, third } = await arrange()
      await run({ taskId: "quiet", ...INVESTIGATOR }, async () => {})
      const untraced = { operation_id: "untraced", ...DREAM, causes: [] }
      await core.commit({ ...untraced, mutations: [{ type: "retire", target: third, reason: "Superseded" }] }, DREAM)
      await run({ taskId: "idle", causes: ["quiet", "untraced"], ...INVESTIGATOR }, async () => {})
      const resolved = await reader.resolve({ runId: "simulated-run-idle-1" })
      expect(resolved.unavailable).toEqual([])
      expect(runsIn(resolved)).toEqual(["simulated-run-idle-1", "simulated-run-quiet-1"])
      expect(operationsIn(resolved)).toEqual(["untraced"])

      // The store still knows whose attempt the run was, so only the event is missing and not the operation.
      const start = { runId: "simulated-run-quiet-1", sequence: 0 }
      await harness.lose(start)
      expect((await reader.resolve({ runId: "simulated-run-idle-1" })).unavailable).toEqual([start])
      await harness.lose({ ...start, sequence: 1 })
      expect((await reader.resolve({ runId: "simulated-run-idle-1" })).unavailable).toEqual([start, { ...start, sequence: 1 }])
    })

    test("lists every event that the storage lost, whichever it was", async () => {
      const { reader, harness, publish, run, inferences, first, second, third, asked, ticket } = await arrange()
      const decided = await run({ taskId: "investigate-3", ...INVESTIGATOR }, async ({ context, reads }) => {
        const [quiet, about] = [(await reads.get(first)).trace, (await reads.get(third)).trace]
        const premise = { source_refs: [], premise_refs: [first], reason: "It explains the difference" }
        const question: JudgmentOutput = {
          type: "review",
          classification: "open_question",
          intent: { target: { ref: third }, question: "Still true?", reason: "It is old", delivery: "board" },
          basis: { ...premise, premise_refs: [third] },
          reads: [about],
        }
        const results = [
          { seed: first, status: SeedStatus.Covered, outputs: [], basis: premise, reads: [quiet] },
          { seed: second, status: SeedStatus.Covered, outputs: [question] },
        ]
        const recorded = await context.trace.recordJudgment(unit(first, second), { results })
        return { quiet, about, trace: recorded.trace, tickets: await publish(recorded, null) }
      })
      await harness.lose(decided.quiet)
      await harness.lose(decided.about)
      expect((await reader.resolve({ runId: decided.trace.runId })).unavailable).toEqual([decided.quiet, decided.about])
      expect((await reader.resolve({ ticketId: decided.tickets[0]!.id })).unavailable).toContainEqual(decided.about)

      const beginning = { runId: asked.trace.runId, sequence: 0 }
      await harness.lose(beginning)
      for (const target of [{ belief: inferences[0] }, { ticketId: ticket.id }, { runId: beginning.runId }]) {
        const resolved = await reader.resolve(target)
        expect(resolved.unavailable).toEqual([beginning])
        expect(runsIn(resolved)).toContain(beginning.runId)
      }
    })

    test("a run that lost all its events is known to have existed", async () => {
      const { reader, harness } = await arrange()
      const recorder = harness.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR })
      const lost = [await recorder.record(started("a")), await recorder.record(started("b"))]
      for (const event of lost) await harness.lose(event)
      expect(await reader.resolve({ runId: "run-1" })).toMatchObject({ events: [], unavailable: lost })
      expect(await recorder.record(started("c"))).toEqual({ runId: "run-1", sequence: 2 })
    })

    test("a lost read of maintenance that was never written is listed", async () => {
      const { reader, harness, run, first } = await arrange()
      const read = await run({ taskId: "maintain-1", ...DREAM }, async ({ context, reads }) => {
        const { trace } = await reads.get(first)
        const changes = [{ mutation: { type: "retire" as const, target: first, reason: "Superseded" }, reads: [trace] }]
        await context.trace.record({ name: TraceEventName.MaintenanceRecorded, data: { operationId: "maintain-1", changes } })
        return trace
      })
      await harness.lose(read)
      expect((await reader.resolve({ runId: read.runId })).unavailable).toEqual([read])
    })

    test("attempts are listed in the order in which they began", async () => {
      const { reader, harness } = await arrange()
      for (const runId of ["z-first", "m-second", "a-third"]) {
        await harness.recorder(runId, { taskId: "task-1", ...INVESTIGATOR }).record(started("a"))
        await Bun.sleep(3)
      }
      const { events } = await reader.resolve({ runId: "z-first" })
      expect(events.map(({ runId }) => runId)).toEqual(["z-first", "m-second", "a-third"])
      const fromLast = await reader.resolve({ runId: "a-third" })
      expect(fromLast.events.map(({ runId }) => runId)).toEqual(["a-third", "z-first", "m-second"])
    })

    test("an event carries the time at which it was recorded", async () => {
      const { harness } = await arrange()
      const before = Date.now()
      await harness.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR }).record(started("a"))
      const after = Date.now()
      const recorded = Date.parse((await harness.eventsOf("run-1"))[0]!.timestamp)
      expect(recorded).toBeGreaterThanOrEqual(before)
      expect(recorded).toBeLessThanOrEqual(after)
    })

    test("a Ticket never gets the evidence of a question that is not its own", async () => {
      const { reader, tickets, first, second, ticket } = await arrange()
      const { operationId, output } = ticket.candidate
      const elsewhere = (position: typeof output) => ({ candidate: { operationId, output: position } })
      const wrong: Partial<Ticket>[] = [
        elsewhere({ resultIndex: 1, outputIndex: 0 }),
        elsewhere({ resultIndex: 7, outputIndex: 0 }),
        { question: "Something else?" },
        { reason: "Another reason" },
      ]
      for (const change of wrong) {
        tickets.altered.set(ticket.id, change)
        const resolved = await reader.resolve({ ticketId: ticket.id })
        expect(resolved.unavailable).toEqual([{ operationId }])
        expect(keysOf(resolved)).not.toContain(beliefKey(second))
        expect(keysOf(resolved)).toContain(beliefKey(first))
      }
    })

    test("a Ticket leads to its operation and to the sources of its answer even if the records between them are gone", async () => {
      const { reader, harness, facts, ticket, answer, asked } = await arrange()
      facts.lost.add(beliefKey(answer))
      const unread = await reader.resolve({ ticketId: ticket.id })
      expect(unread.unavailable).toEqual([{ belief: answer }])
      expect(unread.sources.map(({ id }) => id)).toContain("S-reply")

      await harness.lose(asked.trace)
      const orphan = await reader.resolve({ ticketId: ticket.id })
      expect(operationsIn(orphan)).toContain("investigate-1")
      expect(orphan.unavailable).toContainEqual({ operationId: "investigate-1" })
      expect(orphan.unavailable).toContainEqual(asked.trace)
    })

    test("ends on premises that form a cycle", async () => {
      const { reader, facts, first, second } = await arrange()
      for (const [ref, premise] of [[first, second], [second, first]] as const) {
        const read = await facts.beliefs.get(ref)
        if (read.status !== ReadStatus.Ok) throw new Error(read.status)
        const basis = { ...read.value.basis, premise_refs: [premise, ref] }
        facts.altered.set(beliefKey(ref), { ...read.value, basis })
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
      return { reader: harness.reader(world.facts, world.tickets), recorder, harness }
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

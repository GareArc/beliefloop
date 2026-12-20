import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { ActorKind, MutationStatus, OperationErrorCode, ReadStatus, SeedStatus, TraceEventName } from "../../contracts"
import { createCanonicalStores } from "../../src/infrastructure/postgres/canonical-stores"
import { type Database, openDatabase } from "../../src/infrastructure/postgres/database"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { breakDownUsage, createTraceReader, explain } from "../../src/modules/trace"
import type { CognitiveCore } from "../conformance/cognitive-core"
import {
  createHistory,
  describeInstrumentation,
  describeTraceReader,
  describeTraceRecorder,
  createWorld,
  maintainTwice,
  modelCalls,
  type ReaderHarness,
  recordPlannedRun,
} from "../conformance/trace"
import { as, draft, prepared } from "../contract/examples"
import { simulatedFacts } from "../doubles/canonical-facts"
import { contentHash, SimulatedCore } from "../doubles/cognitive-core"
import { RecordingReviewDesk } from "../doubles/interaction"
import { traceHarness } from "../trace-harness"
import { Cut, startProxy } from "./proxy"
import { createMigratedDatabase } from "./support"

// The trace and the canonical records are stored in real PostgreSQL. Reviews, replies, the index and the rules of
// Lifecycle are simulated.
let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>

beforeAll(async () => {
  migrated = await createMigratedDatabase()
})
afterAll(() => migrated.drop())

const INVESTIGATOR = as(ActorKind.Investigator)
const SEED = { belief_id: "B-1", revision: 1 }
const UNIT = { seeds: [SEED], minWatermark: 0 }
const deciding = (reason: string) => ({ results: [{ seed: SEED, status: SeedStatus.Unresolved, reason, outputs: [] }] })
const started = (callId: string) => ({
  name: TraceEventName.CallStarted,
  data: { callId, operation: "test", input: { text: "nul \u0000" } },
})

// SIMULATED rules, real records: the double decides what a commit becomes, and the stores of M1 write and read it.
function storedCore(stores: ReturnType<typeof createCanonicalStores>): CognitiveCore {
  const rules = new SimulatedCore()
  return {
    async commit(batch, context) {
      const result = await rules.commit(batch, context)
      if (result.status !== MutationStatus.Committed) return result
      const [entry] = await rules.read({ after: result.commit.watermark - 1, limit: 1 })
      await stores.unitOfWork.write(async ({ sources, log }) => {
        await sources.add(batch.sources ?? [])
        await log.append({ ...entry!, requestFingerprint: "simulated" })
      })
      return result
    },
    findCommit: operationId => stores.log.findCommit(operationId),
    get: ref => stores.beliefs.get(ref),
    readSource: (ref, options) => rules.readSource(ref, options),
    read: page => stores.log.read(page),
    snapshot: () => stores.log.snapshot(),
  }
}

function harnessOf(database: Database): ReaderHarness {
  const stores = createCanonicalStores(database)
  const lose: ReaderHarness["lose"] = async ({ runId, sequence }) => {
    await database.db.execute(sql`delete from trace_events where run_id = ${runId} and sequence = ${sequence}`)
  }
  return { ...traceHarness(createPostgresTraceStore(database), lose), canonical: { core: storedCore(stores), facts: stores } }
}

async function emptied(): Promise<ReaderHarness> {
  const { db } = migrated.database
  await db.execute(sql`truncate trace_events, trace_runs, belief_heads, belief_revisions, commits, sources`)
  await db.execute(sql`update belief_space set watermark = 0`)
  return harnessOf(migrated.database)
}

describeTraceRecorder("PostgreSQL", emptied)
describeInstrumentation("module with PostgreSQL", emptied)
describeTraceReader("PostgreSQL", emptied)

describe("trace storage", () => {
  test("holds real JSON and not a string that contains it", async () => {
    const harness = await emptied()
    await harness.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR }).record({ ...started("a"), links: [{ runId: "r", sequence: 0 }] })
    const rows = await migrated.database.db.execute(sql`select json_typeof(data) as data, json_typeof(links) as links from trace_events`)
    expect([...rows]).toEqual([{ data: "object", links: "array" }])
  })

  test("keeps the bytes of a Source exactly, also those that are not text", async () => {
    const harness = await emptied()
    const { run, commit } = await createWorld(harness)
    const bytes = new Uint8Array([110, 0, 0xed, 0xa0, 0x80, 10, 0xff])
    const source = { ...prepared("S-raw", "").source, content_hash: contentHash(bytes) }
    const basis = { source_refs: [{ source_id: "S-raw" }], premise_refs: [], reason: "Captured" }
    await run({ taskId: "admit-raw", ...as(ActorKind.Provider) }, ({ context }) =>
      commit(context, { sources: [{ source, bytes }], mutations: [{ type: "create", draft: draft({ basis }) }] }),
    )
    const stores = createCanonicalStores(migrated.database)
    expect(await stores.sources.findCapture("S-raw")).toEqual({ status: ReadStatus.Ok, value: { source, bytes } })
  })

  test("refuses an ID that it cannot store exactly", async () => {
    const harness = await emptied()
    const recorder = harness.recorder("run-\u0000", { taskId: "task-1", ...INVESTIGATOR })
    await expect(recorder.record(started("a"))).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
  })

  test("two processes that decide the same operations get one decision each, and it survives both", async () => {
    await emptied()
    const count = 40
    const names = ["first", "second"]
    const racers = names.map(name =>
      Bun.spawn([process.execPath, new URL("./record-judgments.ts", import.meta.url).pathname, migrated.url, name, String(count)], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "inherit",
      }),
    )
    const readers = racers.map(({ stdout }) => stdout.getReader())
    const decoder = new TextDecoder()
    for (const reader of readers) expect(decoder.decode((await reader.read()).value)).toBe("ready\n")
    for (const { stdin } of racers) stdin.end()
    const outcomes = await Promise.all(
      readers.map(async reader => {
        let output = ""
        for (let part = await reader.read(); !part.done; part = await reader.read()) output += decoder.decode(part.value)
        return JSON.parse(output) as string[]
      }),
    )
    expect(await Promise.all(racers.map(({ exited }) => exited))).toEqual([0, 0])

    const fresh = openDatabase(migrated.url)
    try {
      const harness = harnessOf(fresh)
      for (let index = 0; index < count; index++) {
        expect(outcomes.map(ended => ended[index]).sort()).toEqual([OperationErrorCode.AlreadyDecided, "recorded"])
        const winner = names[outcomes.findIndex(ended => ended[index] === "recorded")]!
        expect(await harness.findJudgment(`race-${index}`)).toMatchObject({
          status: ReadStatus.Ok,
          value: { trace: { runId: `${winner}-${index}`, sequence: 0 }, record: { results: [{ reason: `Decided by ${winner}` }] } },
        })
      }
      const [{ events } = { events: 0 }] = await fresh.db.execute<{ events: number }>(sql`select count(*)::int as events from trace_events`)
      expect(events).toBe(count)
    } finally {
      await fresh.close()
    }
  }, 30_000)

  test("after a full restart, the same Belief resolves to the same history", async () => {
    const { url, database, drop } = await createMigratedDatabase()
    try {
      const before = harnessOf(database)
      const { facts, reviews, conclusion, first, run, commit } = await createHistory(before)
      const expected = await before.reader(facts, reviews).resolve({ belief: conclusion })
      expect(expected).toMatchObject({ unavailable: [], reviews: [{ replies: [{ submissionId: "submission-1" }] }] })
      // "quiet" made no commit, and nothing recorded "gone".
      await run({ taskId: "quiet", ...INVESTIGATOR }, async () => {})
      const causes = ["quiet", "gone", "investigate-1"]
      await run({ taskId: "idle", causes, ...INVESTIGATOR }, ({ context }) => recordPlannedRun(modelCalls(context.trace)))
      const idle = await before.reader(facts, reviews).resolve({ runId: "simulated-run-idle-1" })
      expect(idle.unavailable).toEqual([{ operationId: "gone" }])
      const breakdown = breakDownUsage(idle.events)
      expect(breakdown.map(({ operation, purpose, calls }) => [operation, purpose, calls])).toEqual([
        ["model.embed", null, 2],
        ["model.generate", "judgment", 2],
        ["model.generate", "planning", 1],
        ["model.generate", "repair", 1],
        ["model.generate", null, 1],
        ["model.generate", "judgment", 1],
      ])
      await run({ taskId: "maintain-1", ...as(ActorKind.Dream) }, ({ context }) =>
        commit(context, { mutations: [{ type: "retire", target: first, reason: "Superseded" }] }),
      )
      await database.close()

      const reopened = openDatabase(url)
      try {
        const stores = createCanonicalStores(reopened)
        expect(await stores.beliefs.get(first)).toMatchObject({ value: { belief: { state: "held" }, head: { revision: 2 } } })
        const store = createPostgresTraceStore(reopened)
        // The stores of M1 serve as the canonical facts without an adapter. Only the Reviews outlive the restart in memory.
        const reader = createTraceReader({ store, facts: stores, reviews })
        expect(await reader.resolve({ belief: conclusion })).toEqual(expected)
        const resumed = await reader.resolve({ runId: "simulated-run-idle-1" })
        expect(resumed).toEqual(idle)
        expect(breakDownUsage(resumed.events)).toEqual(breakdown)
      } finally {
        await reopened.close()
      }
    } finally {
      await drop()
    }
  })

  test.each([1, 2] as const)("finds the written one of two recorded attempts by its stored content: attempt %i", async written => {
    const harness = await emptied()
    const history = await createHistory(harness)
    const { changed, cut } = await maintainTwice(history, written, attempt => `Attempt ${attempt}`)
    const reader = harness.reader(history.facts, history.reviews)
    for (const belief of changed) {
      const { unknowns } = explain(belief, await reader.resolve({ belief }))!
      expect(unknowns).toMatchObject({ cut, missing: [] })
    }
  })
})

describe("trace storage that loses its connection", () => {
  async function through(work: (remote: ReaderHarness, proxy: Awaited<ReturnType<typeof startProxy>>) => Promise<void>) {
    const local = await emptied()
    const proxy = await startProxy(migrated.url)
    const remote = openDatabase(proxy.url)
    try {
      await work(harnessOf(remote), proxy)
    } finally {
      await remote.close()
      proxy.stop()
    }
    return local
  }
  const unavailable = { code: OperationErrorCode.Unavailable }

  test("an event that did not arrive is reported, not stored, and leaves no gap", async () => {
    const local = await through(async (remote, proxy) => {
      const recorder = remote.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR })
      await recorder.record(started("before"))
      proxy.break(Cut.Request, /lost-call/)
      await expect(recorder.record(started("lost-call"))).rejects.toMatchObject(unavailable)
      proxy.repair()
      expect(await recorder.record(started("after"))).toEqual({ runId: "run-1", sequence: 1 })
    })
    expect(await local.eventsOf("run-1")).toMatchObject([{ data: { callId: "before" } }, { data: { callId: "after" } }])
  })

  test("a decision whose answer was lost is found again instead of being made twice", async () => {
    const local = await through(async (remote, proxy) => {
      const attempt = (runId: string, reason: string) =>
        remote.recorder(runId, { taskId: "task-1", ...INVESTIGATOR }).recordJudgment(UNIT, deciding(reason))
      proxy.break(Cut.Answer, /lost-answer/)
      await expect(attempt("run-1", "lost-answer")).rejects.toMatchObject(unavailable)
      proxy.repair()
      await expect(attempt("run-2", "another decision")).rejects.toMatchObject({ code: OperationErrorCode.AlreadyDecided })
    })
    expect(await local.findJudgment("task-1")).toMatchObject({
      value: { trace: { runId: "run-1", sequence: 0 }, record: deciding("lost-answer") },
    })
    expect(await local.eventsOf("run-2")).toEqual([])
  })

  test.each(["commit", "runs"])("an outage while looking up the %s of a cause is not reported as a missing operation", async part => {
    await through(async (remote, proxy) => {
      const recorder = remote.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR })
      const budget = { maxTokens: 1, maxModelCalls: 1, timeoutMs: 1 }
      const invocation = { taskId: "task-1", causes: ["some-cause"], ...INVESTIGATOR, budget }
      await recorder.record({ name: TraceEventName.RunStarted, data: { invocation } })
      // With simulated facts, only the trace looks the cause up in the database.
      const facts = part === "commit" ? remote.canonical!.facts : simulatedFacts(new SimulatedCore())
      const reader = remote.reader(facts, new RecordingReviewDesk())
      proxy.break(Cut.Request, /some-cause/)
      await expect(reader.resolve({ runId: "run-1" })).rejects.toMatchObject(unavailable)
      proxy.repair()
      expect((await reader.resolve({ runId: "run-1" })).unavailable).toEqual([{ operationId: "some-cause" }])
    })
  })

  test("a reader reports an outage instead of an empty history", async () => {
    await through(async (remote, proxy) => {
      await remote.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR }).record(started("a"))
      proxy.break(Cut.Request, /run-1|task-1/)
      const reader = remote.reader(simulatedFacts(new SimulatedCore()), new RecordingReviewDesk())
      await expect(reader.resolve({ runId: "run-1" })).rejects.toMatchObject(unavailable)
      await expect(reader.usage("run-1")).rejects.toMatchObject(unavailable)
      await expect(reader.findJudgment("task-1")).rejects.toMatchObject(unavailable)
    })
  })
})

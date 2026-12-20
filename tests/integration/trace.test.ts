import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { ActorKind, OperationErrorCode, ReadStatus, SeedStatus, TraceEventName } from "../../contracts"
import { type Database, openDatabase } from "../../src/infrastructure/postgres/database"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { toJson, tracedCall, traceReads } from "../../src/modules/trace"
import {
  createHistory,
  describeInstrumentation,
  describeTraceReader,
  describeTraceRecorder,
  type ReaderHarness,
} from "../conformance/trace"
import { as } from "../contract/examples"
import { SimulatedFacts } from "../doubles/canonical-facts"
import { SimulatedCore } from "../doubles/cognitive-core"
import { RecordingReviewDesk } from "../doubles/interaction"
import { traceHarness } from "../trace-harness"
import { Cut, startProxy } from "./proxy"
import { createMigratedDatabase } from "./support"

// The trace is stored in real PostgreSQL. Canonical facts, Reviews and replies are simulated.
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

const harnessOf = (database: Database) => traceHarness(createPostgresTraceStore(database))

async function emptied(): Promise<ReaderHarness> {
  await migrated.database.db.execute(sql`truncate trace_events, trace_runs`)
  return harnessOf(migrated.database)
}

describeTraceRecorder("PostgreSQL", emptied)
describeInstrumentation("module with PostgreSQL", { toJson, tracedCall, traceReads }, emptied)
describeTraceReader("PostgreSQL", emptied)

describe("trace storage", () => {
  test("holds real JSON and not a string that contains it", async () => {
    const harness = await emptied()
    await harness.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR }).record({ ...started("a"), links: [{ runId: "r", sequence: 0 }] })
    const rows = await migrated.database.db.execute(sql`select json_typeof(data) as data, json_typeof(links) as links from trace_events`)
    expect([...rows]).toEqual([{ data: "object", links: "array" }])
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

  test("a new connection resolves the same history as the one that recorded it", async () => {
    const harness = await emptied()
    const { facts, reviews, conclusion, review, asked } = await createHistory(harness)
    const fresh = openDatabase(migrated.url)
    try {
      for (const target of [{ belief: conclusion }, { reviewId: review.id }, { runId: asked.trace.runId }]) {
        const expected = await harness.reader(facts, reviews).resolve(target)
        expect(expected.events.length).toBeGreaterThan(0)
        expect(await harnessOf(fresh).reader(facts, reviews).resolve(target)).toEqual(expected)
      }
    } finally {
      await fresh.close()
    }
  })

  test("an event that is gone from the database is listed as unavailable", async () => {
    const harness = await emptied()
    const { facts, reviews, inferences, asked } = await createHistory(harness)
    const { runId, sequence } = asked.reads.one
    await migrated.database.db.execute(sql`delete from trace_events where run_id = ${runId} and sequence = ${sequence}`)
    const resolved = await harness.reader(facts, reviews).resolve({ belief: inferences[0] })
    expect(resolved.unavailable).toEqual([{ runId, sequence }])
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

  test("a reader reports an outage instead of an empty history", async () => {
    await through(async (remote, proxy) => {
      await remote.recorder("run-1", { taskId: "task-1", ...INVESTIGATOR }).record(started("a"))
      proxy.break(Cut.Request, /run-1|task-1/)
      const reader = remote.reader(new SimulatedFacts(new SimulatedCore()), new RecordingReviewDesk())
      await expect(reader.resolve({ runId: "run-1" })).rejects.toMatchObject(unavailable)
      await expect(reader.usage("run-1")).rejects.toMatchObject(unavailable)
      await expect(reader.findJudgment("task-1")).rejects.toMatchObject(unavailable)
    })
  })
})

import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import {
  beliefKey,
  type Investigator,
  ProjectionProgress,
  SearchResult,
  SeedStatus,
  TraceEventName,
} from "@beliefloop/contracts"
import { type Application, compose, DEFAULT_SETTINGS } from "../../src/composition"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { traceReads } from "../../src/modules/trace"
import { RecordingTickets, simulatedReviewer } from "../doubles/tickets"
import { commitUntil, ControlledEncoder, encoderA, observe } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"

setDefaultTimeout(60_000)

let app: Application | undefined
let drop: (() => Promise<void>) | undefined
afterEach(async () => {
  await app?.close()
  await drop?.()
  app = drop = undefined
})

// A test double for M4: one search per seed through the traced Cognitive Interface, then "no finding". It shows what
// Runtime and M3 record around a run, not how an Investigator judges.
const searchingInvestigator: Investigator = {
  async investigate(unit, context) {
    const reads = traceReads(app!.memory.read, context)
    for (const seed of unit.seeds) await reads.search({ text: `Seed ${beliefKey(seed)} filler claim` })
    const results = unit.seeds.map(seed => ({ seed, status: SeedStatus.Covered, outputs: [] }))
    return (await context.trace.recordJudgment(unit, { results })).record
  },
}

test("Runtime waits once on M3 for a seed at 100 while the index is at 99, then the run reads at 99 and Trace keeps both", async () => {
  const database = await createEmptyDatabase()
  drop = database.drop
  const settings = { ...DEFAULT_SETTINGS, limits: { ...DEFAULT_SETTINGS.limits, projectionWaitMs: 400 } }
  app = await compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
    {
      log: () => {},
      settings,
      encoder: encoderA(),
      // M3's own wait without the sync that the application starts beside it, so that the index really stays behind. The
      // Investigator is a test double, and nothing here asks the reviewer or the Tickets.
      bindServices: ({ memory }) => ({
        reviewer: simulatedReviewer(memory.read),
        publisher: new RecordingTickets(),
        tickets: new RecordingTickets(),
        monitor: memory.read,
        investigator: searchingInvestigator,
      }),
    },
  )
  await commitUntil(app.core, 99)
  await app.memory.sync.catchUp()
  const seed = await observe(app.core, "seed", { subject: "Seed", claim: "The seed arrives at commit 100" })

  const started = performance.now()
  await app.investigations.investigate("manual-freshness", [seed])
  expect(performance.now() - started).toBeGreaterThanOrEqual(390)

  const traces = createPostgresTraceStore(app.database)
  const [runId] = await traces.runsOf("manual-freshness")
  const { events } = (await traces.findRun(runId!))!
  const calls = new Map<string, { operation: string; input: unknown; output?: unknown }>()
  for (const event of events) {
    const data = event.data as { callId: string; operation: string; input: unknown; output: unknown }
    if (event.name === TraceEventName.CallStarted) calls.set(data.callId, { operation: data.operation, input: data.input })
    if (event.name === TraceEventName.CallEnded) calls.get(data.callId)!.output = data.output
  }
  const recorded = [...calls.values()]
  const waits = recorded.filter(call => call.operation === "projection.wait")
  expect(waits).toHaveLength(1)
  expect(waits[0]!.input).toEqual({ minWatermark: 100, waitMs: 400 })
  expect(ProjectionProgress.array().parse(waits[0]!.output)).toEqual([
    { projection: "memory.hybrid", checkpoint: 99, status: "ready" },
    { projection: "memory.cluster", checkpoint: 0, status: "not_ready" },
  ])
  const search = SearchResult.parse(recorded.find(call => call.operation === "read.search")!.output)
  expect(search.contributions[0]).toMatchObject({ projection: "memory.hybrid", checkpoint: 99 })
  expect(search.contributions[0]!.limitations).toContain("The Belief Space has commits after 99 that this index does not cover yet.")
})

test("cluster membership is published on the first tick that has an index, not one cluster interval later", async () => {
  const database = await createEmptyDatabase()
  drop = database.drop
  const encoder = new ControlledEncoder(encoderA())
  const settings = { ...DEFAULT_SETTINGS, projectionSyncMs: 20, clusterMs: 60_000 }
  const logged: string[] = []
  app = await compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
    { log: event => void logged.push(event), settings, encoder },
  )
  await observe(app.core, "first", { claim: "Exports run nightly" })
  // The first ticks cannot build an index, so they publish no membership.
  encoder.failOn = /./
  app.projections.start()
  const until = async (done: () => boolean) => {
    const deadline = performance.now() + 5_000
    while (!done() && performance.now() < deadline) await Bun.sleep(10)
    return done()
  }
  expect(await until(() => logged.includes("projection_sync_failed"))).toBe(true)
  await Bun.sleep(100)
  expect(app.memory.clusters.progress().status).toBe("not_ready")
  encoder.failOn = null
  expect(await until(() => app!.memory.clusters.progress().status === "ready")).toBe(true)
  expect(app.memory.clusters.progress()).toEqual({ projection: "memory.cluster", checkpoint: 1, status: "ready" })
})

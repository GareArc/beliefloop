// What a process that dies, or a vendor that never answers, leaves of an investigation and of a review. SIMULATED: the
// cognitive roles, the Tickets and the vendor. The killed processes are real, and so is everything that they wrote.
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { type Approved, type Investigator, ReadStatus } from "@beliefloop/contracts"
import { DEFAULT_SETTINGS } from "../../src/composition"
import { createModelCallRecords } from "../../src/infrastructure/postgres/model-call-records"
import { RecordingTickets } from "../doubles/tickets"
import { admitEvidence, retire, SIMULATED_KEY } from "../simulated-services"
import { accepted, fakeVendor } from "../unit/models/support"
import type { ProcessOptions } from "./dispatch-process"
import { arrange, type Arranged, whileTimePasses } from "./dispatch-support"
import { holdWrite } from "./held-write"
import { spawnApp } from "./spawn-app"

// Nobody calls this. It tells `bun test --changed` what the process depends on, which a type alone does not.
export const spawned = () => import("./dispatch-process")

setDefaultTimeout(30_000)

const { limits, candidates: { quietMs }, retryDelayMs } = DEFAULT_SETTINGS
// Shorter than the quiet window of a candidate, so nothing is reviewed yet.
const AFTER_LEASE_MS = limits.timeoutMs + 60_000
const vendor = fakeVendor()
const requests = () => vendor.received.length
const replies = (count: number) => vendor.reply(...Array.from({ length: count }, () => accepted()))
// Takes the request and never answers it. Resolves once the request is there.
function silence() {
  const asked = Promise.withResolvers<void>()
  vendor.reply(() => (asked.resolve(), new Promise<Response>(() => {})))
  return asked.promise
}

let current: Arranged[] = []
const start = async (options: Partial<Parameters<typeof arrange>[0]> = {}) => {
  const arranged = await arrange({ vendorUrl: vendor.url, ...options })
  current.push(arranged)
  return arranged
}
afterEach(async () => {
  for (const arranged of current.reverse()) await arranged.end()
  current = []
})

const tickets = new RecordingTickets()
const ticketServer = Bun.serve({ port: 0, fetch: async request => Response.json(await tickets.publish((await request.json()) as Approved)) })
afterAll(() => ticketServer.stop(true))
const drain = (databaseUrl: string, clockAheadMs = 0) => {
  const simulation: ProcessOptions = { vendorUrl: vendor.url, ticketUrl: ticketServer.url.href, clockAheadMs }
  return spawnApp({ DATABASE_URL: databaseUrl, [SIMULATED_KEY]: "sk-simulated", SIMULATION: JSON.stringify(simulation) }, ["tests/integration/dispatch-process.ts", "drain"])
}
const named = (runs: Awaited<ReturnType<Arranged["runsOf"]>>, name: string) => runs.flat().filter(event => event.name === name)

test("killed while the vendor works on a request asks again once, and tells that the usage of the lost call is unknown", async () => {
  const observer = await start()
  await admitEvidence(observer.core, "evidence")
  const asked = silence()
  const before = requests()
  const killed = drain(observer.databaseUrl)
  await asked
  await killed.exit("SIGKILL")
  replies(1)
  expect((await drain(observer.databaseUrl, AFTER_LEASE_MS).exit()).code).toBe(0)

  expect(requests() - before).toBe(2)
  const [task] = await observer.tasks()
  expect(task).toMatchObject({ state: "completed", attempts: 2 })
  expect(await observer.commits()).toHaveLength(2)
  const [, second] = await observer.runsOf(task!.taskId)
  expect((second![0]!.data as any).invocation.budget).toMatchObject({ maxModelCalls: limits.modelCalls - 1, maxTokens: limits.tokensForOneSeed })
  // The clock of the second process runs ahead, so its call can fall into the next day.
  const lines = await createModelCallRecords(observer.database).linesBetween(new Date(0), new Date(Date.now() + 2 * AFTER_LEASE_MS))
  expect(lines.reduce((sum, { calls }) => sum + calls, 0)).toBe(2)
  expect(lines.reduce((sum, { unfinished }) => sum + unfinished, 0)).toBe(1)
  expect(lines.reduce((sum, { totalTokens }) => sum + (totalTokens.known ?? 0), 0)).toBe(15)
  expect(lines.reduce((sum, { totalTokens }) => sum + totalTokens.unknownCalls, 0)).toBe(1)
  expect(lines.map(({ estimatedCostUsd }) => estimatedCostUsd.known)).toEqual(lines.map(() => null))
})

const LAST_STEPS: [string, string, string][] = [
  ["inside the commit, after its record and before its Beliefs", "beliefs", "new.kind = 'inferred'"],
  ["between the commit and the candidates", "candidates", "true"],
  ["between the candidates and the settlement", "dispatches", "new.state = 'completed'"],
]
test.each(LAST_STEPS)("killed %s leaves nothing half done and infers nothing again", async (_, table, when) => {
  const observer = await start()
  await admitEvidence(observer.core, "evidence", 2)
  // One for this evidence, and one for what comes after the kill.
  replies(2)
  const before = requests()
  const held = await holdWrite(observer.databaseUrl, table, when)
  const killed = drain(observer.databaseUrl)
  await held.reached()
  await killed.exit("SIGKILL")
  await held.lose()
  // Either all of the commit is there or nothing, and nobody is kept out by the lock of the dead process.
  const { beliefs, watermark } = await observer.core.snapshot()
  expect([beliefs.length, watermark]).toEqual(table === "beliefs" ? [2, 1] : [4, 2])
  await admitEvidence(observer.core, "meanwhile")

  expect((await drain(observer.databaseUrl, AFTER_LEASE_MS).exit()).code).toBe(0)
  const task = (await observer.tasks()).find(({ causes }) => causes.includes("evidence"))!
  expect(task).toMatchObject({ state: "completed", attempts: 2 })
  expect(named(await observer.runsOf(task.taskId), "judgment.recorded")).toHaveLength(1)
  const commits = await observer.commits()
  expect(commits.filter(({ commit }) => commit.operation_id === task.taskId).map(({ beliefs }) => beliefs.length)).toEqual([2])
  expect(commits.map(({ commit }) => commit.watermark)).toEqual(commits.map((_, index) => index + 1))
  expect((await observer.candidates()).filter(({ operationId }) => operationId === task.taskId)).toHaveLength(2)
  expect(requests() - before).toBe(2)
})

test("killed between the outcome of a review and its settlement asks and publishes nothing again", async () => {
  const observer = await start()
  tickets.beliefs = observer.core
  await admitEvidence(observer.core, "settled")
  replies(2)
  expect((await drain(observer.databaseUrl).exit()).code).toBe(0)
  const before = { requests: requests(), handed: tickets.handed.length }
  const held = await holdWrite(observer.databaseUrl, "dispatches", "new.review is not null and new.state = 'completed'")
  const killed = drain(observer.databaseUrl, quietMs)
  await held.reached()
  await killed.exit("SIGKILL")
  await held.lose()
  const published = await observer.candidates()
  expect(published).toMatchObject([{ state: "published", round: 1 }])
  expect((await drain(observer.databaseUrl, quietMs + AFTER_LEASE_MS).exit()).code).toBe(0)
  expect(await observer.candidates()).toEqual(published)
  expect((await observer.tasks()).map(({ state }) => state)).toEqual(["completed", "completed"])
  expect([requests() - before.requests, tickets.handed.length - before.handed]).toEqual([1, 1])
})

describe("a Belief that Dream retires while an investigation has it open", () => {
  test("keeps what was concluded from it, shows what was read, and gives no Ticket and no paid review", async () => {
    const around = ({ investigate }: Investigator): Investigator => ({
      investigate: (unit, context) =>
        investigate(unit, {
          ...context,
          trace: {
            ...context.trace,
            async recordJudgment(...input) {
              await retire(arranged.core, "retired", unit.seeds[0]!)
              return context.trace.recordJudgment(...input)
            },
          },
        }),
    })
    const arranged = await start({ around })
    const { core, clock, tickets } = arranged
    const { changes: [{ belief: seed }] } = (await admitEvidence(core, "evidence")) as any
    replies(5)
    const before = requests()
    expect(await whileTimePasses(arranged, arranged.runtime.drain())).toMatchObject({ completed: 1, failed: 0 })
    const commits = await core.read({ after: 0, limit: 10 })
    expect(commits.map(({ commit }) => commit.operation_id)).toEqual(["evidence", "retired", expect.stringContaining("investigate-")])
    const inference = commits[2]!.beliefs[0]!
    expect(inference).toMatchObject({ state: "active", basis: { premise_refs: [seed] } })
    const trace = await arranged.reader.resolve({ belief: { belief_id: inference.id } })
    expect(JSON.stringify(trace)).toContain(seed.belief_id)
    expect(await core.get(seed)).toMatchObject({ status: ReadStatus.Ok, value: { state: "retired" } })

    clock.advance(quietMs)
    await whileTimePasses(arranged, arranged.runtime.drain())
    expect(await arranged.candidates()).toMatchObject([{ state: "outdated", ticketId: null }])
    expect(tickets.handed).toEqual([])
    expect(requests() - before).toBe(1)
  })
})

test("a vendor that takes each request and never answers ends every attempt at its deadline, and the task visibly", async () => {
  const arranged = await start({ settings: { attempts: 2 } })
  const { core, clock, runtime, settings, tasks } = arranged
  await admitEvidence(core, "evidence")
  const before = requests()
  let asked = silence()
  const drained = runtime.drain()
  for (const attempt of [1, 2]) {
    await asked
    asked = silence()
    clock.advance(settings.limits.timeoutMs)
    await arranged.until("attempt_settled", attempt)
    expect(await tasks()).toMatchObject([{ attempts: attempt, claim: null, failure: { code: "timeout" } }])
    await clock.untilWaitingFor(settings.pollMs)
    clock.advance(retryDelayMs * 2)
  }
  // The closing attempt looks for a recorded judgment and asks nobody.
  expect(await drained).toMatchObject({ completed: 0, failed: 1, pending: 0 })
  expect(await tasks()).toMatchObject([{ state: "failed", failure: { code: "budget_exhausted" } }])
  expect(requests() - before).toBe(2)
  const [first] = await arranged.runsOf((await tasks())[0]!.taskId)
  expect(first!.find(({ name }) => name === "run.ended")!.data).toMatchObject({ status: "failed", failure: { code: "timeout" } })
  // No event of a call that was given up is missing, and it has no invented usage.
  expect(first!.find(({ name, data }) => name === "call.ended" && (data as any).model)!.data).toMatchObject({ failure: { code: "timeout" }, model: { usage: null } })
})

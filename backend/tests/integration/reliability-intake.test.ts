// What a killed process leaves behind of the sources, and what the next one makes of it. The processes, PostgreSQL and the
// reader of GitHub are real. GitHub and the vendor of the model are SIMULATED local servers.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { DEFAULT_SOURCES_POLICY } from "../../src/modules/sources"
import { ControlledClock } from "../clock"
import { extracted } from "../ingestion-harness"
import { SIMULATED_KEY } from "../simulated-services"
import { completion, fakeVendor, status } from "../unit/models/support"
import { Boundary, type ProcessOptions } from "./intake-process"
import { documentOf, startProcess } from "./operational-support"
import { spawnApp } from "./spawn-app"
import { createEmptyDatabase } from "./support"

setDefaultTimeout(30_000)
process.env[SIMULATED_KEY] = "sk-simulated"
// Nobody calls this. See `spawned` in spawn-app.ts.
export const spawned = () => import("./intake-process")

const { leaseMs } = DEFAULT_SOURCES_POLICY
const AFTER_LEASE_MS = leaseMs + 60_000
const REPOSITORIES = "/api/integrations/github/repositories"
const vendor = fakeVendor()

type Pull = { number: number; mergedAt: string; updatedAt: string }
const HOUR = 3_600_000
const PAGE = 2
// `answer` runs before each answer, and what it returns replaces it.
const gitHub = { pulls: [] as Pull[], asked: [] as string[], answer: (_: string): Promise<Response> | void => {} }
const server = Bun.serve({
  port: 0,
  async fetch({ url, headers }) {
    const { pathname, searchParams } = new URL(url)
    const isDiff = headers.get("accept")!.endsWith(".diff")
    const number = Number(/\/pulls\/(\d+)$/.exec(pathname)?.[1])
    const page = Number(searchParams.get("page"))
    const question = number ? `${isDiff ? "diff" : "read"} ${number}` : `list ${page}`
    // The check of access that adding a repository makes.
    if (searchParams.get("per_page") !== "1") gitHub.asked.push(question)
    const special = await gitHub.answer(question)
    if (special) return special
    if (isDiff) return new Response(`diff --git a/x.conf b/x.conf\n--- a/x.conf\n+++ b/x.conf\n@@ -1 +1 @@\n-limit 1\n+limit ${number}\n`)
    const shown = ({ number, mergedAt, updatedAt }: Pull) => ({ number, title: `Change ${number}`, state: "closed", base: { ref: "main", sha: "b0" }, head: { sha: `a${number}` }, merged_at: mergedAt, updated_at: updatedAt, changed_files: 1 })
    if (number) return Response.json(shown(gitHub.pulls.find(pull => pull.number === number)!))
    const listed = gitHub.pulls.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    const more = page * PAGE < listed.length
    return Response.json(listed.slice((page - 1) * PAGE, page * PAGE).map(shown), { headers: more ? { link: '<https://elsewhere.example>; rel="next"' } : {} })
  },
})
afterAll(() => server.stop(true))

const hanging = () => new Promise<Response>(() => {})
const nothing = completion({ content: '{"beliefs":[]}' })
const observed = completion({ content: JSON.stringify({ beliefs: [extracted({ kind: "observed", claim: "The limit changed", evidence: [{ lines: "L5", quote: "-limit 1" }] })] }) })
const stated = completion({ content: JSON.stringify({ beliefs: [extracted({ evidence: [{ lines: "L2", quote: "Exports are written as CSV." }] })] }) })

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let observer: Awaited<ReturnType<typeof startProcess>>
beforeEach(async () => {
  Object.assign(gitHub, { pulls: [], asked: [], answer: () => {} })
  vendor.received.length = 0
  database = await createEmptyDatabase()
  observer = await startProcess(database.url, vendor.url, { gitHubUrl: server.url.origin, clock: new ControlledClock(Date.now()) })
})
afterEach(async () => {
  await observer.app.close()
  await database.drop()
})

const drain = (options: Partial<ProcessOptions> = {}) =>
  spawnApp({ DATABASE_URL: database.url, [SIMULATED_KEY]: "sk-simulated", SIMULATION: JSON.stringify({ vendorUrl: vendor.url, gitHubUrl: server.url.origin, ...options }) }, ["tests/integration/intake-process.ts", "sources", "drain"])
const post = async (path: string, content: object = {}) => {
  const { status, body } = await observer.send("POST", path, "alex", content)
  expect([path, status, body]).toEqual([path, 200, body])
}
const tally = async () => {
  const [row] = await observer.app.database.db.execute(sql`select (select count(*)::int from commits) as commits, (select count(*)::int from beliefs) as beliefs, (select count(*)::int from sources) as sources`)
  return row
}
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

const KINDS = {
  document: {
    reply: stated,
    add: async () => void (await observer.app.sources.addDocument(documentOf("export.md"))),
    processing: async () => (await observer.app.sources.documents())[0]!.versions[0]!.processing,
  },
  "pull request": {
    reply: observed,
    async add() {
      gitHub.pulls = [{ number: 7, mergedAt: minutesAgo(600), updatedAt: minutesAgo(600) }]
      await post(REPOSITORIES, { repository: "example/harbor" })
      await post(`${REPOSITORIES}/example/harbor/backfill`, { since: minutesAgo(700) })
    },
    processing: async () => (await observer.app.sources.pullRequests("example/harbor"))[0]!.processing,
  },
}

describe.each(["document", "pull request"] as const)("a process that is killed while it reads a %s", kind => {
  const { reply, add, processing } = KINDS[kind]

  test.each([
    ["while the model is asked", undefined, { calls: 2, committed: 0, attempts: 2 }],
    ["once the model answered", Boundary.Answered, { calls: 2, committed: 0, attempts: 2 }],
    ["once its Beliefs are committed", Boundary.Committed, { calls: 1, committed: 1, attempts: 2 }],
    ["once it is settled", Boundary.Settled, { calls: 1, committed: 1, attempts: 1 }],
  ])("%s leaves it to the next one, which admits it once", async (_, diesAfter, { calls, committed, attempts }) => {
    await add()
    const dying = drain({ diesAfter })
    if (diesAfter) vendor.reply(reply, reply)
    else {
      const asked = Promise.withResolvers<void>()
      vendor.reply(() => (asked.resolve(), hanging()), reply)
      await asked.promise
      await dying.exit("SIGKILL")
    }
    await dying.exit()
    expect(await tally()).toEqual({ commits: committed, beliefs: committed, sources: committed })
    const isSettled = diesAfter === Boundary.Settled
    expect(await processing()).toMatchObject({ state: isSettled ? "admitted" : "pending", attempts: 1, failure: null })

    const reads = gitHub.asked.filter(question => question.startsWith("diff")).length
    expect((await drain({ clockAheadMs: AFTER_LEASE_MS }).exit()).code).toBe(0)
    const { operationId, ...rest } = await processing()
    expect(rest).toMatchObject({ state: "admitted", attempts, failure: null })
    expect(await tally()).toEqual({ commits: 1, beliefs: 1, sources: 1 })
    expect(await observer.app.sources.admittedBy(operationId!)).toHaveLength(1)
    expect(vendor.received).toHaveLength(calls)
    // What is committed is found without GitHub.
    if (committed) expect(gitHub.asked.filter(question => question.startsWith("diff"))).toHaveLength(reads)
  })
})

test("what a killed process was reading does not stay in progress while paid work is paused, and a person can retry it", async () => {
  const { app, clock } = observer
  await app.sources.addDocument(documentOf("export.md"))
  vendor.reply(status(503), status(503), status(503), status(503))
  await app.sources.drain()
  expect((await KINDS.document.processing())).toMatchObject({ state: "pending", failure: { retryable: true } })

  const asked = Promise.withResolvers<void>()
  vendor.reply(() => (asked.resolve(), hanging()), stated)
  const dying = drain({ clockAheadMs: HOUR })
  await asked.promise
  await dying.exit("SIGKILL")
  await post("/api/runtime/paid-calls/pause", { reason: "The bill" })

  const VERSION = "/api/documents/export.md/versions/1"
  const seen = async () => [(await observer.send("GET", VERSION)).body.version.status.reason, (await observer.send("GET", "/api/runtime/tasks")).body.items[0].state]
  expect(await seen()).toEqual(["processing", "running"])
  await observer.send("POST", `${VERSION}/retry`).then(({ status }) => expect(status).toBe(409))
  clock.advance(HOUR + AFTER_LEASE_MS)
  expect(await seen()).toEqual(["paid_calls_paused", "pending"])
  await post(`${VERSION}/retry`)
  expect(await KINDS.document.processing()).toMatchObject({ state: "pending", attempts: 0, failure: null, isRunning: false })

  await post("/api/runtime/paid-calls/resume")
  expect(await app.sources.drain()).toMatchObject({ admitted: 1, pending: 0 })
  expect(await tally()).toEqual({ commits: 1, beliefs: 1, sources: 1 })
})

test("a process that is killed between two pages keeps the pages it has, and no sync counts before its last page", async () => {
  const numbers = [1, 2, 3, 4, 5]
  vendor.reply(...numbers.map(() => nothing))
  const found = async () => (await observer.app.sources.pullRequests("example/harbor")).map(({ number }) => number).toSorted((a, b) => a - b)
  const killedAt = async (question: string, clockAheadMs: number) => {
    const asked = Promise.withResolvers<void>()
    gitHub.answer = now => (now === question ? (asked.resolve(), hanging()) : undefined)
    const dying = drain({ clockAheadMs })
    await asked.promise
    await dying.exit("SIGKILL")
    gitHub.answer = () => {}
    gitHub.asked.length = 0
  }
  await post(REPOSITORIES, { repository: "example/harbor" })
  // Merged after the repository was added, the first one last.
  gitHub.pulls = numbers.map(number => ({ number, mergedAt: minutesAgo(-number), updatedAt: minutesAgo(-number) }))
  await killedAt("list 3", HOUR)
  expect(await found()).toEqual([2, 3, 4, 5])
  expect((await observer.app.sources.repositories())[0]).toMatchObject({ lastSyncedAt: null })
  expect((await drain({ clockAheadMs: 2 * HOUR }).exit()).code).toBe(0)
  expect(gitHub.asked.filter(question => question.startsWith("list"))).toEqual(["list 1", "list 2", "list 3"])
  expect(await found()).toEqual(numbers)

  // Merged long before, so only a backfill finds them. The sync before it stops at its first page.
  gitHub.pulls = [11, 12, 13, 14, 15].map(number => ({ number, mergedAt: minutesAgo(600 + number), updatedAt: minutesAgo(600 + number) }))
  await post(`${REPOSITORIES}/example/harbor/backfill`, { since: minutesAgo(700) })
  await killedAt("list 2", 3 * HOUR)
  expect(await found()).toEqual([...numbers, 11, 12])
  vendor.reply(...gitHub.pulls.map(() => nothing))
  expect((await drain({ clockAheadMs: 4 * HOUR }).exit()).code).toBe(0)
  expect(gitHub.asked.filter(question => question.startsWith("list"))).toEqual(["list 1", "list 2", "list 3"])
  expect(await found()).toEqual([...numbers, 11, 12, 13, 14, 15])
  const [repository] = await observer.app.sources.repositories()
  expect(repository).toMatchObject({ failure: null, backfill: { finishedAt: expect.any(String) }, pullRequests: { pending: 0, empty: 10, failed: 0 } })
  expect(vendor.received).toHaveLength(10)
})

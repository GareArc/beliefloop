// The pause of all paid calls and the end of a halt, over every kind of paid work. SIMULATED: the vendor of the model, which
// counts what it is asked, GitHub and the encoder. Everything else is what a normal start binds.
import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { CONCLUSIONS, DOCUMENTS, PULL_REQUESTS } from "../../evals/development/scenario"
import { githubDouble } from "../../scripts/github-double"
import { type Application, compose, DEFAULT_SETTINGS } from "../../src/composition"
import { type Clock, systemClock } from "../../src/shared/clock"
import { FakeGitHub, fromScenario } from "../github"
import { SIMULATED_IDENTITY } from "../identity"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { answerAsVendor, type VendorOptions } from "../simulated-vendor"
import type { ProcessOptions } from "./dispatch-process"
import { conclude, createFinding, discuss, publishedBy } from "./interaction-support"
import { encoderA } from "./memory-support"
import { fillQueue } from "./queue-support"
import { spawnApp } from "./spawn-app"
import { createEmptyDatabase, memoryUrlOf } from "./support"

// Nobody calls this. It tells `bun test --changed` what the process depends on, which a type alone does not.
export const spawned = () => import("./dispatch-process")

setDefaultTimeout(90_000)
process.env[SIMULATED_KEY] = "sk-simulated"

const answers: VendorOptions = { isUrgent: false, skepticAsks: false, asked: [] }
const { asked } = answers
// What happens while the next call of one role is on its way. That call is then answered with something unusable, which
// makes the caller ask once more.
type Interruption = { role: string; act: () => Promise<unknown> }
let interruption = null as Interruption | null
let status = 200
// A key that the vendor does not accept.
let refusedKey: string | null = null
let atAcknowledgment = -1
const vendor = Bun.serve({
  port: 0,
  async fetch(request) {
    const { messages } = (await request.json()) as { messages: { role: string; content: string }[] }
    const answer = messages.some(({ content }) => content === "Simulated") ? simulatedAnswer() : answerAsVendor(messages, answers)
    if (status !== 200) return new Response("kestrel says no", { status })
    if (request.headers.get("authorization") === `Bearer ${refusedKey}`) return new Response("kestrel says no", { status: 401 })
    const current = interruption
    if (!current || current.role !== asked.at(-1)) return Response.json(answer)
    interruption = null
    await current.act()
    atAcknowledgment = asked.length
    return Response.json({ ...answer, choices: [{ message: { role: "assistant", content: "{}" }, finish_reason: "stop" }] })
  },
})
// For the cognitive roles that a spawned process simulates.
function simulatedAnswer() {
  asked.push("simulated")
  return { model: "served", choices: [{ message: { role: "assistant", content: JSON.stringify({ answer: "Yes" }) }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } }
}
const vendorUrl = `${vendor.url.origin}/v1`
afterAll(() => vendor.stop(true))

let ends: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const end of ends.reverse()) await end()
  ends = []
  asked.length = 0
  interruption = null
  status = 200
  refusedKey = null
})

async function start({ github = new FakeGitHub([]), settingsKey }: { github?: FakeGitHub; settingsKey?: string } = {}) {
  const database = await createEmptyDatabase()
  let ahead = 0
  const clock: Clock = { now: () => new Date(Date.now() + ahead), after: systemClock.after }
  const events: string[] = []
  // One run at a time, so that no other call is on its way while the vendor counts. A second call is a restart.
  const settings = { ...DEFAULT_SETTINGS, retryDelayMs: 1, pollMs: 20, concurrentRuns: 1 }
  const open = async () => {
    const app = await compose(
      { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), settingsKey, host: "127.0.0.1", port: 0 },
      { identity: SIMULATED_IDENTITY, log: event => void events.push(event), clock, settings, modelDefaults: simulatedModels(vendorUrl), encoder: encoderA(), github },
    )
    ends.push(async () => {
      await app.investigations.runtime.stop()
      await app.close()
    })
    return app
  }
  ends.push(() => database.drop())
  return { app: await open(), open, events, github, settings, advance: (ms: number) => void (ahead += ms) }
}

const BY_ALEX = { by: "alex", at: "2026-12-20T09:00:00.000Z" }
const pause = (app: Application) => app.paidCalls.pause({ ...BY_ALEX, reason: "The bill is too high" })
const callsOf = (role: string) => asked.filter(entry => entry === role).length
const rows = async ({ database: { db } }: Application, query: string) => Array.from(await db.execute(sql.raw(query)))

type Started = Awaited<ReturnType<typeof start>>

// Pauses while the first call of `role` is on its way. That call ends, the next one is refused, and the work goes back as
// it was. Another process, or the same one after a restart, leaves it alone too, until somebody releases the pause.
async function interrupt({ app, open }: Started, role: string, work: (app: Application) => Promise<unknown>, waiting: () => Promise<object[]>) {
  const before = callsOf(role)
  const queued = await waiting()
  interruption = { role, act: () => pause(app) }
  await work(app)
  expect([callsOf(role), asked.length]).toEqual([before + 1, atAcknowledgment])
  expect(await waiting()).toEqual(queued)
  const [ended] = await rows(app, "select data from trace_events where name = 'run.ended' order by timestamp desc limit 1")
  expect(ended).toMatchObject({ data: { status: "cancelled", failure: { code: "paused" } } })

  const restarted = await open()
  for (const process of [app, restarted]) await work(process)
  expect(asked).toHaveLength(atAcknowledgment)
  expect(await waiting()).toEqual(queued)
  await restarted.paidCalls.release(BY_ALEX)
  await work(restarted)
  expect(callsOf(role)).toBeGreaterThan(before + 1)
  expect(await waiting()).toEqual([])
}

test("each kind of work stops between two calls, waits over a restart and is done once after the release", async () => {
  const started = await start({ github: new FakeGitHub([fromScenario("webLimit")]) })
  const { app, advance, settings } = started
  const { sources, interaction, investigations } = app
  const drain = ({ sources }: Application) => sources.drain()
  const deliveries = () => rows(app, "select id, state, attempts, claim, failure from intake_deliveries where state = 'pending'")

  await sources.addDocument({ name: DOCUMENTS.rule.name, content: DOCUMENTS.rule.text, guidance: true })
  await interrupt(started, "extraction", drain, deliveries)

  await sources.addRepository(PULL_REQUESTS.webLimit.repository)
  await sources.backfill(PULL_REQUESTS.webLimit.repository)
  // GitHub is asked during a pause, and the pull request then waits for the model.
  await pause(app)
  const before = asked.length
  expect(await drain(app)).toMatchObject({ pending: 1, paused: true })
  expect(asked).toHaveLength(before)
  await app.paidCalls.release(BY_ALEX)
  await interrupt(started, "extraction", drain, deliveries)

  const investigate = ({ investigations: { runtime } }: Application) => runtime.drain()
  // No task is started while calls are paused, so its Beliefs and not a task wait.
  await pause(app)
  expect(await investigate(app)).toMatchObject({ completed: 0, failed: 0, pending: 0, paused: true })
  expect(await rows(app, "select task_id from dispatches")).toEqual([])
  await app.paidCalls.release(BY_ALEX)
  const tasks = () => rows(app, "select task_id, state, attempts, claim, failure from dispatches where state = 'pending'")
  interruption = { role: "plan", act: () => pause(app) }
  expect(await investigate(app)).toMatchObject({ completed: 0, failed: 0, paused: true })
  expect(asked).toHaveLength(atAcknowledgment)
  const waiting = await tasks()
  expect(waiting.length).toBeGreaterThan(0)
  expect(waiting.map(({ attempts, claim, failure }) => ({ attempts, claim, failure }))).toEqual(waiting.map(() => ({ attempts: 0, claim: null, failure: null })))
  const other = await started.open()
  expect(await investigate(other)).toMatchObject({ completed: 0, paused: true })
  expect(asked).toHaveLength(atAcknowledgment)
  await other.paidCalls.release(BY_ALEX)
  // It goes on without a restart.
  expect(await investigate(app)).toMatchObject({ failed: 0, pending: 0, waitingCandidates: 1 })
  expect(await tasks()).toEqual([])

  advance(settings.candidates.quietMs)
  interruption = { role: "review", act: () => pause(app) }
  expect(await investigate(app)).toMatchObject({ failed: 0, pending: 1, paused: true })
  expect([callsOf("review"), asked.length]).toEqual([1, atAcknowledgment])
  expect((await interaction.list()).total).toBe(0)
  expect(await tasks()).toMatchObject([{ attempts: 0, claim: null, failure: null }])
  await investigate(await started.open())
  expect(asked).toHaveLength(atAcknowledgment)
  await app.paidCalls.release(BY_ALEX)
  expect(await investigate(app)).toMatchObject({ failed: 0, pending: 0, waitingCandidates: 0 })
  const [finding, ...others] = (await interaction.list()).findings
  expect(others).toEqual([])

  // People go on working during a pause. What they ask for waits.
  await pause(app)
  await discuss(interaction, finding!.ticket.id)
  await conclude(interaction, finding!.ticket.id)
  await app.paidCalls.release(BY_ALEX)
  await interrupt(
    started,
    "extraction",
    ({ interaction }) => interaction.processResolutions(),
    () => rows(app, "select ticket_id, attempts, claim, last_failure from ticket_resolutions where admission is null"),
  )

  const guidance = async () => (await sources.pendingMaintenance()).map(({ document, version }) => ({ document, version }))
  await interrupt(started, "dream", ({ investigations: { maintenance } }) => maintenance.pass(), guidance)

  // Nothing of it was written twice.
  const admitted = (await app.core.read({ after: 0, limit: 100 })).flatMap(({ beliefs }) => beliefs.map(({ claim }) => claim))
  expect(new Set(admitted).size).toBe(admitted.length)
  expect(await rows(app, "select operation_id from commits group by operation_id having count(*) > 1")).toEqual([])
  expect((await interaction.list()).total).toBe(1)
  expect(await investigations.runtime.drain()).toMatchObject({ failed: 0, pending: 0 })
})

test("a request that the gate refuses after it was admitted takes nothing from the budget of its task", async () => {
  const { app } = await start()
  await app.sources.addDocument({ name: DOCUMENTS.rule.name, content: DOCUMENTS.rule.text })
  await app.sources.drain()
  // The pause comes between the check before the call and the call itself.
  const { check, issue } = app.paidCalls
  let refusals = 0
  app.paidCalls.check = async () => {}
  app.paidCalls.issue = async send => {
    if (refusals++ === 0) await pause(app)
    return issue(send)
  }
  const before = asked.length
  expect(await app.investigations.runtime.drain()).toMatchObject({ failed: 0, paused: true })
  expect(asked).toHaveLength(before)
  const unsent = await rows(app, "select 1 from trace_events where name = 'call.ended' and data -> 'failure' ->> 'code' = 'paused'")
  expect(unsent).toHaveLength(1)
  Object.assign(app.paidCalls, { check, issue })
  await app.paidCalls.release(BY_ALEX)
  expect(await app.investigations.runtime.drain()).toMatchObject({ failed: 0, pending: 0 })
  const budgets = await rows(app, "select distinct data -> 'invocation' -> 'budget' ->> 'maxModelCalls' as calls from trace_events where name = 'run.started' and run_id in (select run_id from trace_runs where task_id like 'investigate-%') and data -> 'invocation' -> 'actor' ->> 'kind' = 'investigator'")
  expect(budgets).toEqual([{ calls: String(DEFAULT_SETTINGS.limits.modelCalls) }])
})

describe("a wrong configuration", () => {
  const SETTINGS_KEY = "simulated-settings-key-of-32-characters"
  const send = async (app: Application, method: string, path: string, body?: object) => {
    const response = await app.api.request(path, { method, headers: { "Content-Type": "application/json" }, ...(body && { body: JSON.stringify(body) }) })
    const answer = (await response.json()) as any
    expect([path, response.status, response.ok ? null : answer]).toEqual([path, 200, null])
    return answer
  }
  // The same key once more, as after the account behind it got credit. Nobody can tell from the outside whether that
  // corrects something.
  async function storeKeyAgain(app: Application) {
    const { version } = await send(app, "GET", "/api/settings/models")
    await send(app, "PUT", "/api/settings/models/providers/deepseek/credential", { expectedVersion: version, credential: { action: "replace", value: process.env[SIMULATED_KEY] } })
  }

  test("holds up every kind of work until its key is stored again, and no longer", async () => {
    const { app, events } = await start({ github: new FakeGitHub([fromScenario("webLimit")]), settingsKey: SETTINGS_KEY })
    const { sources, investigations } = app
    status = 401
    await sources.addDocument({ name: DOCUMENTS.rule.name, content: DOCUMENTS.rule.text, guidance: true })
    expect(await sources.drain()).toMatchObject({ pending: 1, halted: true })
    expect(await sources.drain()).toMatchObject({ pending: 1, halted: true })
    expect([asked.length, sources.isHalted()]).toEqual([1, true])
    // The account has no credit yet.
    await storeKeyAgain(app)
    expect(await sources.drain()).toMatchObject({ pending: 1, halted: true })
    expect(asked).toHaveLength(2)

    status = 200
    await storeKeyAgain(app)
    expect(await sources.drain()).toMatchObject({ admitted: 1, pending: 0, halted: false })
    expect(sources.isHalted()).toBe(false)
    // Something that the rule can be compared with.
    await sources.addRepository(PULL_REQUESTS.webLimit.repository)
    await sources.backfill(PULL_REQUESTS.webLimit.repository)
    await sources.drain()
    await app.memory.sync.catchUp()

    status = 401
    expect(await investigations.runtime.drain()).toMatchObject({ completed: 0, failed: 0, halted: true })
    const afterHalt = asked.length
    expect(await investigations.maintenance.pass()).toEqual([])
    expect(await investigations.maintenance.pass()).toEqual([])
    expect(asked).toHaveLength(afterHalt + 1)
    expect([await investigations.runtime.isHalted(), await investigations.maintenance.isHalted()]).toEqual([true, true])
    status = 200
    await storeKeyAgain(app)
    // Without waiting for the next poll, so that a person can start it at once.
    expect([await investigations.runtime.isHalted(), await investigations.maintenance.isHalted()]).toEqual([false, false])
    expect(await investigations.runtime.drain()).toMatchObject({ failed: 0, pending: 0, halted: false })
    expect((await investigations.maintenance.pass()).length).toBeGreaterThan(0)
    // Investigator and Skeptic both investigate, and each has a model of its own.
    expect(events.filter(event => event.endsWith("_halted"))).toEqual(["deliveries_halted", "deliveries_halted", "dispatch_halted", "dispatch_halted", "maintenance_halted"])
  })

  test("that is corrected never ends a pause", async () => {
    const { app } = await start({ settingsKey: SETTINGS_KEY })
    status = 401
    await app.sources.addDocument({ name: DOCUMENTS.rule.name, content: DOCUMENTS.rule.text })
    await app.sources.drain()
    await pause(app)
    status = 200
    await storeKeyAgain(app)
    expect(await app.sources.drain()).toMatchObject({ pending: 1, halted: false, paused: true })
    expect([asked.length, (await app.paidCalls.state()).isPaused]).toEqual([1, true])
    await app.paidCalls.release(BY_ALEX)
    expect(await app.sources.drain()).toMatchObject({ admitted: 1, pending: 0 })
  })

  test.each([false, true])("ends in the same process once an Admin stores another key over HTTP, and if calls are paused (%p) only after they are resumed", async isPaused => {
    const { app } = await start({ settingsKey: SETTINGS_KEY })
    const { sources, interaction, investigations } = app
    // One of each: a document, a conclusion and Beliefs that nobody investigated.
    const ticket = await publishedBy(interaction, await (await createFinding(app.database)).approve())
    await discuss(interaction, ticket.id)
    await conclude(interaction, ticket.id)
    await sources.addDocument({ name: DOCUMENTS.rule.name, content: DOCUMENTS.rule.text })
    await app.memory.sync.catchUp()
    const work = async () => ({ documents: await sources.drain(), conclusions: await interaction.processResolutions(), investigation: await investigations.runtime.drain() })
    const settled = async () =>
      (await rows(app, `select (select count(*)::int from intake_deliveries where state = 'admitted') as documents,
        (select count(*)::int from ticket_resolutions where admission is not null) as conclusions,
        (select count(*)::int from dispatches where state = 'completed') > 0 as "isInvestigated"`))[0]
    const nothing = { documents: 0, conclusions: 0, isInvestigated: false }

    refusedKey = "sk-simulated"
    expect(await work()).toMatchObject({ documents: { halted: true }, investigation: { halted: true } })
    expect([sources.isHalted(), interaction.isHalted(), await investigations.runtime.isHalted()]).toEqual([true, true, true])
    const refused = asked.length
    // One refusal for the document, the conclusion and each of the two roles that investigate, and then none asks again.
    expect(asked.toSorted()).toEqual(["extraction", "extraction", "plan", "plan"])
    await work()
    expect([asked.length, await settled()]).toEqual([refused, nothing])

    if (isPaused) await send(app, "POST", "/api/runtime/paid-calls/pause", { reason: "The bill" })
    const { version } = await send(app, "GET", "/api/settings/models")
    const stored = await send(app, "PUT", "/api/settings/models/providers/deepseek/credential", { expectedVersion: version, credential: { action: "replace", value: "sk-simulated-corrected" } })
    expect(stored.version).toBe(version + 1)
    if (isPaused) {
      expect(await work()).toMatchObject({ documents: { paused: true }, investigation: { paused: true } })
      expect([asked.length, await settled()]).toEqual([refused, nothing])
      await send(app, "POST", "/api/runtime/paid-calls/resume", {})
    }
    expect(await work()).toMatchObject({ documents: { admitted: 1, pending: 0, halted: false }, investigation: { failed: 0, pending: 0, halted: false } })
    expect(await settled()).toEqual({ documents: 1, conclusions: 1, isInvestigated: true })
    expect([sources.isHalted(), interaction.isHalted(), await investigations.runtime.isHalted()]).toEqual([false, false, false])
    expect(await rows(app, "select operation_id from commits group by operation_id having count(*) > 1")).toEqual([])
  })
})

test("two servers stay silent during a pause, also after a restart, and one release lets them do everything once", async () => {
  const database = await createEmptyDatabase()
  const github = githubDouble(["webLimit"])
  const double = Bun.serve({ port: 0, fetch: github.fetch })
  const { app, ticketId } = await fillQueue(database.url, vendorUrl, double.url.origin)
  const simulation: ProcessOptions = { vendorUrl, githubUrl: double.url.origin, ticketUrl: "http://127.0.0.1:1" }
  const serve = () => spawnApp({ DATABASE_URL: database.url, BACKGROUND_WORK: "full", [SIMULATED_KEY]: "sk-simulated", SIMULATION: JSON.stringify(simulation) }, ["tests/integration/dispatch-process.ts", "serve"])
  // Longer than any interval at which a server looks for work.
  const WATCHED_MS = 6_000
  let servers: ReturnType<typeof serve>[] = []
  try {
    asked.length = 0
    await pause(app)
    for (const _ of ["before", "after a restart"]) {
      servers = [serve(), serve()]
      await Promise.all(servers.map(server => server.waitUntilListening()))
      await app.sources.addVersion({ name: DOCUMENTS.exception.name, content: `${DOCUMENTS.exception.text}\nThis waits ${_}.\n` })
      await Bun.sleep(WATCHED_MS)
      expect(asked).toEqual([])
      await Promise.all(servers.map(server => server.exit("SIGTERM")))
    }
    const untouched = await rows(app, "select state, attempts, claim, failure from intake_deliveries")
    // The pull request was collected meanwhile.
    expect(untouched).toEqual(Array.from({ length: 4 }, () => ({ state: "pending", attempts: 0, claim: null, failure: null })))
    expect(await rows(app, "select 1 from dispatches")).toEqual([])

    servers = [serve(), serve()]
    await Promise.all(servers.map(server => server.waitUntilListening()))
    await app.paidCalls.release(BY_ALEX)
    const progress = async () =>
      (await rows(app, `select (select count(*)::int from intake_deliveries where settled_at is not null) as deliveries,
        (select count(*)::int from ticket_resolutions where admission is not null) as conclusions,
        exists (select from dispatches where state = 'completed') and not exists (select from dispatches where state <> 'completed') as "isInvestigated"`))[0]!
    const done = { deliveries: 4, conclusions: 1, isInvestigated: true }
    for (const end = Date.now() + 40_000; Date.now() < end && !Bun.deepEquals(await progress(), done); ) await Bun.sleep(200)
    expect(await progress()).toEqual(done)
    await Bun.sleep(1_000)

    // Another pause stops both of them while they are at work.
    await pause(app)
    const acknowledged = asked.length
    await app.sources.addDocument({ name: "later.md", content: "# Later\nThis waits too.\n" })
    await Bun.sleep(WATCHED_MS)
    expect(asked).toHaveLength(acknowledged)
    expect(await rows(app, "select operation_id from commits group by operation_id having count(*) > 1")).toEqual([])
    expect(await rows(app, "select task_id from trace_runs where task_id not like '%maint%' group by task_id having count(*) > 1")).toEqual([])
    expect(await app.interaction.inspect(ticketId)).toMatchObject({ value: { resolution: { conclusion: CONCLUSIONS.scoped.text } } })
  } finally {
    await Promise.all(servers.map(server => server.exit("SIGTERM")))
    await app.close()
    await database.drop()
    await double.stop(true)
  }
})

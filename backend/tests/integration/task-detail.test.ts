// One task and the diagnostics of the server (#118), over HTTP on the composed application and PostgreSQL. SIMULATED: the
// model, which counts what it is asked, GitHub and the sign-in. Rows stand for what another process left behind.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { ActorKind, type BeliefRef, type Judgment } from "../../contracts"
import { API_OPERATIONS, type RuntimeDiagnostics, type RuntimeTask, type RuntimeTaskDetail } from "../../contracts/http"
import { EXAMPLES } from "../../contracts/http/examples"
import { dispatches } from "../../src/infrastructure/postgres/schema/dispatch"
import { seeds } from "../../src/infrastructure/postgres/schema/scheduling"
import { ControlledClock } from "../clock"
import { draft, prepared } from "../contract/examples"
import { FakeGitHub, fromScenario } from "../github"
import { extracted } from "../ingestion-harness"
import { SIMULATED_KEY } from "../simulated-services"
import { historian } from "./evidence-support"
import { conclude, createFinding, publishedBy } from "./interaction-support"
import { documentOf, startProcess } from "./operational-support"
import { administer, createEmptyDatabase, memoryUrlOf } from "./support"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

const NOW = Date.parse("2026-12-20T09:00:00.000Z")
const HARBOR = "example/harbor"
const RULE = extracted({ claim: "Exports are CSV.", evidence: [{ lines: "L2", quote: "Exports are written as CSV." }] })
// It counts every request, refuses one key and can do something while an answer is on its way.
const vendor = { calls: 0, status: 200, refusedKey: null as string | null, during: null as (() => Promise<unknown>) | null }
const server = Bun.serve({
  port: 0,
  async fetch(request) {
    vendor.calls += 1
    await request.text()
    const { during } = vendor
    vendor.during = null
    await during?.()
    if (request.headers.get("authorization") === `Bearer ${vendor.refusedKey}`) return new Response("kestrel says no", { status: 401 })
    if (vendor.status !== 200) return new Response("kestrel says no", { status: vendor.status })
    // After an interruption the answer is of no use, so the caller wants to ask once more.
    const content = during ? "{}" : JSON.stringify({ beliefs: [RULE] })
    return Response.json({ model: "served", choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })
  },
})
afterAll(() => server.stop(true))

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let open: Awaited<ReturnType<typeof startProcess>>[] = []
async function start(options: Parameters<typeof startProcess>[2] = {}) {
  const started = await startProcess(database.url, `${server.url.origin}/v1`, options)
  open.push(started)
  const ask = async (method: string, path: string, body?: object, status = 200) => {
    const answer = await started.send(method, path, "alex", body)
    expect([path, answer.status, answer.body]).toEqual([path, status, answer.body])
    return answer.body
  }
  const list = async (query = ""): Promise<RuntimeTask[]> => (await ask("GET", `/api/runtime/tasks${query}`)).items
  const detail = (id: string): Promise<RuntimeTaskDetail> => ask("GET", `/api/runtime/tasks/${encodeURIComponent(id)}`)
  return {
    ...started,
    ask,
    list,
    detail,
    missing: (id: string) => ask("GET", `/api/runtime/tasks/${encodeURIComponent(id)}`, undefined, 404),
    diagnostics: async () => {
      const found: RuntimeDiagnostics = await ask("GET", "/api/runtime/diagnostics")
      return { ...found, of: Object.fromEntries(found.schedule.map(entry => [entry.kind, entry])) }
    },
    // Calls the first thing that helps, with the parameters that the answer names.
    recover: async ({ recovery: [first] }: RuntimeTaskDetail, body: object = {}) => {
      const { method, path } = API_OPERATIONS[first!.operation!]
      return ask(method, Object.entries(first!.params ?? {}).reduce((url: string, [name, value]) => url.replace(`:${name}`, encodeURIComponent(value)), path), body)
    },
    count: async (query: string) => Number([...(await started.app.database.db.execute(sql.raw(`select count(*)::int as n from ${query}`)))][0]!.n),
  }
}
beforeEach(async () => {
  Object.assign(vendor, { calls: 0, status: 200, refusedKey: null, during: null })
  database = await createEmptyDatabase()
})
afterEach(async () => {
  await Promise.all(open.map(({ app }) => app.close()))
  open = []
  await database.drop()
})

type Started = Awaited<ReturnType<typeof start>>
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString()
async function admit({ app }: Started, name = "rule"): Promise<BeliefRef> {
  const basis = { source_refs: [{ source_id: `S-${name}`, locator: "L1" }], premise_refs: [], reason: "The line says so" }
  const { changes } = await historian(app).commit(ActorKind.Provider, `admit-${name}`, [{ type: "create", draft: draft({ basis }) }], [prepared(`S-${name}`, "Exports are CSV\n")])
  return changes[0]!.belief
}
const row = (taskId: string, fields: Partial<typeof dispatches.$inferInsert> = {}): typeof dispatches.$inferInsert => ({ taskId, role: ActorKind.Investigator, seeds: [], minWatermark: 1, causes: [], state: "pending", attempts: 1, claimableAt: at(0), ...fields })
// A completed investigation as the schedule leaves it: the task and its started Seeds.
async function completed({ app: { database: { db } } }: Started, taskId: string, refs: BeliefRef[]) {
  await db.insert(seeds).values(refs.map(ref => ({ beliefId: ref.belief_id, role: ActorKind.Investigator, origin: "evidence" as const, startedAt: at(0), taskId })))
  await db.insert(dispatches).values(row(taskId, { seeds: refs, state: "completed" }))
}
const recoveryIn = ({ recovery }: RuntimeTaskDetail) => recovery.map(({ code }) => code)

test("a task that a pause interrupts keeps its state over a restart and a corrected key, costs nothing meanwhile and is done once after the release", async () => {
  const settingsKey = "simulated-settings-key-of-32-characters"
  const clock = new ControlledClock(NOW)
  const first = await start({ settingsKey, clock })
  const id = "document/rules.md/1"
  await first.ask("POST", "/api/documents", { name: "rules.md", content: { text: documentOf("rules.md").content } })
  expect(await first.detail(id)).toMatchObject({ task: { state: "pending", waitsFor: "queued" }, origins: ["document_added"], attempts: { items: [], total: 0 }, recovery: [{ code: "wait", by: "nobody", operation: null }] })

  // The pause is acknowledged while the first call is on its way. The answer is unusable, and nothing may ask again.
  let running: RuntimeTaskDetail | null = null
  vendor.during = async () => {
    running = await first.detail(id)
    clock.advance(5_000)
    await first.ask("POST", "/api/runtime/paid-calls/pause", { reason: "The bill" })
  }
  await first.app.sources.drain()
  expect(running!).toMatchObject({ task: { state: "running" }, attempts: { items: [{ number: 1, outcome: "running", startedAt: at(0), endedAt: null, durationMs: null, failure: null }], total: 1 }, recovery: [] })
  expect(vendor.calls).toBe(1)
  const interrupted = await first.detail(id)
  expect(interrupted).toMatchObject({
    task: { state: "pending", waitsFor: "paused", attempts: 0, failure: null },
    attempts: { items: [{ number: 1, outcome: "cancelled", durationMs: 5_000, failure: { code: "paused" } }] },
    recovery: [{ code: "resume_paid_calls", by: "admin", operation: "resumePaidCalls", params: null }],
  })
  expect(JSON.stringify(interrupted)).not.toContain("The bill")

  // Meanwhile the vendor takes the key back. The pause outlives the process, and another key does not end it.
  vendor.refusedKey = "sk-simulated"
  await first.app.close()
  open = []
  const second = await start({ settingsKey, clock })
  await second.app.sources.drain()
  expect(await second.detail(id)).toEqual(interrupted)
  const { version } = await second.ask("GET", "/api/settings/models")
  await second.ask("PUT", "/api/settings/models/providers/deepseek/credential", { expectedVersion: version, credential: { action: "replace", value: "sk-simulated-corrected" } })
  for (const drain of [second.app.sources.drain, second.app.investigations.runtime.drain]) await drain()
  expect(await second.detail(id)).toEqual(interrupted)
  expect((await second.diagnostics()).of).toMatchObject({ investigation: { heldBy: "paused" }, sample: { heldBy: "paused", nextAt: null }, collection: { heldBy: "nothing_added" } })
  expect(vendor.calls).toBe(1)
  for (const path of [`/api/runtime/tasks/${encodeURIComponent(id)}`, "/api/runtime/diagnostics"]) expect(await second.send("GET", path, "robin")).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } })
  expect((await second.send("POST", "/api/runtime/paid-calls/resume", "robin")).status).toBe(403)

  await second.recover(interrupted)
  await second.app.sources.drain()
  await second.app.sources.drain()
  expect(vendor.calls).toBe(2)
  const done = await second.detail(id)
  expect(done).toMatchObject({ task: { state: "succeeded", waitsFor: null }, attempts: { items: [{ outcome: "cancelled" }, { number: 2, outcome: "completed", failure: null }], total: 2 }, recovery: [] })
  expect(done.links.map(({ ref }) => ref.kind)).toEqual(["document", "source"])
  expect((await second.ask("GET", "/api/beliefs")).total).toBe(1)
  expect(await second.count("(select operation_id from commits group by 1 having count(*) > 1) twice")).toBe(0)
  await second.ask("POST", "/api/documents/rules.md/versions/1/retry", {}, 409)
  for (const secret of ["kestrel", "sk-simulated", "The bill"]) expect(JSON.stringify([running, interrupted, done])).not.toContain(secret)
})

test("a refused key names what helps, and a failed document is tried again by the operation of its answer without a second output", async () => {
  const started = await start()
  const { app, detail, recover, clock } = started
  await app.sources.addDocument(documentOf("a b/c%.md"))
  const [listed] = await started.list()
  const id = listed!.id
  vendor.status = 401
  await app.sources.drain()
  const refused = await detail(id)
  expect(refused).toMatchObject({ task: { state: "pending", waitsFor: "model_rejected" }, attempts: { items: [{ outcome: "failed", failure: { code: "misconfigured", retryable: false } }] }, recovery: [{ code: "correct_model_configuration", by: "operator", operation: null }] })
  expect(JSON.stringify(refused)).not.toContain("kestrel")

  // What a run of the attempts out leaves behind.
  await app.database.db.execute(sql`update intake_deliveries set state = 'failed', attempts = 3, claim = null, settled_at = ${at(1)}, failure = '{"code":"malformed_output","message":"kestrel","retryable":false}'::jsonb`)
  vendor.status = 200
  const other = await start({ clock })
  const failed = await other.detail(id)
  expect(failed).toMatchObject({ task: { state: "failed", failure: { code: "malformed_output" } }, recovery: [{ code: "retry_documents", operation: "retryDocumentVersion", params: { document: "a b/c%.md", version: 1 } }] })
  expect(JSON.stringify(failed)).not.toContain("kestrel")
  await other.recover(failed)
  await other.app.sources.drain()
  expect((await other.detail(id)).task.state).toBe("succeeded")
  expect((await other.ask("GET", "/api/beliefs")).total).toBe(1)
  expect(await recover(failed).catch(() => "refused")).toBe("refused")
})

describe("an investigation", () => {
  test("runs, loses its process, is tried again and fails, and each time says why it is there and what helps", async () => {
    const started = await start()
    const { detail, app } = started
    const { db } = app.database
    const [seen, inferred] = [await admit(started), await admit(started, "other")]
    await db.execute(sql`update dispatch_cursor set watermark = (select watermark from belief_space)`)
    await db.insert(seeds).values([
      { beliefId: seen.belief_id, role: ActorKind.Investigator, origin: "evidence", startedAt: at(-3), taskId: "investigate-1-1" },
      { beliefId: inferred.belief_id, role: ActorKind.Investigator, origin: "inference", startedAt: at(-3), taskId: "investigate-1-1" },
    ])
    // One of its Beliefs came out of private work, which must not show.
    await db.insert(dispatches).values(row("investigate-1-1", { seeds: [seen, inferred], causes: ["admit-rule", "review-investigate-0-1-0-0-1"], claim: "other", claimableAt: at(5) }))
    // The process died, so its run has a beginning and no end.
    await historian(app).run(ActorKind.Investigator, "investigate-1-1", async () => ({}))
    await db.execute(sql`delete from trace_events where name = 'run.ended'`)
    await db.execute(sql`update trace_runs set next_sequence = next_sequence - 1`)

    const running = await detail("investigate-1-1")
    expect(running).toMatchObject({ task: { state: "running" }, origins: ["evidence", "inference"].map(origin => `new_${origin}`), causes: ["admit-rule"], attempts: { items: [{ outcome: "running", endedAt: null }] }, recovery: [] })
    expect(running.links).toMatchObject([{ ref: { kind: "belief", belief: seen } }, { ref: { kind: "belief", belief: inferred } }])

    await db.update(dispatches).set({ claimableAt: at(-1) })
    expect(await detail("investigate-1-1")).toMatchObject({ task: { state: "pending", waitsFor: "queued" }, attempts: { items: [{ outcome: "unfinished", durationMs: null }] }, recovery: [{ code: "wait" }] })

    // The model is asked, fails and says something that nobody may read.
    await historian(app).run(ActorKind.Investigator, "investigate-1-1", async () => Promise.reject(new Error("kestrel"))).catch(() => {})
    await db.update(dispatches).set({ claim: null, attempts: 2, failure: { code: "unavailable", message: "Not reachable", retryable: true }, claimableAt: at(5) })
    const waiting = await detail("investigate-1-1")
    expect(waiting).toMatchObject({ task: { waitsFor: "retry_scheduled", nextAttemptAt: at(5) }, attempts: { items: [{ number: 1, outcome: "unfinished" }, { number: 2, outcome: "failed", failure: { code: "unavailable" } }], total: 2 }, recovery: [{ code: "wait" }] })

    // A pause blocks it and changes nothing of what is stored.
    const stored = () => db.select().from(dispatches)
    const before = await stored()
    await started.ask("POST", "/api/runtime/paid-calls/pause", {})
    expect(await detail("investigate-1-1")).toMatchObject({ task: { ...waiting.task, waitsFor: "paused" }, attempts: waiting.attempts, recovery: [{ code: "resume_paid_calls" }] })
    expect(await stored()).toEqual(before)
    await started.ask("POST", "/api/runtime/paid-calls/resume")
    expect(await detail("investigate-1-1")).toEqual(waiting)

    await db.update(dispatches).set({ state: "failed" })
    const failed = await detail("investigate-1-1")
    expect(failed).toMatchObject({ task: { state: "failed", retry: null }, recovery: [] })
    expect(JSON.stringify([running, waiting, failed])).not.toMatch(/kestrel|review-/)
  })

  test("leads to its judgment and its published Tickets, and not to a question that was turned down", async () => {
    const started = await start()
    const { app, detail } = started
    const [seed, rule] = [await admit(started), await admit(started, "other")]
    const { judge, review } = historian(app)
    const question = (text: string, target: BeliefRef) => ({ type: "review" as const, classification: "open_question" as const, intent: { target: { ref: target }, question: text, reason: "Nobody says so", delivery: "board" as const }, basis: { source_refs: [], premise_refs: [target], reason: "The rule leaves it open" } })
    const write = (reads: (...refs: BeliefRef[]) => any[]): Judgment => ({ results: [{ seed, status: "covered", outputs: [{ ...question("Is CSV still wanted?", seed), reads: reads(seed, rule) }, { ...question("The secret question", rule), reads: reads(seed, rule) }] }] })
    await judge("investigate-1-1", [seed, rule], write)
    await completed(started, "investigate-1-1", [seed])
    const unpublished = await detail("investigate-1-1")
    expect(unpublished.links.map(({ ref }) => ref.kind)).toEqual(["belief", "judgment"])

    const ticket = await review("investigate-1-1", { resultIndex: 0, outputIndex: 0 }, [seed, rule], "approve", "Nobody answered it")
    await review("investigate-1-1", { resultIndex: 0, outputIndex: 1 }, [seed, rule], "suppress", "It is answered elsewhere")
    const found = await detail("investigate-1-1")
    expect(found.links.map(({ ref }) => ref)).toEqual([{ kind: "belief", belief: seed }, { kind: "judgment", operationId: "investigate-1-1" }, { kind: "ticket", ticketId: ticket!.id }] as never)
    expect(found).toEqual({ ...unpublished, links: found.links })
    expect(JSON.stringify(found)).not.toMatch(/secret question|suppress|answered elsewhere/)
    // The attempt is the public trace, and the ID of the task opens the judgment.
    await started.ask("GET", "/api/judgments/investigate-1-1")
  })
})

test("a pull request is linked to the reading that found it, and an archived repository says how to go on", async () => {
  const started = await start({ github: new FakeGitHub([fromScenario("webLimit"), fromScenario("importLimit")]) })
  const { app, ask, detail, list, recover } = started
  await app.sources.addRepository(HARBOR)
  await app.sources.backfill(HARBOR)
  await ask("POST", "/api/runtime/paid-calls/pause", {})
  await app.sources.drain()
  const { items: readings } = await ask("GET", `/api/integrations/github/repositories/${HARBOR}/syncs`)
  const found = readings.flatMap(({ id, kind, startedAt, pullRequests }: any) => pullRequests.map(({ taskId }: any) => ({ taskId, by: { id, repository: HARBOR, kind, startedAt } })))
  expect(found.map(({ taskId }: any) => taskId).toSorted()).toEqual((await list("?kind=pull_request")).map(({ id }) => id).toSorted())
  expect(found).toHaveLength(2)
  for (const { taskId, by } of found) expect(await detail(taskId)).toMatchObject({ foundBy: by, origins: ["pull_request_merged"], task: { waitsFor: "paused" } })

  await ask("POST", `/api/integrations/github/repositories/${HARBOR}/archive`)
  expect(await list("?kind=pull_request")).toEqual([])
  const [{ taskId, by }] = found
  const archived = await detail(taskId)
  expect(archived).toMatchObject({ foundBy: by, recovery: [{ code: "restore_repository", operation: "restoreRepository", params: { owner: "example", name: "harbor" } }] })
  await recover(archived)
  expect(recoveryIn(await detail(taskId))).toEqual(["enable_repository"])
  await recover(await detail(taskId), { enabled: true })
  expect(recoveryIn(await detail(taskId))).toEqual(["resume_paid_calls"])
  expect(vendor.calls).toBe(0)
})

test("every task of the list opens with the same record, and its attempts are the ones that Trace holds", async () => {
  const started = await start({ github: new FakeGitHub([fromScenario("webLimit")]) })
  const { app, list, detail } = started
  const finding = await createFinding(app.database, "investigate-1-1")
  const ticket = await publishedBy(app.interaction, await finding.approve())
  await conclude(app.interaction, ticket.id)
  await app.interaction.processResolutions()
  await app.sources.addRepository(HARBOR)
  await app.sources.backfill(HARBOR)
  await app.sources.addDocument({ ...documentOf("rules.md"), guidance: true })
  await app.sources.drain()
  await completed(started, "investigate-1-1", [finding.beliefs.change])
  const tasks = await list("?limit=100")
  expect(new Set(tasks.map(({ kind }) => kind))).toEqual(new Set(["document", "pull_request", "conclusion", "investigation", "maintenance"]))
  for (const task of tasks) {
    const found = await detail(task.id)
    expect(found.task).toEqual(task)
    const own = task.kind === "conclusion" ? `human-resolution-${ticket.id}` : task.id
    expect([task.kind, found.attempts.total]).toEqual([task.kind, found.attempts.items.length])
    if (task.kind === "investigation" || task.kind === "maintenance") expect(found.attempts.total).toBe(await started.count(`trace_runs where task_id = '${own}'`))
    else expect([task.kind, found.attempts.items.at(-1)?.outcome]).toEqual([task.kind, task.state === "succeeded" ? "completed" : "failed"])
    for (const { runId } of found.attempts.items) expect(await started.count(`trace_events where run_id = '${runId}' and sequence = 0`)).toBe(1)
  }
  const conclusion = await detail(`conclusion/${ticket.id}`)
  expect(conclusion).toMatchObject({ origins: ["ticket_resolved"], links: [{ ref: { kind: "ticket", ticketId: ticket.id } }] })
  const check = await detail(tasks.find(({ kind }) => kind === "maintenance")!.id)
  expect(check).toMatchObject({ origins: ["guidance_changed"], attempts: { items: [], total: 0 } })
  expect(check.links.map(({ ref }) => ref.kind)).toEqual(["document", "belief"])

  await app.database.db.execute(sql`update ticket_resolutions set admission = jsonb_build_object('status', 'failed', 'failure', '{"code":"unavailable","message":"Not reachable","retryable":true}'::jsonb)`)
  expect(await detail(`conclusion/${ticket.id}`)).toMatchObject({ task: { state: "failed" }, recovery: [{ code: "retry_conclusions", by: "member", operation: "retryResolution", params: { ticketId: ticket.id } }] })
})

test("a private review is as unknown as a task that never was", async () => {
  const started = await start()
  const { app, missing } = started
  const { db } = app.database
  await admit(started)
  await app.sources.addDocument(documentOf("rules.md"))
  const unknown = await missing("investigate-9-9")
  expect(unknown.error.message).not.toContain("private")
  const review = { candidate: { operationId: "investigate-1", output: { resultIndex: 0, outputIndex: 0 } }, round: 1 } as never
  const id = "review-investigate-1-0-0-1"
  expect(await missing(id)).toEqual(unknown)
  const before = await started.diagnostics()
  await db.insert(dispatches).values(row(id, { role: ActorKind.Skeptic, review }))
  await historian(app).run(ActorKind.Skeptic, id, async () => Promise.reject(new Error("kestrel"))).catch(() => {})
  for (const state of ["pending", "failed", "completed"] as const) {
    await db.update(dispatches).set({ state })
    expect(await missing(id)).toEqual(unknown)
    // Neither by a time nor by a figure.
    expect(await started.diagnostics()).toEqual(before)
  }
  // Another spelling of an ID, a part of one, a pattern and what no ID holds.
  for (const other of ["document/rules.md/01", "document/rules.md/2", "document/rules%2Emd/1", "document/%/1", "document/rules.md", "pull-request/example/harbor/7", "pull-request/Example/Harbor/99999999999", "conclusion/", "conclusion/%", "%", "investigate-1%"]) expect(await missing(other)).toEqual(unknown)
})

describe("the diagnostics", () => {
  test("tell how far the index follows, what comes next and what this hour allows, by the settings that apply", async () => {
    const started = await start()
    const { app, diagnostics, clock, ask } = started
    const empty = await diagnostics()
    expect(empty).toMatchObject({ observedAt: at(0), index: { lastCommit: 0 }, allowance: { from: at(0), until: at(60), beliefs: { limit: 200, started: 0, left: 200 }, inferred: { limit: 80, started: 0, left: 80 } }, retries: { attempts: 3, firstDelaySeconds: 60 } })
    expect(empty.schedule.map(({ kind }) => kind)).toEqual(EXAMPLES.getRuntimeDiagnostics.response.schedule.map(({ kind }) => kind))
    expect(empty.of).toMatchObject({ collection: { everySeconds: 300, heldBy: "nothing_added" }, exploration: { everySeconds: 21_600, lastAt: null, nextAt: null }, sample: { everySeconds: 21_600, nextAt: at(180), heldBy: null } })

    const refs = [await admit(started), await admit(started, "second"), await admit(started, "third")]
    const commits = await started.count("commits")
    const behind = await diagnostics()
    expect(behind.index).toMatchObject({ lastCommit: commits, projections: behind.index.projections.map(({ indexedTo }) => ({ behind: commits - indexedTo })) })
    expect(behind.index.projections.some(({ behind }) => behind === commits)).toBe(true)
    await app.memory.sync.catchUp()
    await app.memory.clusters.refresh()
    const caughtUp = await diagnostics()
    expect(caughtUp.index.projections.map(({ status, behind }) => [status, behind])).toEqual([["ready", 0], ["ready", 0]])

    // Two started in this hour, one of them inferred, and one in the hour before.
    const starts = [["evidence", 0], ["inference", 0], ["evidence", -10]] as const
    await app.database.db.insert(seeds).values(starts.map(([origin, minutes], index) => ({ beliefId: refs[index]!.belief_id, role: ActorKind.Investigator, origin, startedAt: at(minutes), taskId: "investigate-1-1" })))
    expect((await diagnostics()).allowance).toMatchObject({ beliefs: { started: 2, left: 198 }, inferred: { started: 1, left: 79 } })

    const { values } = await ask("GET", "/api/settings/runtime")
    await ask("PUT", "/api/settings/runtime", { expectedVersion: 0, values: { ...values, collection: { everyMinutes: 10 }, investigation: { ...values.investigation, isEnabled: false }, maintenance: { ...values.maintenance, takesSamples: false } } })
    await ask("POST", "/api/integrations/github/repositories", { repository: HARBOR })
    await app.sources.drain()
    clock.advance(60_000)
    const changed = await diagnostics()
    expect(changed.of).toMatchObject({ collection: { everySeconds: 600, lastAt: at(0), nextAt: at(10), heldBy: null }, investigation: { heldBy: "switched_off" }, exploration: { heldBy: "switched_off", nextAt: null }, sample: { heldBy: "switched_off", nextAt: null }, guidance: { heldBy: null } })
    // The component and the schedule tell the same time.
    expect((await ask("GET", "/api/runtime")).components.find(({ kind }: { kind: string }) => kind === "collection").nextRunAt).toBe(at(10))
    expect(vendor.calls).toBe(0)
  })

  test("name what holds everything up, and an index out of reach is no error", async () => {
    const off = await start({ backgroundWork: "off" })
    expect((await off.diagnostics()).of).toMatchObject({ investigation: { heldBy: "background_off" }, guidance: { heldBy: "background_off" }, projection: { heldBy: null } })
    const replay = await start({ backgroundWork: undefined })
    expect((await replay.diagnostics()).schedule.map(({ heldBy }) => heldBy)).toEqual(Array(6).fill("not_run_here"))
    const keyless = await start({ key: "ABSENT_MODEL_KEY" })
    expect((await keyless.diagnostics()).of).toMatchObject({ investigation: { heldBy: "model_key_missing" }, sample: { heldBy: "model_key_missing" } })
    await admit(keyless)
    await keyless.app.memory.sync.catchUp()
    const name = new URL(memoryUrlOf(database.url)).pathname.slice(1)
    await administer(`alter database ${name} with allow_connections false`)
    await administer(`select pg_terminate_backend(pid) from pg_stat_activity where datname = '${name}'`)
    const unreachable = await keyless.diagnostics()
    expect(unreachable).toMatchObject({ index: { lastCommit: 1 }, of: { projection: { heldBy: "unreachable" } } })
    for (const projection of unreachable.index.projections) expect(projection).toMatchObject({ status: "not_ready", indexedTo: 0, behind: 1 })
  })
})

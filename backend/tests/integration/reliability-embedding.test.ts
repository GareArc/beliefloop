// What a change of the embedding model may never do: touch a canonical record, mix two vector spaces, lose what was committed
// meanwhile, take the working index away or pay again and again. SIMULATED: the providers answer on localhost.
import { afterAll, afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { ActorKind, type BeliefRef, MutationType, ProjectionStatus } from "@beliefloop/contracts"
import { DEFAULT_SETTINGS } from "../../src/composition"
import { maintainProjections } from "../../src/composition/background"
import { ControlledClock } from "../clock"
import { SimulatedEmbedding } from "../doubles/model"
import { EMBEDDING_KEY, type EmbeddingApp, type EmbeddingAppOptions, type EmbeddingName, EMBEDDINGS, everythingIn, startEmbeddings, startWithEmbeddings } from "./embedding-support"
import { createFinding, discuss, publishedBy } from "./interaction-support"
import { commit, observe } from "./memory-support"
import { createEmptyDatabase } from "./support"

setDefaultTimeout(60_000)

const [vectors, elsewhere] = [startEmbeddings(), startEmbeddings()]
afterAll(() => Promise.all([vectors.stop(), elsewhere.stop()]))

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let open: EmbeddingApp[] = []
beforeEach(async () => {
  for (const server of [vectors, elsewhere]) server.clear()
  open = []
  database = await createEmptyDatabase()
})
afterEach(async () => {
  await Promise.all(open.map(({ app }) => app.close()))
  await database.drop()
})

async function start(options: EmbeddingAppOptions = {}) {
  const process = await startWithEmbeddings(database.url, vectors.url, { endpoints: [elsewhere.url], ...options })
  open.push(process)
  return process
}
async function fill({ app }: EmbeddingApp, from: number, to: number) {
  const refs: BeliefRef[] = []
  for (let index = from; index < to; index++) refs.push(await observe(app.core, `n-${index}`, { subject: `Topic ${index}`, claim: `Claim number ${index}` }))
  return refs
}
// An installation whose first model has indexed `count` Beliefs.
async function indexed(count: number, options?: EmbeddingAppOptions) {
  const process = await start(options)
  await process.allow()
  await fill(process, 0, count)
  await process.app.memory.sync.catchUp()
  vectors.clear()
  return process
}

const generations = async ({ store }: EmbeddingApp) => (await store.indexes()).map(({ space, active, checkpoint }) => ({ model: space.model, active, checkpoint }))
const semanticHits = (found: Awaited<ReturnType<EmbeddingApp["search"]>>) => (found.native_context as { channels: { semantic: { hits: unknown[] } | null } } | undefined)?.channels.semantic?.hits.length ?? null
const refused = (status: number, headers = {}) => new Response(null, { status, headers })

// Every document of the only generation, checked against the canonical Beliefs and against what its model makes of the text.
async function checkIndex({ app, store }: EmbeddingApp, model: EmbeddingName) {
  const { watermark, beliefs } = await app.core.snapshot()
  expect(await store.indexes()).toEqual([expect.objectContaining({ active: true, checkpoint: watermark, space: expect.objectContaining({ model, dimensions: EMBEDDINGS[model] }) })])
  const rows = await app.memoryStorage.database.db.execute<{ id: string; state: string; text: string; embedding: string }>(sql`select belief_id as id, state, text, to_jsonb(embedding)::text as embedding from projection_documents`)
  expect(rows.map(({ id, state }) => [id, state]).sort()).toEqual(beliefs.map(({ id, state }) => [id, state]).sort())
  const encoder = new SimulatedEmbedding({ model, dimensions: EMBEDDINGS[model] })
  const { vectors: expected } = await encoder.embed(rows.map(({ text }) => text))
  for (const [index, { embedding }] of rows.entries()) {
    const stored = JSON.parse(embedding) as number[]
    expect(stored).toHaveLength(EMBEDDINGS[model])
    expect(Math.max(...stored.map((value, position) => Math.abs(value - expected[index]![position]!)))).toBeLessThan(1e-6)
  }
  return rows.length
}

test("no change of the model touches a canonical record, and every index holds only vectors of its own model", async () => {
  const process = await start()
  const { app } = process
  await process.allow()
  // Observed, Asserted and Inferred Beliefs on shared captures, a Judgment with its trace, a Ticket, its discussion and its
  // conclusion, a replaced and a retired Belief.
  const finding = await createFinding(app.database)
  const ticket = await publishedBy(app.interaction, await finding.approve())
  await discuss(app.interaction, ticket.id)
  const [replacement, old] = [await finding.admit("newer", "The web editor takes 30 MB\n", "30 MB", { subject: "Web editor", claim: "The web editor takes 30 MB", kind: "asserted" }), await finding.admit("older", "The web editor takes 10 MB\n", "10 MB", { subject: "Web editor", claim: "The web editor takes 10 MB" })]
  await finding.retire(old!, replacement)
  await finding.retire(finding.beliefs.importing)
  await fill(process, 0, 5)
  await app.memory.sync.catchUp()
  const count = await checkIndex(process, "small")
  const canonical = await everythingIn(app.database)
  expect(canonical.tickets).toHaveLength(1)

  for (const model of ["medium", "large", "small", "large", "small", "huge", "small", "medium", "twin"] as const) {
    vectors.clear()
    await process.choose(model)
    expect(await app.memory.sync.catchUp()).toMatchObject({ rebuilt: true, activated: true })
    expect(await checkIndex(process, model)).toBe(count)
    // Each text once, and no other model was asked for anything.
    expect(new Set(vectors.textsOf(model)).size).toBe(vectors.textsOf(model).length)
    expect(vectors.seen.every(request => request.model === model)).toBe(true)
    const found = await process.search("Claim number 3")
    expect(found.status).toBe(ProjectionStatus.Ready)
    expect(semanticHits(found)).toBeGreaterThan(0)
    expect(await everythingIn(app.database)).toEqual(canonical)
  }
  // The same choice again builds nothing.
  vectors.clear()
  await process.choose("twin")
  expect(await app.memory.sync.catchUp()).toMatchObject({ rebuilt: false, applied: 0 })
  expect(vectors.seen).toEqual([])
})

test("only what decides about the vectors makes another index", async () => {
  const process = await start()
  await process.change({ providers: { ours: { adapter: "openai-compatible", label: "Ours", baseUrl: elsewhere.url } }, credentials: { ours: { action: "replace", value: "sk-1" } }, embedding: { provider: "ours", model: "medium", dimensions: 1536 } })
  await process.send("POST", "/api/runtime/paid-calls/resume", {})
  await fill(process, 0, 3)
  await process.app.memory.sync.catchUp()
  const isKept = async (change: object) => {
    elsewhere.clear()
    vectors.clear()
    await process.change(change)
    const { rebuilt } = await process.app.memory.sync.catchUp()
    expect(elsewhere.seen.length + vectors.seen.length > 0).toBe(rebuilt)
    return !rebuilt
  }
  expect(await isKept({ credentials: { ours: { action: "replace", value: "sk-2" } } })).toBe(true)
  expect(await isKept({ providers: { ours: { label: "Another name" } } })).toBe(true)
  expect(await isKept({ providers: { ours: { baseUrl: `${elsewhere.url}/` } } })).toBe(true)
  expect(await isKept({ concurrentCalls: 2 })).toBe(true)
  expect(await isKept({ embedding: { provider: "ours", model: "twin", dimensions: 1536 } })).toBe(false)
  expect(await isKept({ embedding: { provider: "vectors", model: "twin", dimensions: 1536 }, credentials: { vectors: { action: "replace", value: EMBEDDING_KEY } } })).toBe(false)
  // Each key went to its own address only.
  expect(new Set(vectors.seen.map(({ key }) => key))).toEqual(new Set([`Bearer ${EMBEDDING_KEY}`]))
})

const list = (data: object[]) => ({ data })
const at = (index: number, embedding: unknown) => ({ index, embedding })
const FAILURES: [string, string, NonNullable<typeof vectors.answer>][] = [
  ["a refused key", "misconfigured", () => refused(401)],
  ["no credit", "misconfigured", () => refused(402)],
  ["an unknown model", "misconfigured", () => refused(404)],
  ["a refused request", "invalid_input", () => refused(400)],
  ["a rate limit", "unavailable", () => refused(429, { "retry-after": "60" })],
  ["an outage", "unavailable", () => refused(503)],
  ["vectors of another length", "malformed_output", () => all => list(all.map((vector, index) => at(index, vector.slice(1))))],
  ["no vectors", "malformed_output", () => () => list([])],
  ["one vector too few", "malformed_output", () => all => list(all.slice(1).map((vector, index) => at(index, vector)))],
  ["vectors in another order", "malformed_output", () => all => list(all.map((vector, index) => at(all.length - 1 - index, vector)))],
  ["a value that is no number", "malformed_output", () => all => list(all.map((vector, index) => at(index, [null, ...vector.slice(1)])))],
  ["an infinite value", "malformed_output", () => all => new Response(JSON.stringify(list(all.map((vector, index) => at(index, vector)))).replace("[0,", "[1e999,"), { headers: { "content-type": "application/json" } })],
  ["empty vectors", "malformed_output", () => all => list(all.map((_, index) => at(index, [])))],
  ["an answer without its list", "malformed_output", () => () => ({ data: undefined })],
  ["vectors of another model", "misconfigured", () => () => ({ model: "surprise", ...list([]) })],
]
test("a provider that fails builds no index, leaves the earlier one at work and is asked again without loss", async () => {
  const process = await indexed(3)
  await process.choose("medium")
  for (const [name, code, answer] of FAILURES) {
    vectors.clear()
    vectors.answer = (request, count) => (request.model === "medium" ? answer(request, count) : null)
    const failure = await process.app.memory.sync.catchUp().then(() => null, error => error)
    expect([name, failure?.code]).toEqual([name, code])
    expect(JSON.stringify([failure.message, failure.cause ?? null])).not.toMatch(/sk-|Claim number/)
    expect(vectors.seen.length).toBeLessThanOrEqual(3)
    expect(await generations(process)).toEqual([{ model: "small", active: true, checkpoint: 3 }])
    const found = await process.search("Claim number 1")
    expect([name, found.status, semanticHits(found)]).toEqual([name, ProjectionStatus.Ready, 3])
  }
  vectors.answer = null
  expect(await process.app.memory.sync.catchUp()).toMatchObject({ activated: true })
  expect(await checkIndex(process, "medium")).toBe(3)
})

test("what is committed, replaced and retired while another index is built is searchable at once and is in the new one", async () => {
  const process = await indexed(40)
  const { app } = process
  const [first, second] = (await app.core.snapshot()).beliefs.map(({ id }) => ({ belief_id: id }))
  const canonical = async () => (await app.core.snapshot()).watermark
  const seen: string[] = []
  const change = async (label: string, work: () => Promise<unknown>) => {
    seen.push(label)
    await work()
  }
  // Each request of the build is a moment at which something else happens. It gets its answer once that is done.
  const moments: (() => Promise<unknown>)[] = [
    () =>
      change("while the snapshot is embedded", async () => {
        await observe(app.core, "late", { subject: "Latecomer", claim: "Zebra crossings need a permit" })
        await commit(app.core, "retire-first", ActorKind.Dream, [{ type: MutationType.Retire, target: first!, reason: "Outdated" }])
      }),
    () =>
      change("in the middle of the snapshot", async () => {
        // The page before this one has brought the earlier index up to date with its own model.
        const found = await process.search("Zebra crossings")
        expect(found.status).toBe(ProjectionStatus.Ready)
        const hits = await Promise.all(found.hits.map(ref => app.core.get(ref)))
        expect(hits.some(hit => hit.status === "ok" && hit.value.claim.startsWith("Zebra"))).toBe(true)
        for (const name of ["memory.semantic_search", "memory.lexical_search"]) expect(await app.memory.read.invoke(name, { text: "Zebra crossings" }, { outsideRun: true })).toMatchObject({ status: ProjectionStatus.Ready, hits: expect.arrayContaining([expect.anything()]) })
      }),
    () =>
      change("while the log is replayed", async () => {
        const ref = await observe(app.core, "second-again", { subject: "Topic 1", claim: "The corrected claim" })
        await commit(app.core, "retire-second", ActorKind.Dream, [{ type: MutationType.Retire, target: second!, reason: "Corrected", replacement: { ref } }])
      }),
  ]
  vectors.answer = async ({ model }) => {
    if (model === "medium") await moments.shift()?.()
    return null
  }
  await process.choose("medium")
  const before = await canonical()
  expect(await app.memory.sync.catchUp()).toMatchObject({ rebuilt: true, activated: true })
  expect(seen).toEqual(["while the snapshot is embedded", "in the middle of the snapshot", "while the log is replayed"])
  expect(await canonical()).toBe(before + 4)
  expect(await checkIndex(process, "medium")).toBe(42)
})

test("a choice that is taken back or replaced before its index is ready never gets one, and the last choice wins", async () => {
  const process = await indexed(40)
  const { sync } = process.app.memory
  const duringBuildOf = async (model: EmbeddingName, next: EmbeddingName) => {
    vectors.clear()
    vectors.answer = async (_, count) => {
      if (count === 1) await process.choose(next)
      return null
    }
    await process.choose(model)
    // A process of its own, so that nothing is left from an earlier build.
    await expect((await start()).app.memory.sync.catchUp()).rejects.toMatchObject({ code: "cancelled" })
    // The page that was on its way, and no other.
    expect(vectors.seen.map(request => [request.model, request.texts.length])).toEqual([[model, 32]])
    vectors.answer = null
  }
  await duringBuildOf("medium", "small")
  expect(await sync.catchUp()).toMatchObject({ rebuilt: false })
  await checkIndex(process, "small")

  await duringBuildOf("medium", "large")
  await duringBuildOf("large", "medium")
  expect(await generations(process)).toEqual([{ model: "small", active: true, checkpoint: 40 }])
  expect(await sync.catchUp()).toMatchObject({ rebuilt: true, activated: true })
  await checkIndex(process, "medium")
  // Back after the switch is a build like any other.
  await process.choose("small")
  expect(await sync.catchUp()).toMatchObject({ rebuilt: true, activated: true })
  await checkIndex(process, "small")
})

test("a pause in the middle of a build stops it, also over a restart, and it goes on without paying twice", async () => {
  const process = await indexed(70)
  vectors.answer = async (_, count) => {
    if (count === 1) await process.send("POST", "/api/runtime/paid-calls/pause", { reason: "Too expensive" })
    return null
  }
  await process.choose("medium")
  await expect(process.app.memory.sync.catchUp()).rejects.toMatchObject({ code: "paused" })
  expect(vectors.seen).toHaveLength(1)
  const later = await start()
  await expect(later.app.memory.sync.catchUp()).rejects.toMatchObject({ code: "paused" })
  expect(vectors.seen).toHaveLength(1)
  expect(await generations(process)).toEqual([{ model: "small", active: true, checkpoint: 70 }])
  await process.send("POST", "/api/runtime/paid-calls/resume", {})
  expect(await process.app.memory.sync.catchUp()).toMatchObject({ activated: true })
  expect(vectors.textsOf("medium")).toHaveLength(70)
  await checkIndex(process, "medium")
})

test("vectors that could not be stored are stored by the next try, and are not paid for again", async () => {
  const process = await indexed(40)
  const { database: storage } = process.app.memoryStorage
  const outage = () => storage.db.execute(sql.raw("create function refuse() returns trigger language plpgsql as $$ begin raise exception 'SIMULATED outage' using errcode = '53100'; end $$; create trigger refuse before insert on projection_documents execute function refuse()"))
  const repair = () => storage.db.execute(sql.raw("drop function refuse() cascade"))
  await process.choose("medium")
  await outage()
  for (let round = 0; round < 3; round += 1) await expect(process.app.memory.sync.catchUp()).rejects.toBeDefined()
  expect(vectors.textsOf("medium")).toHaveLength(40)
  expect(await generations(process)).toEqual([{ model: "small", active: true, checkpoint: 40 }])
  await repair()
  expect(await process.app.memory.sync.catchUp()).toMatchObject({ activated: true })
  expect(vectors.textsOf("medium")).toHaveLength(40)

  // The same for what is committed later.
  await fill(process, 40, 45)
  await outage()
  for (let round = 0; round < 3; round += 1) await expect(process.app.memory.sync.catchUp()).rejects.toBeDefined()
  await repair()
  expect(await process.app.memory.sync.catchUp()).toMatchObject({ applied: 5 })
  expect(vectors.textsOf("medium")).toHaveLength(45)
  await checkIndex(process, "medium")
})

test("an index is loaded in parts, so its size is not limited by the time that one database call may take", async () => {
  const process = await indexed(450)
  const { database: storage } = process.app.memoryStorage
  await storage.db.execute(sql.raw("create table calls (transaction xid8, rows int); create function count_rows() returns trigger language plpgsql as $$ begin insert into calls select pg_current_xact_id(), count(*) from added; return null; end $$; create trigger count_rows after insert on projection_documents referencing new table as added for each statement execute function count_rows()"))
  await process.choose("medium")
  expect(await process.app.memory.sync.catchUp()).toMatchObject({ activated: true })
  const calls = await storage.db.execute<{ rows: number }>(sql`select sum(rows)::int as rows from calls group by transaction`)
  expect(calls.reduce((sum, { rows }) => sum + rows, 0)).toBe(450)
  expect(Math.max(...calls.map(({ rows }) => rows))).toBeLessThanOrEqual(200)
  await checkIndex(process, "medium")
})

test("an earlier provider that is gone does not hold up its successor, and is not asked for every page", async () => {
  const process = await indexed(1)
  await fill(process, 1, 200)
  for (const status of [401, 503]) {
    vectors.clear()
    vectors.answer = ({ model }) => (model === "small" ? refused(status) : null)
    await process.choose("medium")
    expect(await process.app.memory.sync.catchUp()).toMatchObject({ activated: true })
    expect(vectors.seen.filter(({ model }) => model === "small").length).toBeLessThanOrEqual(3)
    vectors.answer = null
    await process.choose("small")
    await process.app.memory.sync.catchUp()
    await fill(process, 200 + status, 201 + status)
  }
})

test("two processes that build the same index end with one complete one", async () => {
  const first = await indexed(40)
  const second = await start()
  await first.choose("medium")
  // Both have asked for their first page before either gets an answer.
  const both = Promise.withResolvers<void>()
  vectors.answer = async (_, count) => {
    if (count === 2) both.resolve()
    await both.promise
    return null
  }
  const reports = await Promise.allSettled([first.app.memory.sync.catchUp(), second.app.memory.sync.catchUp()])
  expect(reports.some(({ status }) => status === "fulfilled")).toBe(true)
  await second.app.memory.sync.catchUp()
  await first.app.memory.sync.catchUp()
  await checkIndex(first, "medium")
  // Each paid for its own build. Nothing coordinates them.
  expect(vectors.textsOf("medium")).toHaveLength(80)
})

test("a build that comes too late to switch leaves the index of the newer choice, and its process goes on at once", async () => {
  const slow = await indexed(3)
  const fast = await start()
  await slow.choose("medium")
  // The slow process has decided to switch and is held right before it does.
  const { database: storage } = slow.app.memoryStorage
  const { transaction } = storage
  const [reached, released] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  const { read } = slow.app.core
  let isLoaded = false
  storage.transaction = async work => {
    if (isLoaded) {
      reached.resolve()
      await released.promise
    }
    return transaction(work)
  }
  slow.app.core.read = async input => {
    const entries = await read(input)
    isLoaded = (await fast.store.indexes()).some(({ space, checkpoint }) => space.model === "medium" && checkpoint !== null)
    return entries
  }
  const late = slow.app.memory.sync.catchUp()
  await reached.promise
  await slow.choose("large")
  expect(await fast.app.memory.sync.catchUp()).toMatchObject({ activated: true })
  released.resolve()
  expect(await late).toMatchObject({ activated: false })
  await checkIndex(fast, "large")
  vectors.clear()
  expect(await slow.app.memory.sync.catchUp()).toMatchObject({ rebuilt: false })
  expect(vectors.seen).toEqual([])
})

test("a provider that stays down is asked less and less often, and at once after a change of the settings", async () => {
  const clock = new ControlledClock(Date.parse("2026-12-20T09:00:00.000Z"))
  const process = await indexed(3, { clock })
  const { projectionSyncMs } = DEFAULT_SETTINGS
  const done = new AbortController()
  const pass = async (seconds: number) => {
    for (; seconds > 0; seconds--) {
      // The next one waits for its time only when the one before has ended.
      await clock.untilWaitingFor(projectionSyncMs)
      clock.advance(projectionSyncMs)
    }
    await clock.untilWaitingFor(projectionSyncMs)
  }
  vectors.answer = ({ model }) => (model === "medium" ? refused(429, { "retry-after": "60" }) : null)
  await process.choose("medium")
  const { memory, memoryStorage, modelSettings } = process.app
  const projections = maintainProjections(memory, memoryStorage, clock, () => {}, async () => (await modelSettings.current()).current.version, DEFAULT_SETTINGS)
  const syncing = projections.syncUntil(done.signal)
  await pass(180)
  // After 1, 2, 4, 8, 16 and 32 seconds, and from then on once a minute.
  expect(vectors.seen.length).toBeLessThanOrEqual(9)
  expect(vectors.seen.length).toBeGreaterThanOrEqual(6)
  expect((await generations(process))[0]).toMatchObject({ model: "small", active: true })

  vectors.answer = null
  await process.change({ concurrentCalls: 3 })
  await pass(2)
  await checkIndex(process, "medium")
  done.abort()
  await syncing
})

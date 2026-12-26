import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { SQL } from "bun"
import {
  type CommitFeed,
  type JsonValue,
  OperationError,
  OperationErrorCode,
  ProjectionStatus,
  ReadStatus,
} from "../../contracts"
import { compose } from "../../src/composition"
import { createMemoryStorage } from "../../src/infrastructure/postgres/memory-database"
import { createProjectionStore } from "../../src/infrastructure/postgres/projection-store"
import { createMemory } from "../../src/modules/memory"
import { CORE_MIGRATIONS, MEMORY_MIGRATIONS, readMigrations } from "../migrations"
import { contentsOf, createStoredCore } from "./canonical"
import { arrangeMemory, commitUntil, encoderA, observe } from "./memory-support"
import { administer, createEmptyDatabase, createMemoryDatabase, createMigratedDatabase, memoryUrlOf, MEMORY_MIGRATIONS_FOLDER } from "./support"
import { SIMULATED_IDENTITY } from "../identity"

setDefaultTimeout(30_000)

// Core and Memory are two logical databases on one server. Each test uses disposable databases of its own.
const OUTSIDE = { outsideRun: true } as const
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function query<T>(url: string, statement: string): Promise<T[]> {
  const client = new SQL(url, { max: 1 })
  try {
    return [...(await client.unsafe(statement))]
  } finally {
    await client.close()
  }
}

const tablesOf = async (url: string) =>
  (await query<{ name: string }>(url, "select table_name as name from information_schema.tables where table_schema = 'public'"))
    .map(row => row.name)
    .sort()
const extensionsOf = async (url: string) =>
  (await query<{ name: string }>(url, "select extname as name from pg_extension")).map(row => row.name).sort()

const CORE_TABLES = (await readMigrations(CORE_MIGRATIONS)).tables

const arrange = async () => {
  const arranged = await arrangeMemory()
  cleanups.push(() => arranged.drop())
  return arranged
}

// Isolation 1
test("a fresh Core database holds no table of the Memory projection", async () => {
  const core = await createMigratedDatabase()
  cleanups.push(() => core.drop())
  const tables = await tablesOf(core.url)
  expect(tables).toEqual((await readMigrations(CORE_MIGRATIONS)).tables)
  expect(tables.filter(name => name.startsWith("projection_"))).toEqual([])
})

// Isolation 2
test("a fresh Memory database holds the derived tables and their extensions, and no Core table", async () => {
  const memory = await createMemoryDatabase()
  cleanups.push(() => memory.drop())
  const tables = await tablesOf(memory.url)
  expect(tables).toEqual(["projection_documents", "projection_indexes"])
  expect(tables.filter(name => (CORE_TABLES as string[]).includes(name))).toEqual([])
  expect(await extensionsOf(memory.url)).toEqual(expect.arrayContaining(["pg_trgm", "vector"]))
})

// Isolation 3 and 9
test("with its Memory database gone, canonical admission and exact reads work, and Memory says it cannot answer", async () => {
  const { core, memory, memoryDatabase, database } = await arrange()
  const before = await observe(core, "before", { claim: "Exports run nightly" })
  await memory.sync.catchUp()
  // Dropped under the open pool, as an outage would leave it.
  await administer(`drop database ${new URL(memoryDatabase.url).pathname.slice(1)} with (force)`)

  const after = await observe(core, "after", { claim: "Reports run weekly" })
  expect(await memory.read.get(after)).toMatchObject({ status: ReadStatus.Ok, value: { head: after } })
  expect((await core.snapshot()).watermark).toBe(2)
  expect(Object.values(await contentsOf(database)).some(rows => rows.length > 0)).toBe(true)

  const searched = await memory.read.search({ text: "Exports run nightly" }, OUTSIDE)
  expect(searched.hits).toEqual([])
  expect(searched.contributions[0]).toMatchObject({ projection: "memory.hybrid", status: ProjectionStatus.NotReady, hits: [] })
  expect(searched.contributions[0]!.limitations[0]).toMatch(/^It could not answer \((unavailable|misconfigured)\)\.$/)
  for (const capability of ["memory.semantic_search", "memory.lexical_search", "memory.neighbors"]) {
    const input: JsonValue = capability === "memory.neighbors" ? { ref: before } : { text: "Exports" }
    expect(await memory.read.invoke(capability, input, OUTSIDE)).toMatchObject({ status: ProjectionStatus.NotReady, hits: [] })
  }
  const failure = await memory.sync.catchUp().catch(error => error)
  expect([OperationErrorCode.Unavailable, OperationErrorCode.Misconfigured]).toContain(failure.code)
})

// Isolation 9, with the tables lost rather than the database
test("with its Memory tables lost, the application keeps Core ready, reports Memory not ready and commits still land", async () => {
  const empty = await createEmptyDatabase()
  cleanups.push(() => empty.drop())
  const app = await compose(
    { databaseUrl: empty.url, memoryDatabaseUrl: memoryUrlOf(empty.url), host: "127.0.0.1", port: 0 },
    { identity: SIMULATED_IDENTITY, log: () => {}, encoder: encoderA() },
  )
  cleanups.push(() => app.close())
  expect(await app.readiness()).toMatchObject({ ready: true, core: { ready: true }, memory: { ready: true, migrated: true } })
  await query(memoryUrlOf(empty.url), "drop table projection_documents, projection_indexes")

  const ref = await observe(app.core, "landed", { claim: "Exports run nightly" })
  expect(await app.readiness()).toMatchObject({ ready: false, core: { ready: true }, memory: { ready: false, migrated: false } })
  expect(await app.memory.read.get(ref)).toMatchObject({ status: ReadStatus.Ok })
  const searched = await app.memory.read.search({ text: "Exports" }, OUTSIDE)
  expect(searched.contributions[0]).toMatchObject({ status: ProjectionStatus.NotReady, limitations: ["It could not answer (misconfigured)."] })
  expect((await app.memory.sync.catchUp().catch(error => error)).code).toBe(OperationErrorCode.Misconfigured)
})

// Isolation 4
test("sync takes every change from the canonical Commit Feed, after its own checkpoint", async () => {
  const { core, store } = await arrange()
  await commitUntil(core, 4)
  const reads: number[] = []
  const recorded: CommitFeed = {
    snapshot: () => core.snapshot(),
    read: async options => {
      reads.push(options.after)
      return core.read(options)
    },
  }
  const memory = createMemory({ canonical: { ...core, ...recorded }, store, encoder: encoderA(), pageSize: 2 })
  await store.load({ id: "from-feed", space: encoderA().space }, 0, [])
  await store.activate("from-feed")
  expect(await memory.sync.catchUp()).toMatchObject({ index: "from-feed", checkpoint: 4, applied: 4 })
  expect(reads.slice(0, 3)).toEqual([0, 2, 4])

  const fed = (await core.read({ after: 0, limit: 10 })).flatMap(entry => entry.revisions)
  const indexed = (await store.graph())!.beliefs
  expect(indexed.map(belief => belief.ref).sort((a, b) => a.belief_id.localeCompare(b.belief_id))).toEqual(
    fed.map(belief => ({ belief_id: belief.id, revision: belief.revision })).sort((a, b) => a.belief_id.localeCompare(b.belief_id)),
  )
})

// Isolation 5 and 6
test("a restarted process resumes from the checkpoint in the Memory database, and replay never duplicates a head", async () => {
  const { core, memory, memoryDatabase, store } = await arrange()
  await commitUntil(core, 3)
  await memory.sync.catchUp()
  await commitUntil(core, 5)

  // A new process: its own pool on the same Memory database.
  const storage = createMemoryStorage(memoryDatabase.url, MEMORY_MIGRATIONS_FOLDER)
  cleanups.push(() => storage.close())
  await storage.prepare()
  const reads: number[] = []
  const feed = { ...core, read: async (options: { after: number; limit: number }) => (reads.push(options.after), core.read(options)) }
  const restarted = createMemory({ canonical: feed, store: createProjectionStore(storage.database), encoder: encoderA() })
  expect(await restarted.sync.catchUp()).toMatchObject({ checkpoint: 5, applied: 2, rebuilt: false })
  // One read checks that the log still holds commit 3; replay then starts after 3. Nothing is read from the start.
  expect(reads.slice(0, 2)).toEqual([2, 3])
  expect(Math.min(...reads)).toBe(2)

  // The same commits again: a moved checkpoint refuses them, and an explicit replay changes no row.
  const [index] = await store.indexes()
  expect(await store.apply(index!.id, 3, 5, [])).toBe(false)
  const rows = async () => query<{ belief_id: string; count: number }>(memoryDatabase.url, "select belief_id, count(*)::int as count from projection_documents group by belief_id")
  const before = await rows()
  expect(before).toHaveLength(5)
  expect(before.every(row => row.count === 1)).toBe(true)
  await restarted.sync.catchUp()
  expect(await rows()).toEqual(before)
})

// Isolation 7, 8 and 10
test("a dropped Memory database is recreated and rebuilt from Core alone, and Core stays exactly as it was", async () => {
  const empty = await createEmptyDatabase()
  cleanups.push(() => empty.drop())
  const config = { databaseUrl: empty.url, memoryDatabaseUrl: memoryUrlOf(empty.url), host: "127.0.0.1", port: 0 }
  const first = await compose(config, { identity: SIMULATED_IDENTITY, log: () => {}, encoder: encoderA() })
  const premise = await observe(first.core, "premise", { claim: "Archives are kept for 30 days" })
  await commitUntil(first.core, 4)
  await first.memory.sync.catchUp()
  const indexed = (await createProjectionStore(first.memoryStorage.database).graph())!.beliefs
  const canonical = await contentsOf(first.database)
  const coreMigrations = await query(empty.url, "select hash, created_at from drizzle.__drizzle_migrations order by id")
  await first.close()

  // Removing the projection's storage: drop the whole Memory database. No Core migration is involved.
  await query(empty.url, `drop database ${new URL(config.memoryDatabaseUrl).pathname.slice(1)} with (force)`)
  const logged: string[] = []
  const second = await compose(config, { identity: SIMULATED_IDENTITY, log: event => void logged.push(event), encoder: encoderA() })
  cleanups.push(() => second.close())
  expect(logged).toContain("memory_database_created")
  expect(await second.memory.read.waitFor(0, 0)).toContainEqual({ projection: "memory.hybrid", checkpoint: 0, status: ProjectionStatus.NotReady })
  expect(await second.memory.sync.catchUp()).toMatchObject({ checkpoint: 4, rebuilt: true, activated: true })
  const rebuilt = (await createProjectionStore(second.memoryStorage.database).graph())!.beliefs
  const sorted = (beliefs: typeof rebuilt) => [...beliefs].sort((a, b) => a.ref.belief_id.localeCompare(b.ref.belief_id))
  expect(sorted(rebuilt)).toEqual(sorted(indexed))
  expect((await second.memory.read.search({ text: "Archives are kept" }, OUTSIDE)).hits[0]).toEqual(premise)

  // A rebuild in place writes only to Memory as well.
  expect(await second.memory.sync.rebuild()).toMatchObject({ checkpoint: 4, rebuilt: true, activated: true })
  expect(await contentsOf(second.database)).toEqual(canonical)
  expect(await query(empty.url, "select hash, created_at from drizzle.__drizzle_migrations order by id")).toEqual(coreMigrations)
  expect(coreMigrations).toHaveLength((await readMigrations(CORE_MIGRATIONS)).entries.length)
  expect(await tablesOf(empty.url)).toEqual(CORE_TABLES)
})

// The transition for a local Core database that ran the earlier, unmerged projection migration.
test("a Core database that still holds the earlier projection tables starts unchanged, and the documented cleanup removes them", async () => {
  const core = await createMigratedDatabase()
  cleanups.push(() => core.drop())
  const projection = await Bun.file(`${MEMORY_MIGRATIONS}/0001_projection.sql`).text()
  for (const statement of projection.split("--> statement-breakpoint")) await query(core.url, statement)
  await query(core.url, "insert into drizzle.__drizzle_migrations (hash, created_at) values ('earlier-0004-projection', 1797840336168)")
  await query(core.url, "insert into projection_indexes values ('old', '{}', 0, true)")

  const app = await compose(
    { databaseUrl: core.url, memoryDatabaseUrl: memoryUrlOf(core.url), host: "127.0.0.1", port: 0 },
    { identity: SIMULATED_IDENTITY, log: () => {}, encoder: encoderA() },
  )
  cleanups.push(() => app.close())
  await observe(app.core, "new", { claim: "Exports run nightly" })
  expect(await app.memory.sync.catchUp()).toMatchObject({ checkpoint: 1, rebuilt: true })
  // The old tables are inert: nothing reads or writes them.
  expect(await query(core.url, "select id from projection_indexes")).toEqual([{ id: "old" }])

  await query(core.url, CLEANUP)
  expect(await tablesOf(core.url)).toEqual(CORE_TABLES)
  expect(await query(core.url, "select 1 from drizzle.__drizzle_migrations")).toHaveLength((await readMigrations(CORE_MIGRATIONS)).entries.length)
  expect((await app.core.snapshot()).watermark).toBe(1)
})

// The same statements as "Moving projection storage out of Core" in docs/architecture.md.
const CLEANUP = `drop table if exists projection_documents, projection_indexes;
delete from drizzle.__drizzle_migrations where created_at = 1797840336168;`

// A kept Memory database that meets a reset, restored or different Core with fewer commits than its checkpoint.
test("an index ahead of Core is not trusted: reads say so, the wait does not pass, and sync rebuilds it from this Core", async () => {
  const { core: oldCore, memory: oldMemory, store } = await arrange()
  await commitUntil(oldCore, 6)
  await oldMemory.sync.catchUp()
  const [stale] = await store.indexes()
  expect(stale).toMatchObject({ checkpoint: 6, active: true })

  // The same Memory storage, now pointed at a fresh Core with 3 commits.
  const fresh = await createMigratedDatabase()
  cleanups.push(() => fresh.drop())
  const core = createStoredCore(fresh.database)
  await commitUntil(core, 3)
  const memory = createMemory({ canonical: core, store, encoder: encoderA() })

  const ahead = `The index was built through commit 6, which this Belief Space does not hold. Sync rebuilds it.`
  expect(await memory.read.waitFor(3, 0)).toContainEqual({ projection: "memory.hybrid", checkpoint: 6, status: ProjectionStatus.NotReady })
  const searched = await memory.read.search({ text: "Filler claim" }, OUTSIDE)
  expect(searched.hits).toEqual([])
  expect(searched.contributions[0]).toMatchObject({ status: ProjectionStatus.NotReady, limitations: [ahead], hits: [] })
  expect(await memory.read.invoke("memory.lexical_search", { text: "Filler claim" }, OUTSIDE)).toMatchObject({
    status: ProjectionStatus.NotReady,
    limitations: [ahead],
  })

  const report = await memory.sync.catchUp()
  expect(report).toMatchObject({ checkpoint: 3, rebuilt: true, activated: true })
  expect(report.index).not.toBe(stale!.id)
  expect(await store.indexes()).toEqual([expect.objectContaining({ id: report.index, checkpoint: 3, active: true })])
  const heads = (await core.read({ after: 0, limit: 10 })).flatMap(entry => entry.revisions).map(belief => belief.id).sort()
  expect((await store.graph())!.beliefs.map(belief => belief.ref.belief_id).sort()).toEqual(heads)
  expect(await memory.read.waitFor(3, 0)).toContainEqual({ projection: "memory.hybrid", checkpoint: 3, status: ProjectionStatus.Ready })
  // Synced again, it stays on the new generation.
  expect(await memory.sync.catchUp()).toMatchObject({ index: report.index, rebuilt: false, applied: 0 })
})

test("a generation built for the new Core is resumed, not rebuilt again, if its first sync stopped before activation", async () => {
  const { core: oldCore, memory: oldMemory, store } = await arrange()
  await commitUntil(oldCore, 6)
  await oldMemory.sync.catchUp()
  const fresh = await createMigratedDatabase()
  cleanups.push(() => fresh.drop())
  const core = createStoredCore(fresh.database)
  await commitUntil(core, 4)
  // What a first sync against the new Core leaves when it fails after the build: an inactive generation at 3.
  await store.load({ id: "for-new-core", space: encoderA().space }, 3, [])

  const memory = createMemory({ canonical: core, store, encoder: encoderA() })
  expect(await memory.sync.catchUp()).toMatchObject({ index: "for-new-core", checkpoint: 4, applied: 1, rebuilt: false, activated: true })
  expect((await store.indexes()).map(({ id }) => id)).toEqual(["for-new-core"])
})

test("an outage of the Commit Feed fails the sync and never rebuilds", async () => {
  const { core, memory, store } = await arrange()
  await commitUntil(core, 3)
  await memory.sync.catchUp()
  const [index] = await store.indexes()
  const down = createMemory({
    canonical: {
      ...core,
      read: async () => {
        throw new OperationError(OperationErrorCode.Unavailable, "The Core database did not answer")
      },
    },
    store,
    encoder: encoderA(),
  })
  expect((await down.sync.catchUp().catch(error => error)).code).toBe(OperationErrorCode.Unavailable)
  expect(await store.indexes()).toEqual([index!])
})

// "Who creates the Memory database" in docs/architecture.md.
test("a role without CREATEDB cannot create the Memory database, says so without falling back to Core, and can use a prepared one", async () => {
  const role = `limited_${crypto.randomUUID().replaceAll("-", "")}`
  await administer(`create role ${role} login password 'limited' nosuperuser nocreatedb`)
  cleanups.push(() => administer(`drop role ${role}`))
  const core = await createEmptyDatabase()
  cleanups.push(() => core.drop())
  const memoryUrl = new URL(memoryUrlOf(core.url))
  const adminUrl = memoryUrl.href
  memoryUrl.username = role
  memoryUrl.password = "limited"
  const config = { databaseUrl: core.url, memoryDatabaseUrl: memoryUrl.href, host: "127.0.0.1", port: 0 }
  const start = async () => {
    const logged: string[] = []
    const app = await compose(config, { identity: SIMULATED_IDENTITY, log: (event, data) => void logged.push(JSON.stringify([event, data])), encoder: encoderA() })
    return { app, logged: logged.join("\n") }
  }

  const without = await start()
  expect(without.logged).toContain("memory_unavailable")
  expect(without.logged).toContain("42501")
  expect(without.logged).not.toContain(memoryUrl.password)
  expect(await without.app.readiness()).toMatchObject({ ready: false, core: { ready: true }, memory: { ready: false } })
  await observe(without.app.core, "kept", { claim: "Exports run nightly" })
  await without.app.close()
  expect(await tablesOf(core.url)).toEqual(CORE_TABLES)

  // What an administrator prepares: the database and its extensions. The application does the rest.
  await administer(`create database ${memoryUrl.pathname.slice(1)} owner ${role}`)
  for (const extension of ["vector", "pg_trgm"]) await query(adminUrl, `create extension ${extension}`)
  const prepared = await start()
  cleanups.push(() => prepared.app.close())
  expect(prepared.logged).not.toContain("memory_")
  expect(await prepared.app.readiness()).toMatchObject({ ready: true, memory: { ready: true, migrated: true } })
  expect(await prepared.app.memory.sync.catchUp()).toMatchObject({ checkpoint: 1, activated: true })
})

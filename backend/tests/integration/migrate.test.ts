import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { cp, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SQL } from "bun"
import { generateMigration } from "drizzle-kit/api"
import { ActorKind, MutationStatus, OperationErrorCode } from "@beliefloop/contracts"
import { migrateDatabase, openDatabase } from "../../src/infrastructure/postgres/database"
import { createMemoryStorage } from "../../src/infrastructure/postgres/memory-database"
import { CORE_MIGRATIONS, MEMORY_MIGRATIONS, readMigrations } from "../migrations"
import { as, batch } from "../contract/examples"
import { createStoredCore } from "./canonical"
import { spawnApp } from "./spawn-app"
import { createEmptyDatabase, memoryUrlOf } from "./support"

let empty: Awaited<ReturnType<typeof createEmptyDatabase>>

beforeEach(async () => {
  empty = await createEmptyDatabase()
})

afterEach(() => empty.drop())

async function connected<T>(work: (client: SQL) => Promise<T>, url = empty.url): Promise<T> {
  const client = new SQL(url, { max: 1 })
  try {
    return await work(client)
  } finally {
    await client.close()
  }
}

// Every table outside of PostgreSQL's own schemas with its columns and rows, and every index, trigger and extension.
const contents = () =>
  connected(async client => {
    const tables: { name: string }[] = await client`
      select format('%I.%I', table_schema, table_name) as name from information_schema.tables
      where table_schema not in ('pg_catalog', 'information_schema') order by 1`
    const rows: Record<string, unknown[]> = {}
    for (const { name } of tables) rows[name] = (await client.unsafe(`select to_jsonb(t) as row from ${name} t order by 1`)).map(({ row }: { row: unknown }) => row)
    const columns = await client`
      select table_schema, table_name, column_name, data_type, is_nullable, column_default from information_schema.columns
      where table_schema not in ('pg_catalog', 'information_schema') order by 1, 2, 3`
    const indexes = await client`select indexdef from pg_indexes where schemaname not in ('pg_catalog', 'information_schema') order by 1`
    const triggers = await client`select tgname from pg_trigger where not tgisinternal order by 1`
    const extensions = await client`select extname, extversion from pg_extension order by 1`
    return { rows, columns: [...columns], indexes: [...indexes], triggers: [...triggers], extensions: [...extensions] }
  })

// The first rows that a baseline writes. Every other table starts empty.
const DATABASES: [name: string, folder: string, firstRows: Record<string, object[]>, triggers: string[], extensions: string[]][] = [
  [
    "Core",
    CORE_MIGRATIONS,
    { belief_space: [{ id: 1, watermark: 0 }], dispatch_cursor: [{ id: 1, watermark: 0 }], paid_call_control: [{ id: "all", is_paused: false }] },
    ["beliefs_keep"],
    ["pg_trgm"],
  ],
  ["Memory", MEMORY_MIGRATIONS, {}, [], ["pg_trgm", "vector"]],
]

describe.each(DATABASES)("the %s database", (_, folder, firstRows, triggers, extensions) => {
  test("is complete after its first start, and another start changes nothing", async () => {
    await migrateDatabase(empty.url, folder)
    const first = await contents()
    const { tables, entries } = await readMigrations(folder)
    const { "drizzle.__drizzle_migrations": history, ...rows } = first.rows
    expect(history).toHaveLength(entries.length)
    expect(Object.keys(rows).sort()).toEqual(tables.map(table => `public.${table}`).sort())
    for (const table of tables) expect([table, rows[`public.${table}`]]).toMatchObject([table, firstRows[table] ?? []])
    expect(first.triggers.map(({ tgname }) => tgname)).toEqual(triggers)
    expect(first.extensions.map(({ extname }) => extname).filter(name => name !== "plpgsql")).toEqual(extensions)

    await migrateDatabase(empty.url, folder)
    expect(await contents()).toEqual(first)
  })

  test("is set up once by processes that start together", async () => {
    await Promise.all(Array.from({ length: 4 }, () => migrateDatabase(empty.url, folder)))
    const { rows } = await contents()
    expect(rows["drizzle.__drizzle_migrations"]).toHaveLength((await readMigrations(folder)).entries.length)
    for (const [table, expected] of Object.entries(firstRows)) expect(rows[`public.${table}`]).toHaveLength(expected.length)
  })

  // One row of a history that this folder does not hold, and a table of the same name with something in it.
  test.each([
    ["older than every migration here", 1_000],
    ["newer than every migration here", 9_999_999_999_999],
  ])("that another version set up is refused and stays as it was: %s", async (_, at) => {
    const [table] = (await readMigrations(folder)).tables
    await connected(async client => {
      await client.unsafe(`create schema drizzle; create table drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)`)
      await client`insert into drizzle.__drizzle_migrations (hash, created_at) values ('of-another-version', ${at})`
      await client.unsafe(`create table ${table} (id text primary key, note text); insert into ${table} values ('kept-1', 'What a team taught')`)
    })
    const before = await contents()
    expect(before.rows[`public.${table}`]).toEqual([{ id: "kept-1", note: "What a team taught" }])
    const refusal = await migrateDatabase(empty.url, folder).catch(error => error)
    expect(refusal).toMatchObject({ code: OperationErrorCode.Misconfigured })
    expect(refusal.message).toContain("Another version of BeliefLoop set this database up")
    expect(refusal.message).toContain("Nothing was changed. Configure an empty database")
    expect(await contents()).toEqual(before)
  })

  test("with a history of this version and one more migration of another one is refused too", async () => {
    await migrateDatabase(empty.url, folder)
    await connected(client => client`insert into drizzle.__drizzle_migrations (hash, created_at) values ('of-a-later-version', 9999999999999)`)
    const before = await contents()
    await expect(migrateDatabase(empty.url, folder)).rejects.toMatchObject({ code: OperationErrorCode.Misconfigured })
    expect(await contents()).toEqual(before)
  })
})

test("the storage of Memory passes the refusal on with its words, and does not create anything", async () => {
  await migrateDatabase(empty.url, CORE_MIGRATIONS)
  const before = await contents()
  const storage = createMemoryStorage(empty.url, MEMORY_MIGRATIONS)
  const refusal = await storage.prepare().catch(error => error)
  expect(refusal).toMatchObject({ code: OperationErrorCode.Misconfigured, message: expect.stringContaining("Another version of BeliefLoop") })
  expect((await storage.probe()).ready).toBe(false)
  await storage.close()
  expect(await contents()).toEqual(before)
})

// Whatever writes to the table. The rule is in the database, below the Core.
test("a stored Belief takes one retirement and no other change, and is never deleted", async () => {
  await migrateDatabase(empty.url, CORE_MIGRATIONS)
  const database = openDatabase(empty.url)
  const core = createStoredCore(database)
  // The second commit is the one that a retirement can name.
  const other = batch({ operation_id: "op-2", sources: [] })
  for (const request of [batch(), other]) expect((await core.commit(request, as(ActorKind.Provider))).status).toBe(MutationStatus.Committed)
  await database.close()
  await connected(async client => {
    const first = "where created_watermark = 1"
    const attempt = (statement: string) => client.unsafe(statement).then(() => "done", (error: Error) => error.message)
    const retire = (reason: string) => `update beliefs set retired_watermark = 2, retired_position = 1, retired_at = now(), retirement_reason = '${reason}'`
    expect(await attempt("update beliefs set claim = 'Something else'")).toBe("The content of a Belief cannot change")
    expect(await attempt(`${retire("Superseded")}, claim = 'Something else' ${first}`)).toBe("The content of a Belief cannot change")
    expect(await attempt("delete from beliefs")).toBe("A Belief cannot be deleted")
    expect(await attempt(`${retire("Superseded")} ${first}`)).toBe("done")
    expect(await attempt(`${retire("Another reason")} ${first}`)).toBe("A retired Belief cannot change")
    expect(await attempt("delete from beliefs")).toBe("A Belief cannot be deleted")
    expect([...(await client`select retirement_reason from beliefs order by created_watermark`)]).toEqual([{ retirement_reason: "Superseded" }, { retirement_reason: null }])
  })
})

describe("a migration that comes after the baseline", () => {
  const ADDED = "released_notes"
  let folder: string

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "migrations-"))
    await cp(CORE_MIGRATIONS, folder, { recursive: true })
    await migrateDatabase(empty.url, CORE_MIGRATIONS)
    const database = openDatabase(empty.url)
    expect((await createStoredCore(database).commit(batch(), as(ActorKind.Provider))).status).toBe(MutationStatus.Committed)
    await database.close()
  })
  afterEach(() => rm(folder, { recursive: true }))

  // What `drizzle-kit generate` writes for one more table and one more column, with `more` statements at its end.
  async function release(...more: string[]) {
    const { latest, entries } = await readMigrations()
    const next = structuredClone(latest) as any
    const { "public.belief_space": sample } = next.tables
    next.tables[`public.${ADDED}`] = { ...sample, name: ADDED, checkConstraints: {}, columns: { id: { name: "id", type: "text", primaryKey: true, notNull: true } } }
    next.tables["public.beliefs"].columns.note = { name: "note", type: "text", primaryKey: false, notNull: false }
    const statements = [...(await generateMigration(latest as any, next)), ...more]
    expect(statements.length).toBeGreaterThanOrEqual(2)
    const last = entries.at(-1)!
    const entry = { ...last, idx: last.idx + 1, when: last.when + 1, tag: "9999_added" }
    await Bun.write(join(folder, `${entry.tag}.sql`), statements.join("\n--> statement-breakpoint\n"))
    await Bun.write(join(folder, "meta/_journal.json"), JSON.stringify({ version: "7", dialect: "postgresql", entries: [...entries, entry] }))
  }

  test("applies to a database with data, keeps every row and the rules of the baseline, and applies once", async () => {
    const before = await contents()
    await release()
    await migrateDatabase(empty.url, folder)
    const after = await contents()
    const beliefs = before.rows["public.beliefs"]!.map(row => ({ ...(row as object), note: null }))
    const history = after.rows["drizzle.__drizzle_migrations"]!
    expect(after.rows).toEqual({ ...before.rows, "public.beliefs": beliefs, [`public.${ADDED}`]: [], "drizzle.__drizzle_migrations": history })
    expect(history).toHaveLength(before.rows["drizzle.__drizzle_migrations"]!.length + 1)
    expect(beliefs.length).toBeGreaterThan(0)
    expect(after.triggers).toEqual(before.triggers)

    await migrateDatabase(empty.url, folder)
    expect(await contents()).toEqual(after)
  })

  test("leaves everything as it was if its last statement fails, and applies once it is corrected", async () => {
    const before = await contents()
    // There are Beliefs, and none has a value for it.
    await release('ALTER TABLE "beliefs" ADD COLUMN "required" text NOT NULL;')
    await expect(migrateDatabase(empty.url, folder)).rejects.toMatchObject({ message: "PostgreSQL reported SQLSTATE 23502" })
    expect(await contents()).toEqual(before)
    // The version that belongs to the database still starts.
    await migrateDatabase(empty.url, CORE_MIGRATIONS)
    await release()
    await migrateDatabase(empty.url, folder)
    expect((await contents()).rows[`public.${ADDED}`]).toEqual([])
  })

  test("is refused together with a baseline that somebody changed after it was applied", async () => {
    const before = await contents()
    await release()
    const { entries } = await readMigrations()
    const baseline = join(folder, `${entries[0]!.tag}.sql`)
    await Bun.write(baseline, `${await Bun.file(baseline).text()}\n-- A later thought`)
    await expect(migrateDatabase(empty.url, folder)).rejects.toMatchObject({ code: OperationErrorCode.Misconfigured })
    expect(await contents()).toEqual(before)
  })
})

// Another transaction holds the name of the last table, so the migration stands still behind all the others.
test.each([
  ["Core", CORE_MIGRATIONS, (url: string) => url],
  ["Memory", MEMORY_MIGRATIONS, memoryUrlOf],
])("a server that is killed in the middle of the %s migration leaves nothing of it, and one that waits behind it goes on", async (_, folder, urlOf) => {
  const url = urlOf(empty.url)
  const { tables, entries, statements } = await readMigrations(folder)
  if (url !== empty.url) await connected(client => client.unsafe(`create database ${new URL(url).pathname.slice(1)}`))
  const created = statements.flat().flatMap(statement => /^CREATE TABLE "(\w+)"/.exec(statement)?.[1] ?? [])
  const blocker = new SQL(url, { max: 1 })
  const observer = new SQL(empty.url, { max: 1 })
  const waitingFor = async (event: string) => {
    while ((await observer`select 1 from pg_stat_activity where datname = ${new URL(url).pathname.slice(1)} and wait_event = ${event}`).length === 0) await Bun.sleep(10)
  }
  try {
    await blocker.unsafe(`begin; create table ${created.at(-1)} (id text)`)
    const killed = spawnApp({ DATABASE_URL: empty.url })
    await waitingFor("transactionid")
    const next = spawnApp({ DATABASE_URL: empty.url })
    await waitingFor("advisory")
    const { output } = await killed.exit("SIGKILL")
    expect(output).not.toContain("listening")
    await blocker.unsafe("rollback")

    const origin = await next.waitUntilListening()
    expect((await fetch(`${origin}/readyz`)).status).toBe(200)
    expect((await next.exit("SIGTERM")).code).toBe(0)
    await connected(async client => {
      expect(await client`select 1 from drizzle.__drizzle_migrations`).toHaveLength(entries.length)
      expect((await client`select table_name as name from information_schema.tables where table_schema = 'public' order by 1`).map(({ name }: { name: string }) => name).sort()).toEqual(tables)
    }, url)
  } finally {
    await Promise.all([blocker.close(), observer.close()])
  }
}, 30_000)

// What a workspace of the baseline collected before a person could select it.
test("the repositories of the baseline stay followed, and their pull requests were found and not asked for", async () => {
  const folder = await mkdtemp(join(tmpdir(), "beliefloop-baseline-"))
  try {
    await cp(CORE_MIGRATIONS, folder, { recursive: true })
    const journal = Bun.file(join(folder, "meta/_journal.json"))
    const entries = await journal.json()
    await journal.write(JSON.stringify({ ...entries, entries: entries.entries.slice(0, 1) }))
    await migrateDatabase(empty.url, folder)
    const at = "2026-03-04T00:00:00.000Z"
    await connected(async client => {
      await client`insert into intake_repositories (repository, enabled, access_status, collect_from, synced_to, next_sync_at) values ('example/harbor', true, 'authorized', ${at}, ${at}, ${at})`
      await client`insert into intake_deliveries (id, state, attempts, claimable_at) values ('delivery-41', 'pending', 0, ${at})`
      await client`insert into intake_pull_requests (repository, number, delivery_id, title, head_revision, merged_at, found_at) values ('example/harbor', 41, 'delivery-41', 'Raise the limit', 'a41', ${at}, ${at})`
    })
    await migrateDatabase(empty.url, CORE_MIGRATIONS)
    expect((await contents()).rows).toMatchObject({
      "public.intake_repositories": [{ repository: "example/harbor", enabled: true, continuous_sync: true, access_status: "authorized", times_held: 0 }],
      "public.intake_pull_requests": [{ number: 41, title: "Raise the limit", requested_at: null, runs_while_disabled: false }],
    })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

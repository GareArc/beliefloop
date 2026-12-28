import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { SQL } from "bun"
import { ActorKind, MutationStatus, OperationErrorCode } from "@beliefloop/contracts"
import { migrateDatabase, openDatabase } from "../../src/infrastructure/postgres/database"
import { createMemoryStorage } from "../../src/infrastructure/postgres/memory-database"
import { CORE_MIGRATIONS, MEMORY_MIGRATIONS, readMigrations } from "../migrations"
import { as, batch } from "../contract/examples"
import { createStoredCore } from "./canonical"
import { createEmptyDatabase } from "./support"

let empty: Awaited<ReturnType<typeof createEmptyDatabase>>

beforeEach(async () => {
  empty = await createEmptyDatabase()
})

afterEach(() => empty.drop())

async function connected<T>(work: (client: SQL) => Promise<T>): Promise<T> {
  const client = new SQL(empty.url, { max: 1 })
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

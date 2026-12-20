import { afterAll, beforeAll, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { type Database, migrateDatabase, openDatabase } from "../../src/infrastructure/postgres/database"
import { createEmptyDatabase } from "./support"

const MIGRATIONS_FOLDER = new URL("../../drizzle", import.meta.url).pathname

let empty: Awaited<ReturnType<typeof createEmptyDatabase>>
let database: Database

beforeAll(async () => {
  empty = await createEmptyDatabase()
  await migrateDatabase(empty.url, MIGRATIONS_FOLDER)
  database = openDatabase(empty.url)
})

afterAll(async () => {
  await database.close()
  await empty.drop()
})

test("computes vector distance and trigram similarity through Drizzle", async () => {
  const [row] = await database.db.execute<{ distance: number; similarity: number }>(
    sql`select '[1,0]'::vector <=> '[0,1]'::vector as distance, similarity('publish', 'published') as similarity`,
  )
  expect(row?.distance).toBeCloseTo(1)
  expect(row?.similarity).toBeGreaterThan(0.5)
})

test("rolls a failed Drizzle transaction back", async () => {
  await database.db.execute(sql`create table probe (value int)`)
  const failed = database.db.transaction(async transaction => {
    await transaction.execute(sql`insert into probe values (1)`)
    throw new Error("injected")
  })
  await expect(failed).rejects.toThrow("injected")
  expect([...(await database.db.execute(sql`select * from probe`))]).toEqual([])
})

import { afterAll, beforeAll, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { createMemoryDatabase, createMigratedDatabase } from "./support"

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>

beforeAll(async () => {
  migrated = await createMigratedDatabase()
})

afterAll(() => migrated.drop())

test("Core computes trigram similarity, and Memory vector distance too, through Drizzle", async () => {
  const similarity = sql`similarity('publish', 'published') as similarity`
  const [core] = await migrated.database.db.execute<{ similarity: number }>(sql`select ${similarity}`)
  expect(core?.similarity).toBeGreaterThan(0.5)
  const memory = await createMemoryDatabase()
  const [row] = await memory.database.db.execute<{ distance: number; similarity: number }>(sql`select '[1,0]'::vector <=> '[0,1]'::vector as distance, ${similarity}`)
  await memory.drop()
  expect(row?.distance).toBeCloseTo(1)
  expect(row?.similarity).toBeGreaterThan(0.5)
})

test("rolls a failed Drizzle transaction back", async () => {
  await migrated.database.db.execute(sql`create table probe (value int)`)
  const failed = migrated.database.transaction(async transaction => {
    await transaction.execute(sql`insert into probe values (1)`)
    throw new Error("injected")
  })
  await expect(failed).rejects.toThrow("injected")
  expect([...(await migrated.database.db.execute(sql`select * from probe`))]).toEqual([])
})

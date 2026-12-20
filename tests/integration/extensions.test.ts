import { afterAll, beforeAll, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { createMigratedDatabase } from "./support"

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>

beforeAll(async () => {
  migrated = await createMigratedDatabase()
})

afterAll(() => migrated.drop())

test("computes vector distance and trigram similarity through Drizzle", async () => {
  const [row] = await migrated.database.db.execute<{ distance: number; similarity: number }>(
    sql`select '[1,0]'::vector <=> '[0,1]'::vector as distance, similarity('publish', 'published') as similarity`,
  )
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

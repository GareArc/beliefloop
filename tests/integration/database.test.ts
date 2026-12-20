import { expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { openDatabase, POOL_SIZE } from "../../src/infrastructure/postgres/database"
import { createEmptyDatabase } from "./support"

const ROUNDS = 30
const LARGE = 100

test("more queries at once than connections all return their own complete rows", async () => {
  const empty = await createEmptyDatabase()
  for (let round = 0; round < ROUNDS; round++) {
    const database = openDatabase(empty.url)
    const queries = Array.from({ length: 6 * POOL_SIZE }, async (_, index) => {
      // A transaction takes a connection away from the others.
      if (index % 5 === 0) return database.transaction(queries => queries.execute(sql`select ${index}::int as id`))
      const rows = index % 7 === 0 ? LARGE : 1
      const answer = await database.db.execute(
        rows === LARGE
          ? sql`select ${index}::int as id, repeat('x', 300) as text, now() as time from generate_series(1, ${LARGE}::int)`
          : sql`select ${index}::int as id, 1 as one, '{}'::jsonb as json, now() as time`,
      )
      expect(answer).toHaveLength(rows)
      expect([...answer].every(row => row.id === index && row.time instanceof Date)).toBe(true)
    })
    await Promise.all(queries)
    await database.close()
  }
  await empty.drop()
}, 20_000)

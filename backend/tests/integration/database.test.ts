import { expect, test } from "bun:test"
import type { SQL } from "bun"
import { sql } from "drizzle-orm"
import { OperationErrorCode } from "@beliefloop/contracts"
import { createConnectionSlots } from "../../src/infrastructure/postgres/connection-slots"
import { type Database, openDatabase, POOL_SIZE } from "../../src/infrastructure/postgres/database"
import { translated } from "../../src/infrastructure/postgres/errors"
import { Cut, startProxy } from "./proxy"
import { createEmptyDatabase } from "./support"

const ROUNDS = 30
const LARGE = 100
const CALL_LIMIT_MS = 500
const UNANSWERED = {
  code: OperationErrorCode.Unavailable,
  message: "The database did not answer in time. A write may have happened.",
}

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

// Not with `rejects`, which blocks until its own promise settles, so that the calls would not run together.
async function expectUnanswered(calls: Promise<unknown>[]) {
  for (const outcome of await Promise.allSettled(calls)) {
    expect(outcome).toMatchObject({ status: "rejected", reason: UNANSWERED })
  }
}

const silenced = sql`select 'silenced'`

test.each<[string, RegExp, (database: Database) => Promise<unknown>]>([
  ["a query", /silenced/, database => translated(() => database.db.execute(silenced))],
  ["a transaction in its work", /silenced/, database => database.transaction(queries => queries.execute(silenced))],
  ["a commit", /commit/i, database => database.transaction(queries => queries.execute(sql`select 1`))],
])("%s that gets no answer fails after the limit, and later calls work", async (_, message, call) => {
  const empty = await createEmptyDatabase()
  const proxy = await startProxy(empty.url)
  const database = openDatabase(proxy.url, CALL_LIMIT_MS)
  proxy.break(Cut.Silence, message)
  await expectUnanswered(Array.from({ length: POOL_SIZE }, () => call(database)))

  proxy.repair()
  // Each waits until all of them run, so this ends only when every slot and every connection is free again.
  const everyone = Promise.withResolvers<void>()
  let inside = 0
  const later = Array.from({ length: POOL_SIZE }, () =>
    database.transaction(async queries => {
      await queries.execute(sql`select 1`)
      if (++inside === POOL_SIZE) everyone.resolve()
      await everyone.promise
    }),
  )
  await Promise.all(later)
  await database.close()
  proxy.stop()
  await empty.drop()
}, 20_000)

// What a restart of PostgreSQL does. Bun 1.3.11 counts a connection that was lost during a call as less busy than idle
// once it is back, and would send it two calls at once. One then hangs or gets the rows of the other.
test.each([Cut.Request, Cut.Answer])("after connections are lost (%s), calls at once never share a connection", async cut => {
  const empty = await createEmptyDatabase()
  const proxy = await startProxy(empty.url)
  const database = openDatabase(proxy.url)
  const together = () =>
    Array.from({ length: POOL_SIZE }, async () => {
      const [row] = await database.db.execute<{ pid: number }>(sql`select pg_backend_pid() as pid, pg_sleep(0.1)`)
      return row!.pid
    })
  proxy.break(cut, /pg_backend_pid/)
  const lost = await Promise.allSettled(together())
  expect(lost.every(({ status }) => status === "rejected")).toBe(true)

  proxy.repair()
  expect(new Set(await Promise.all(together())).size).toBe(POOL_SIZE)
  await database.close()
  proxy.stop()
  await empty.drop()
})

// SIMULATED driver, because a late answer cannot be timed with a real one.
test("a late answer frees no second slot, and only the first late call replaces the client", async () => {
  const closed: number[] = []
  let opened = 0
  const open = () => {
    const id = opened++
    return { close: async () => closed.push(id) } as unknown as SQL
  }
  const slots = createConnectionSlots(open, 2, 20)
  const lateAnswers = Promise.withResolvers<void>()
  await expectUnanswered([1, 2].map(() => slots.use(() => lateAnswers.promise)))
  expect({ opened, closed }).toEqual({ opened: 2, closed: [0] })

  const finish = Promise.withResolvers<void>()
  let running = 0
  const next = Array.from({ length: 3 }, () =>
    slots.use(() => {
      running += 1
      return finish.promise
    }),
  )
  lateAnswers.resolve()
  await Promise.resolve()
  expect(running).toBe(2)
  finish.resolve()
  await Promise.all(next)
  expect(running).toBe(3)

  const unfinished = slots.use(() => new Promise(() => {}))
  await slots.close()
  await expectUnanswered([unfinished])
  expect({ opened, closed }).toEqual({ opened: 2, closed: [0, 1] })
})

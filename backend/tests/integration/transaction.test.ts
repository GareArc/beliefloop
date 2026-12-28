import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import type { SQL } from "bun"
import { sql } from "drizzle-orm"
import { OperationError, OperationErrorCode } from "@beliefloop/contracts"
import { type Database, openDatabase, POOL_SIZE } from "../../src/infrastructure/postgres/database"
import { DatabaseError, translated } from "../../src/infrastructure/postgres/errors"
import { type Queries, runTransaction } from "../../src/infrastructure/postgres/transaction"
import { Cut, startProxy } from "./proxy"
import { administer, createMigratedDatabase } from "./support"

const SECRET = "hunter2"
const LOST_CONNECTION_TIMEOUT_MS = 20_000

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
let database: Database

beforeEach(async () => {
  migrated = await createMigratedDatabase()
  database = migrated.database
  await database.db.execute(sql`create table notes (text text constraint notes_text_unique unique)`)
})

// Closing a pool that lost a connection takes its full timeout.
afterEach(() => migrated.drop(), LOST_CONNECTION_TIMEOUT_MS)

const write = (text: string) => (queries: Queries) => queries.execute(sql`insert into notes values (${text})`)
const notes = async () => (await database.db.execute<{ text: string }>(sql`select text from notes order by text`)).map(row => row.text)

async function failureOf(work: Promise<unknown>): Promise<DatabaseError> {
  const error = await work.then(
    () => new Error("It did not fail"),
    error => error,
  )
  if (!(error instanceof DatabaseError)) throw error
  for (const text of [Bun.inspect(error), JSON.stringify(error.toFailure())]) {
    for (const leaked of [SECRET, "beliefloop:", "127.0.0.1", "insert into"]) expect(text).not.toContain(leaked)
  }
  return error
}

describe("transaction", () => {
  test("commits everything and returns the result", async () => {
    const result = await database.transaction(async queries => {
      await write("a")(queries)
      await write("b")(queries)
      return "done"
    })
    expect(result).toBe("done")
    expect(await notes()).toEqual(["a", "b"])
  })

  test.each([
    ["rejects", () => Promise.reject(new RangeError("domain"))],
    [
      "throws before it returns a promise",
      () => {
        throw new RangeError("domain")
      },
    ],
  ])("rolls back and passes an unrelated error on unchanged when the work %s", async (_, fail) => {
    const failed = database.transaction(async queries => {
      await write("a")(queries)
      return fail()
    })
    await expect(failed).rejects.toBeInstanceOf(RangeError)
    await expect(database.transaction(fail)).rejects.toBeInstanceOf(RangeError)
    expect(await notes()).toEqual([])
    await database.transaction(write("after"))
    expect(await notes()).toEqual(["after"])
  })

  test("never reports success when a failed statement was swallowed", async () => {
    await database.transaction(write("taken"))
    const swallowed = database.transaction(async queries => {
      await write("lost")(queries)
      await write("taken")(queries).catch(() => {})
      return "done"
    })
    expect(await failureOf(swallowed)).toMatchObject({ code: OperationErrorCode.Unavailable })
    expect(await notes()).toEqual(["taken"])
  })
})

// SIMULATED driver. With the real one, parallel statements fail only now and then, so the order itself is checked.
test("runs parallel statements one after the other and commits last, also when one fails and none is awaited", async () => {
  const seen: string[] = []
  const run = async (text: string) => {
    seen.push(`start ${text}`)
    await Bun.sleep(1)
    seen.push(`end ${text}`)
    if (text === "broken") throw new Error("broken")
    return Object.assign([], { command: text.toUpperCase() })
  }
  // Like a query of Bun, it starts when something waits for it.
  const unsafe = (text: string) => ({ then: (...handlers: Parameters<Promise<unknown>["then"]>) => run(text).then(...handlers) })
  const client = { reserve: async () => ({ unsafe, release: async () => {} }) } as unknown as SQL

  const texts = ["first", "broken", "third"]
  let sent: Promise<PromiseSettledResult<unknown>[]> | undefined
  await runTransaction(client, async queries => {
    sent = Promise.allSettled(texts.map(text => queries.execute(sql.raw(text)).then()))
  })
  expect((await sent)?.map(({ status }) => status)).toEqual(["fulfilled", "rejected", "fulfilled"])
  expect(seen).toEqual(["begin", ...texts, "commit"].flatMap(text => [`start ${text}`, `end ${text}`]))
})

describe("work that outlives its transaction", () => {
  const ENDED = "The transaction has already ended"

  test("cannot write after a failure rolled the transaction back", async () => {
    const rolledBack = Promise.withResolvers<void>()
    let late: Promise<unknown> | undefined
    const failed = database.transaction(async queries => {
      await write("early")(queries)
      late = rolledBack.promise.then(() => translated(() => write("late")(queries)))
      throw new RangeError("domain")
    })
    await expect(failed).rejects.toBeInstanceOf(RangeError)
    rolledBack.resolve()
    await expect(late).rejects.toThrow(ENDED)
    expect(await notes()).toEqual([])
  })

  test("cannot write after the commit, through any kind of statement", async () => {
    const escaped = await database.transaction(async queries => {
      await write("a")(queries)
      return { queries }
    })
    await expect(translated(() => write("late")(escaped.queries))).rejects.toBeInstanceOf(OperationError)
    const returning = escaped.queries.select({ one: sql`1` }).from(sql`notes`)
    await expect(translated(() => returning)).rejects.toThrow(ENDED)
    expect(await notes()).toEqual(["a"])
  })

  test("includes a statement that was sent but not awaited", async () => {
    await database.transaction(async queries => {
      void write("sent")(queries).then()
    })
    expect(await notes()).toEqual(["sent"])
  })

  test.each([1, 5])("takes %i statements with it that were sent in the moment it failed", async count => {
    let sent: Promise<unknown> | undefined
    const failed = database.transaction(async queries => {
      const texts = Array.from({ length: count }, (_, index) => `sent ${index}`)
      sent = Promise.allSettled(texts.map(text => write(text)(queries)))
      throw new RangeError("domain")
    })
    await expect(failed).rejects.toBeInstanceOf(RangeError)
    await sent
    expect(await notes()).toEqual([])
  })

  test("is not reported as a success when a statement that was not awaited failed", async () => {
    await database.transaction(write("taken"))
    let ignored: Promise<unknown> | undefined
    const failed = database.transaction(async queries => {
      await write("lost")(queries)
      ignored = write("taken")(queries).then().catch(() => {})
    })
    await failureOf(failed)
    await ignored
    expect(await notes()).toEqual(["taken"])
  })

  test("leaves nothing when one of two parallel branches rejects first", async () => {
    await database.transaction(write("taken"))
    const ended = Promise.withResolvers<void>()
    let second: Promise<unknown> | undefined
    const failed = database.transaction(queries => {
      second = ended.promise.then(() => translated(() => write("second")(queries)))
      return Promise.all([write("taken")(queries), second])
    })
    await failureOf(failed)
    ended.resolve()
    await expect(second).rejects.toThrow(ENDED)
    expect(await notes()).toEqual(["taken"])
  })
})

describe("error translation", () => {
  test("names the violated constraint without the value", async () => {
    await database.transaction(write(SECRET))
    const error = await failureOf(database.transaction(write(SECRET)))
    expect(error).toMatchObject({ code: OperationErrorCode.InvalidInput, constraint: "notes_text_unique" })
  })

  test.each<[string, string, OperationErrorCode]>([
    ["a value of the wrong type", `select '${SECRET}'::int`, OperationErrorCode.InvalidInput],
    ["a table that does not exist", `select '${SECRET}' from missing`, OperationErrorCode.Misconfigured],
    ["a cancelled statement", "set local statement_timeout = 10; select pg_sleep(5)", OperationErrorCode.Timeout],
    ["a state that this code does not know", `do $$ begin raise exception '${SECRET}'; end $$`, OperationErrorCode.Unavailable],
  ])("translates %s", async (_, statement, code) => {
    const failed = database.transaction(async queries => {
      for (const part of statement.startsWith("set") ? statement.split("; ") : [statement]) await queries.execute(sql.raw(part))
    })
    expect((await failureOf(failed)).code).toBe(code)
  })

  test("hides the cause of a driver failure that is not a database error", async () => {
    const unsendable = { toString: () => SECRET, value: 1n }
    const failed = translated(() => database.db.execute(sql`select ${sql.param(unsendable)}::jsonb`))
    expect((await failureOf(failed)).code).toBe(OperationErrorCode.Unavailable)
  })

  test("keeps an OperationError and an unrelated error as they are", async () => {
    const aggregate = new AggregateError([new RangeError("bug")], "several")
    for (const error of [new OperationError(OperationErrorCode.Refused, "no"), new RangeError("bug"), aggregate]) {
      await expect(translated(() => Promise.reject(error))).rejects.toBe(error)
      await expect(database.transaction(() => Promise.reject(error))).rejects.toBe(error)
    }
  })

  test.each<[string, (url: URL) => void, OperationErrorCode]>([
    ["a refused connection", url => (url.port = "1"), OperationErrorCode.Unavailable],
    ["a refused connection to a name with several addresses", url => ((url.hostname = "localhost"), (url.port = "1")), OperationErrorCode.Unavailable],
    ["a wrong password", url => (url.password = SECRET), OperationErrorCode.Misconfigured],
    ["a user that does not exist", url => (url.username = SECRET), OperationErrorCode.Misconfigured],
    ["a database that does not exist", url => (url.pathname = `/${SECRET}`), OperationErrorCode.Misconfigured],
  ])("translates %s for a query and for a transaction", async (_, change, code) => {
    const url = new URL(migrated.url)
    change(url)
    const broken = openDatabase(url.href)
    try {
      expect((await failureOf(translated(() => broken.db.execute(sql`select ${SECRET}`)))).code).toBe(code)
      expect((await failureOf(broken.transaction(write(SECRET)))).code).toBe(code)
    } finally {
      await broken.close()
    }
  })
})

describe("lost connection", () => {
  const LOST = { code: OperationErrorCode.Unavailable }
  const UNCERTAIN = { ...LOST, message: "The commit answer was lost. The write may have happened." }

  const killWhileIdle = async (queries: Queries) => {
    const [backend] = await queries.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)
    await administer(`select pg_terminate_backend(${backend!.pid})`)
    await Bun.sleep(30)
  }

  test("is uncertain when the connection died before the commit was sent", async () => {
    const failed = database.transaction(async queries => {
      await write("lost")(queries)
      await killWhileIdle(queries)
    })
    expect(await failureOf(failed)).toMatchObject(UNCERTAIN)
    expect(await notes()).toEqual([])
  })

  test("does not replace the error of the work when the rollback fails too", async () => {
    const failed = database.transaction(async queries => {
      await killWhileIdle(queries)
      throw new RangeError("domain")
    })
    await expect(failed).rejects.toBeInstanceOf(RangeError)
  })

  // SIMULATED driver, because a connection cannot be killed on purpose between these calls.
  test.each(["reserve", "begin", "commit", "release"])("hides a raw driver error from %s", async broken => {
    const fail = (call: string) => {
      if (call === broken) throw new Error(`raw ${SECRET}`)
      return Promise.resolve({ command: call.toUpperCase() })
    }
    const connection = { unsafe: fail, release: () => fail("release") }
    const client = { reserve: () => fail("reserve").then(() => connection) } as unknown as SQL
    const result = runTransaction(client, async () => "done")
    if (broken === "release") expect(await result).toBe("done")
    else expect(await failureOf(result)).toMatchObject(broken === "commit" ? UNCERTAIN : LOST)
  })

  // Every connection of the pool breaks at once. Later transactions, more than the pool holds, must still run.
  test.each<[string, Cut, RegExp, object, boolean]>([
    ["during the work", Cut.Request, /insert into/i, LOST, false],
    ["before the commit arrives", Cut.Request, /commit/i, UNCERTAIN, false],
    ["after the commit happened", Cut.Answer, /commit/i, UNCERTAIN, true],
  ])("is reported and survived %s", async (_, cut, message, expected, stored) => {
    const proxy = await startProxy(migrated.url)
    const remote = openDatabase(proxy.url)
    try {
      proxy.break(cut, message)
      const lost = Array.from({ length: POOL_SIZE }, (_, index) => `lost ${index}`)
      for (const error of await Promise.all(lost.map(text => failureOf(remote.transaction(write(text)))))) {
        expect(error).toMatchObject(expected)
      }
      expect(await notes()).toEqual(stored ? lost.sort() : [])

      proxy.repair()
      const later = Array.from({ length: 2 * POOL_SIZE }, (_, index) => `later ${index}`)
      await Promise.all(later.map(text => remote.transaction(write(text))))
      expect(await notes()).toEqual([...later, ...(stored ? lost : [])].sort())
    } finally {
      await remote.close()
      proxy.stop()
    }
  }, LOST_CONNECTION_TIMEOUT_MS)
})

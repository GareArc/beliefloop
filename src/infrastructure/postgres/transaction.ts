import type { SQL } from "bun"
import { type BunSQLDatabase, drizzle } from "drizzle-orm/bun-sql"
import { OperationError, OperationErrorCode } from "../../../contracts"
import { DatabaseError, translateDatabaseError, translated } from "./errors"

const COMMITTED = "COMMIT"

// Drizzle's own transaction() is left out. Bun's begin(), which it uses, can hang forever after the pool loses its
// connections, and it reports success when a swallowed error made PostgreSQL roll back.
export type Queries = Omit<BunSQLDatabase, "transaction">

export async function runTransaction<T>(client: SQL, work: (queries: Queries) => Promise<T>): Promise<T> {
  const connection = await translated(() => client.reserve())
  try {
    await translated(() => connection.unsafe("begin"))
    const result = await runOrRollBack(connection, work)
    await commit(connection)
    return result
  } finally {
    // Releasing a lost connection rejects, although the pool replaces it.
    await Promise.resolve(connection.release()).catch(() => {})
  }
}

async function runOrRollBack<T>(connection: SQL, work: (queries: Queries) => Promise<T>): Promise<T> {
  const statements = openStatements(connection)
  try {
    const result = await work(drizzle({ client: statements.client }))
    await statements.end()
    return result
  } catch (error) {
    await statements.end()
    await connection.unsafe("rollback").catch(() => {})
    throw translateDatabaseError(error)
  }
}

export const transactionEnded = () =>
  new OperationError(OperationErrorCode.InvalidInput, "The transaction has already ended")

// Drizzle sends every statement through `unsafe`. A branch of the work can outlive it, for example after Promise.all
// rejected. Its later statements must not run on the released connection, where each would commit on its own.
function openStatements(connection: SQL) {
  const running = new Set<Promise<unknown>>()
  let ended = false

  const start = async <T>(statement: PromiseLike<T>): Promise<T> => {
    if (ended) throw transactionEnded()
    const result = Promise.resolve(statement)
    running.add(result)
    return result
  }
  const client = {
    unsafe(text: string, values?: unknown[]) {
      const statement = connection.unsafe(text, values)
      return {
        values: () => start(statement.values()),
        then: (...handlers: Parameters<Promise<unknown>["then"]>) => start(statement).then(...handlers),
      }
    },
  }
  return {
    client: client as unknown as SQL,
    // Statements that were already sent belong to the transaction, so it waits for them.
    async end() {
      ended = true
      await Promise.allSettled(running)
    },
  }
}

async function commit(connection: SQL): Promise<void> {
  const { command } = await connection.unsafe("commit").catch((error: unknown) => {
    const failure = translateDatabaseError(error)
    if (failure instanceof DatabaseError && failure.code === OperationErrorCode.Unavailable) {
      throw new DatabaseError(failure.code, "The commit answer was lost. The write may have happened.")
    }
    throw failure
  })
  if (command !== COMMITTED) {
    throw new DatabaseError(OperationErrorCode.Unavailable, "Nothing was written, because an earlier statement failed")
  }
}

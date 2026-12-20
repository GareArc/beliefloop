import type { SQL } from "bun"
import { type BunSQLDatabase, drizzle } from "drizzle-orm/bun-sql"
import { OperationErrorCode } from "../../../contracts"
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
  try {
    return await work(drizzle({ client: connection }))
  } catch (error) {
    await connection.unsafe("rollback").catch(() => {})
    throw translateDatabaseError(error)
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

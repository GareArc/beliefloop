import { SQL } from "bun"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/bun-sql"
import { migrate } from "drizzle-orm/bun-sql/migrator"
import { CLOSE_TIMEOUT_SECONDS, createConnectionSlots } from "./connection-slots"
import { type Queries, runTransaction } from "./transaction"

export const POOL_SIZE = 10
// Far above a normal wait for another writer. A lease on work that calls the database has to last longer.
export const CALL_LIMIT_MS = 30_000
const CONNECT_TIMEOUT_SECONDS = 5
const PROBE_TIMEOUT_MS = 2_000
const MIGRATION_LOCK_KEY = 7_203_114

export type Database = {
  db: Queries
  transaction<T>(work: (queries: Queries) => Promise<T>): Promise<T>
  close(): Promise<void>
}

export type DatabaseReadiness = {
  ready: boolean
  database: "reachable" | "unreachable"
  // The installed version of each extension the database needs, or null.
  extensions: Record<string, string | null>
}

export function openDatabase(url: string, callLimitMs = CALL_LIMIT_MS): Database {
  // PostgreSQL needs the limit too. It may not learn that the client gave up, and would keep the locks.
  const connection = { transaction_timeout: callLimitMs }
  const open = (onLost: () => void) =>
    new SQL(url, { max: POOL_SIZE, connectionTimeout: CONNECT_TIMEOUT_SECONDS, connection, onclose: onLost })
  const slots = createConnectionSlots(open, POOL_SIZE, callLimitMs)
  return {
    db: drizzle({ client: slots.client }),
    transaction: work => slots.use(client => runTransaction(client, work)),
    close: slots.close,
  }
}

// Drizzle does not serialize concurrent migrators, so two processes starting together would race.
// The lock belongs to this single-connection client and is released when it closes.
// There is no time limit here, because building an index can take long.
export async function migrateDatabase(url: string, migrationsFolder: string): Promise<void> {
  const client = new SQL(url, { max: 1, connectionTimeout: CONNECT_TIMEOUT_SECONDS })
  await client`select pg_advisory_lock(${MIGRATION_LOCK_KEY})`
  try {
    await migrate(drizzle({ client }), { migrationsFolder })
  } finally {
    await client.close({ timeout: CLOSE_TIMEOUT_SECONDS })
  }
}

// `required` names the extensions this database needs. The Core database needs none of its own.
export async function probeDatabase(db: Queries, required: readonly string[] = []): Promise<DatabaseReadiness> {
  const installed = await readExtensions(db).catch(() => null)
  const extensions = Object.fromEntries(required.map(name => [name, installed?.get(name) ?? null]))
  return {
    ready: installed !== null && Object.values(extensions).every(version => version !== null),
    database: installed ? "reachable" : "unreachable",
    extensions,
  }
}

async function readExtensions(db: Queries): Promise<Map<string, string>> {
  const query = db.execute<{ extname: string; extversion: string }>(sql`select extname, extversion from pg_extension`)
  const timeout = Bun.sleep(PROBE_TIMEOUT_MS).then(() => Promise.reject(new Error("Database probe timed out")))
  const rows = await Promise.race([query, timeout])
  return new Map(rows.map(row => [row.extname, row.extversion]))
}

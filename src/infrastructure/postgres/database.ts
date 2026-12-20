import { SQL } from "bun"
import { sql } from "drizzle-orm"
import { drizzle, type BunSQLDatabase } from "drizzle-orm/bun-sql"
import { migrate } from "drizzle-orm/bun-sql/migrator"

const CONNECT_TIMEOUT_SECONDS = 5
const CLOSE_TIMEOUT_SECONDS = 5
const PROBE_TIMEOUT_MS = 2_000
const MIGRATION_LOCK_KEY = 7_203_114
const REQUIRED_EXTENSIONS = ["vector", "pg_trgm"] as const

export type Database = {
  db: BunSQLDatabase
  close(): Promise<void>
}

export type DatabaseReadiness = {
  ready: boolean
  database: "reachable" | "unreachable"
  extensions: Record<string, string | null>
}

export function openDatabase(url: string): Database {
  const client = new SQL(url, { connectionTimeout: CONNECT_TIMEOUT_SECONDS })
  return {
    db: drizzle({ client }),
    close: () => client.close({ timeout: CLOSE_TIMEOUT_SECONDS }),
  }
}

// Drizzle does not serialize concurrent migrators, so two processes starting together would race.
// The lock belongs to this single-connection client and is released when it closes.
export async function migrateDatabase(url: string, migrationsFolder: string): Promise<void> {
  const client = new SQL(url, { max: 1, connectionTimeout: CONNECT_TIMEOUT_SECONDS })
  await client`select pg_advisory_lock(${MIGRATION_LOCK_KEY})`
  try {
    await migrate(drizzle({ client }), { migrationsFolder })
  } finally {
    await client.close({ timeout: CLOSE_TIMEOUT_SECONDS })
  }
}

export async function probeDatabase(db: BunSQLDatabase): Promise<DatabaseReadiness> {
  const installed = await readExtensions(db).catch(() => null)
  const extensions = Object.fromEntries(REQUIRED_EXTENSIONS.map(name => [name, installed?.get(name) ?? null]))
  return {
    ready: Object.values(extensions).every(version => version !== null),
    database: installed ? "reachable" : "unreachable",
    extensions,
  }
}

async function readExtensions(db: BunSQLDatabase): Promise<Map<string, string>> {
  const query = db.execute<{ extname: string; extversion: string }>(sql`select extname, extversion from pg_extension`)
  const timeout = Bun.sleep(PROBE_TIMEOUT_MS).then(() => Promise.reject(new Error("Database probe timed out")))
  const rows = await Promise.race([query, timeout])
  return new Map(rows.map(row => [row.extname, row.extversion]))
}

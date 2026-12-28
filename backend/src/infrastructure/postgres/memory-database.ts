import { SQL } from "bun"
import { sql } from "drizzle-orm"
import { OperationError, OperationErrorCode } from "@beliefloop/contracts"
import { CLOSE_TIMEOUT_SECONDS } from "./connection-slots"
import { type Database, type DatabaseReadiness, migrateDatabase, openDatabase, probeDatabase } from "./database"
import { translateDatabaseError } from "./errors"

// What the projections of M3 need in their own database. The Core database needs neither.
export const MEMORY_EXTENSIONS = ["vector", "pg_trgm"] as const
const MEMORY_TABLES = ["projection_indexes", "projection_documents"] as const

const DATABASE_MISSING = "3D000"
const DUPLICATE_DATABASE = "42P04"
const MAINTENANCE_DATABASE = "postgres"
const PLAIN_NAME = /^[a-z_][a-z0-9_]{0,62}$/

export type MemoryReadiness = DatabaseReadiness & { migrated: boolean }

// The Memory database: derived storage that M3 owns, apart from the Core database. It has its own connection, its own
// migration history and its own extensions. It holds nothing canonical, so it can be dropped and rebuilt from Core.
export type MemoryStorage = {
  database: Database
  // Creates the database on its server if it does not exist, installs its extensions and applies its migrations. It
  // runs once when it succeeds. A failure rejects, and the next call tries again.
  prepare(): Promise<{ created: boolean }>
  probe(): Promise<MemoryReadiness>
  close(): Promise<void>
}

export function createMemoryStorage(url: string, migrationsFolder: string, callLimitMs?: number): MemoryStorage {
  const database = openDatabase(url, callLimitMs)
  let prepared: Promise<{ created: boolean }> | null = null

  async function prepareOnce() {
    let created = false
    try {
      await migrateDatabase(url, migrationsFolder)
    } catch (error) {
      if (sqlStateOf(error) !== DATABASE_MISSING) throw error
      created = await createDatabase(url)
      await migrateDatabase(url, migrationsFolder)
    }
    return { created }
  }

  return {
    database,
    prepare() {
      prepared ??= prepareOnce().catch(error => {
        prepared = null
        throw translateDatabaseError(error)
      })
      return prepared
    },
    async probe() {
      const readiness = await probeDatabase(database.db, MEMORY_EXTENSIONS)
      const migrated = readiness.database === "reachable" && (await hasTables(database).catch(() => false))
      return { ...readiness, ready: readiness.ready && migrated, migrated }
    },
    close: database.close,
  }
}

// Creates the database that `url` names, through the maintenance database of the same server with the same
// credentials. Only a plain lower-case name is created. Returns false if another process created it first.
async function createDatabase(url: string): Promise<boolean> {
  const target = new URL(url)
  const name = decodeURIComponent(target.pathname.slice(1))
  if (!PLAIN_NAME.test(name)) {
    throw new OperationError(OperationErrorCode.Misconfigured, "The Memory database does not exist, and its name is not a plain lower-case name")
  }
  target.pathname = `/${MAINTENANCE_DATABASE}`
  const client = new SQL(target.href, { max: 1 })
  try {
    await client.unsafe(`create database ${name}`)
    return true
  } catch (error) {
    if (sqlStateOf(error) === DUPLICATE_DATABASE) return false
    throw error
  } finally {
    await client.close({ timeout: CLOSE_TIMEOUT_SECONDS })
  }
}

async function hasTables({ db }: Database) {
  const names = sql.join(MEMORY_TABLES.map(table => sql`to_regclass(${`public.${table}`}) is not null`), sql` and `)
  const [row] = await db.execute<{ present: boolean }>(sql`select ${names} as present`)
  return row?.present === true
}

// Drizzle's migrator wraps the driver's error.
function sqlStateOf(error: unknown): string | undefined {
  for (let current = error; current; current = (current as { cause?: unknown }).cause) {
    if (current instanceof SQL.PostgresError && current.errno !== undefined) return String(current.errno)
  }
  return undefined
}

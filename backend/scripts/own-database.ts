import { SQL } from "bun"
import { administer } from "../tests/integration/support"

// Databases that belong to one script and to nothing else. Every name starts with one of these, so no command here can
// create or drop a default database, a test database or one of another run.
export const OWN_PREFIXES = ["beliefloop_demo", "beliefloop_corpus"] as const
// The database of compose.yaml, and not the one of the tests.
const SERVER = `postgres://beliefloop:beliefloop@127.0.0.1:${process.env.DB_PORT ?? 54320}`

function checkOwn(name: string): string {
  const isOwn = OWN_PREFIXES.some(prefix => name === prefix || name.startsWith(`${prefix}_`))
  if (!isOwn || !/^[a-z0-9_]{1,50}$/.test(name)) throw new Error(`${name} is not a database of the demo or the corpus. Nothing was changed.`)
  return name
}

export const memoryNameOf = (name: string) => `${checkOwn(name)}_memory`
export const urlOf = (name: string) => `${SERVER}/${checkOwn(name)}`
export const configOf = (name: string, port = 0) => ({ databaseUrl: urlOf(name), memoryDatabaseUrl: urlOf(memoryNameOf(name)), host: "127.0.0.1", port })

export async function createOwn(name: string): Promise<void> {
  await administer(`create database ${checkOwn(name)}`, `${SERVER}/postgres`)
}
export async function existsOwn(name: string): Promise<boolean> {
  const sql = new SQL(`${SERVER}/postgres`, { max: 1 })
  try {
    return (await sql`select 1 from pg_database where datname = ${checkOwn(name)}`).length > 0
  } finally {
    await sql.close()
  }
}
// Drops the Core database and its Memory database.
export async function dropOwn(name: string): Promise<void> {
  await administer(`drop database if exists ${checkOwn(name)} with (force)`, `${SERVER}/postgres`)
  await administer(`drop database if exists ${memoryNameOf(name)} with (force)`, `${SERVER}/postgres`)
}

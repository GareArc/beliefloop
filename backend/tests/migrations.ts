import { join } from "node:path"

// The Core database's migrations, and the Memory database's own.
export const CORE_MIGRATIONS = new URL("../db/core/migrations", import.meta.url).pathname
export const MEMORY_MIGRATIONS = new URL("../db/memory/migrations", import.meta.url).pathname
const STATEMENT_BREAK = "--> statement-breakpoint"

export type MigrationEntry = { idx: number; when: number; tag: string }
export type Snapshot = { id: string; prevId: string; tables: Record<string, { name: string }> }

// What `drizzle/` (or another folder) says, so that no test repeats a count or a table name that the next migration
// changes.
export async function readMigrations(folder = CORE_MIGRATIONS) {
  const readJson = async <T>(path: string): Promise<T> => (await Bun.file(join(folder, path)).json()) as T
  const { entries } = await readJson<{ entries: MigrationEntry[] }>("meta/_journal.json")
  const snapshots = await Promise.all(
    entries.map(({ tag }) => readJson<Snapshot>(`meta/${tag.split("_")[0]}_snapshot.json`)),
  )
  const texts = await Promise.all(entries.map(({ tag }) => Bun.file(join(folder, `${tag}.sql`)).text()))
  const statements = texts.map(text => text.split(STATEMENT_BREAK).map(statement => statement.trim()))
  const latest = snapshots.at(-1)!
  const tables = Object.values(latest.tables).map(table => table.name)
  const files = [...new Bun.Glob("*.sql").scanSync(folder)]
  return { entries, snapshots, statements, latest, tables: tables.sort(), files: files.sort() }
}

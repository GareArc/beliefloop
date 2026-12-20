import { join } from "node:path"

const FOLDER = new URL("../drizzle", import.meta.url).pathname

export type MigrationEntry = { idx: number; when: number; tag: string }
export type Snapshot = { id: string; prevId: string; tables: Record<string, { name: string }> }

const readJson = async <T>(path: string): Promise<T> => (await Bun.file(join(FOLDER, path)).json()) as T

// What `drizzle/` says, so that no test repeats a count or a table name that the next migration changes.
export async function readMigrations() {
  const { entries } = await readJson<{ entries: MigrationEntry[] }>("meta/_journal.json")
  const snapshots = await Promise.all(
    entries.map(({ tag }) => readJson<Snapshot>(`meta/${tag.split("_")[0]}_snapshot.json`)),
  )
  const latest = snapshots.at(-1)!
  const tables = Object.values(latest.tables).map(table => table.name)
  const files = [...new Bun.Glob("*.sql").scanSync(FOLDER)]
  return { entries, snapshots, latest, tables: tables.sort(), files: files.sort() }
}

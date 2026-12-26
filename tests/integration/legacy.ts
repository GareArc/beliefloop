import { sql } from "drizzle-orm"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { BeliefRef, CommitFeedEntry, MutationBatch, Review, ReturnedReferences, TraceResolution } from "../../contracts"
import { migrateDatabase, openDatabase } from "../../src/infrastructure/postgres/database"
import { readMigrations } from "../migrations"
import { administer, createEmptyDatabase, MEMORY_MIGRATIONS_FOLDER, memoryUrlOf, MIGRATIONS_FOLDER } from "./support"

const FIXTURE = new URL("../fixtures/legacy-v05.json", import.meta.url)
const LAST_LEGACY_MIGRATION = 3

type Rows = Record<string, Record<string, unknown>[]>
type Resolved = Record<"events" | "beliefs" | "sources" | "commits" | "reviews", string[]> & Pick<TraceResolution, "unavailable">
type Explained = { cited: string[]; fragments: unknown[]; cut: unknown[]; searched: number; missing: unknown[] }

// Invented data about an export service. The code of f168e9d, the last version with Open, Held and Revise, wrote the
// rows through its own services and then read them back. `core` and `memory` hold the rows, `read` what it returned.
// - B-conclusion has three revisions, two of them by a Revise of Dream. B-later and a published question cite the first
//   and the second. B-mails, a premise of others, is retired.
// - The process stopped twice: "unpublished-1" is committed, but its question was not published, and "uncommitted-1" is
//   recorded only. Runtime still holds both as pending tasks.
export type LegacyStore = {
  core: Rows
  memory: Rows
  read: {
    admission: MutationBatch
    feed: CommitFeedEntry[]
    snapshot: { watermark: number; heads: CommitFeedEntry["revisions"] }
    reviews: Review[]
    resolved: Record<string, Resolved & Partial<Explained>>
    returned: Record<string, ReturnedReferences | null>
  }
}

export const readLegacyStore = async (): Promise<LegacyStore> => Bun.file(FIXTURE).json()

// The Core and the Memory database as f168e9d left them. Nothing has upgraded them yet.
export async function createLegacyDatabases(): Promise<{ url: string; memoryUrl: string; upgrade(): Promise<void>; drop(): Promise<void> }> {
  const { core, memory } = await readLegacyStore()
  const empty = await createEmptyDatabase()
  const memoryUrl = memoryUrlOf(empty.url)
  await migrateUpTo(empty.url, LAST_LEGACY_MIGRATION)
  await load(empty.url, core)
  await administer(`create database ${new URL(memoryUrl).pathname.slice(1)}`)
  await migrateDatabase(memoryUrl, MEMORY_MIGRATIONS_FOLDER)
  await load(memoryUrl, memory)
  return { url: empty.url, memoryUrl, upgrade: () => migrateDatabase(empty.url, MIGRATIONS_FOLDER), drop: empty.drop }
}

// Leaves the Core database as an earlier version did, so that `migrateDatabase` applies what came after it.
export async function migrateUpTo(url: string, last: number): Promise<void> {
  const folder = await migrationsUpTo(last)
  try {
    await migrateDatabase(url, folder)
  } finally {
    await rm(folder, { recursive: true })
  }
}

async function migrationsUpTo(last: number): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "legacy-migrations-"))
  const { entries } = await readMigrations()
  const kept = entries.filter(({ idx }) => idx <= last)
  const journal = await Bun.file(join(MIGRATIONS_FOLDER, "meta/_journal.json")).json()
  await Bun.write(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries: kept }))
  for (const { tag } of kept) await Bun.write(join(folder, `${tag}.sql`), Bun.file(join(MIGRATIONS_FOLDER, `${tag}.sql`)))
  return folder
}

async function load(url: string, tables: Rows): Promise<void> {
  const { db, close } = openDatabase(url)
  try {
    for (const [name, rows] of Object.entries(tables)) {
      const table = sql.identifier(name)
      // A migration already inserts the one row of some tables.
      await db.execute(sql`delete from ${table}`)
      await db.execute(sql`insert into ${table} select * from json_populate_recordset(null::${table}, ${JSON.stringify(rows)}::text::json)`)
    }
  } finally {
    await close()
  }
}

export const refOfKey = (key: string): BeliefRef => {
  const [belief_id, revision] = key.split("@") as [string, string]
  return { belief_id, revision: Number(revision) }
}

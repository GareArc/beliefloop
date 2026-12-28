import { getTableName, sql } from "drizzle-orm"
import { type Belief, type Commit, type CommitFeedEntry, MutationType, refOf } from "../../contracts"
import { createCanonicalStores } from "../../src/infrastructure/postgres/canonical-stores"
import type { Database } from "../../src/infrastructure/postgres/database"
import * as canonicalTables from "../../src/infrastructure/postgres/schema/cognition"
import { type CognitiveCorePorts, createCognitiveCore } from "../../src/modules/cognitive-core"
import { commit } from "../contract/examples"

export const TABLES = Object.values(canonicalTables).map(getTableName)

// The real module on the real stores.
export const createStoredCore = (database: Database, overrides: Partial<CognitiveCorePorts> = {}) =>
  createCognitiveCore({ ...createCanonicalStores(database), ...overrides })

export async function emptyBeliefSpace({ db }: Database): Promise<void> {
  await db.execute(sql`truncate beliefs, commits, sources`)
  await db.execute(sql`update belief_space set watermark = 0`)
}

// One commit with this watermark that creates these Beliefs, or retires the ones that carry a retirement.
export function entryOf(watermark: number, beliefs: Belief[], overrides: Partial<Commit> = {}): CommitFeedEntry {
  const written = beliefs.map(belief => (belief.retirement ? { ...belief, retirement: { ...belief.retirement, watermark } } : { ...belief, created_watermark: watermark }))
  const changes = written.map(belief => ({ type: belief.retirement ? MutationType.Retire : MutationType.Create, belief: refOf(belief) }))
  return { commit: { ...commit, operation_id: `op-${watermark}`, watermark, changes, ...overrides }, beliefs: written }
}

// Every row of every canonical table, so that a test can show that nothing changed.
export async function contentsOf({ db }: Database): Promise<Record<string, unknown[]>> {
  const rows = TABLES.map(async name => {
    const found = await db.execute(sql`select to_jsonb(t) as row from ${sql.identifier(name)} t order by 1`)
    return [name, found.map(({ row }) => row)] as const
  })
  return Object.fromEntries(await Promise.all(rows))
}

// Holds the counter row, as a writer does, until it is released. `waitForWriters` returns once that many others wait.
export async function holdSpace(database: Database) {
  const held = Promise.withResolvers<void>()
  const released = Promise.withResolvers<void>()
  const holder = createCanonicalStores(database).unitOfWork.write(async () => {
    held.resolve()
    await released.promise
  })
  await Promise.race([held.promise, holder])
  return {
    async waitForWriters(count: number) {
      for (;;) {
        const [waiting] = await database.db.execute<{ writers: number }>(sql`
          select count(*)::int as writers from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`)
        if (waiting!.writers >= count) return
      }
    },
    async release() {
      released.resolve()
      await holder
    },
  }
}

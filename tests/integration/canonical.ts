import { sql } from "drizzle-orm"
import { createCanonicalStores } from "../../src/infrastructure/postgres/canonical-stores"
import type { Database } from "../../src/infrastructure/postgres/database"
import { type CognitiveCorePorts, createCognitiveCore } from "../../src/modules/cognitive-core"

// The real module on the real stores.
export const createStoredCore = (database: Database, overrides: Partial<CognitiveCorePorts> = {}) =>
  createCognitiveCore({ ...createCanonicalStores(database), ...overrides })

export async function emptyBeliefSpace({ db }: Database): Promise<void> {
  await db.execute(sql`truncate belief_heads, belief_revisions, commits, sources`)
  await db.execute(sql`update belief_space set watermark = 0`)
}

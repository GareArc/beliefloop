import { and, count, desc, eq } from "drizzle-orm"
import type { SettingsRecord, SettingsStore, SettingsWrite } from "../../modules/settings"
import type { Database } from "./database"
import { translated } from "./errors"
import { settings, settingsChanges } from "../../../db/core/schema/settings"
import type { Queries } from "./transaction"

const add = (queries: Queries, record: SettingsRecord) => queries.insert(settingsChanges).values(record)

// For a decision inside of a transaction that rests on the settings as they are committed at that moment.
export const readSettings =
  (queries: Queries): SettingsStore["read"] =>
  async area => {
    const [row] = await translated(() => queries.select().from(settings).where(eq(settings.area, area)))
    return row ?? null
  }

// Returns false if another version stands there. Use it inside of a transaction that changes something else as well.
export async function writeSettings(queries: Queries, { expectedVersion, next, record }: SettingsWrite): Promise<boolean> {
  const { area, ...fields } = next
  const written =
    expectedVersion === 0
      ? await queries.insert(settings).values(next).onConflictDoNothing().returning({ area: settings.area })
      : await queries.update(settings).set(fields).where(and(eq(settings.area, area), eq(settings.version, expectedVersion))).returning({ area: settings.area })
  const isStored = written.length === 1
  await add(queries, isStored ? record : { ...record, outcome: "conflict", version: null })
  return isStored
}

export function createSettingsStore({ db, transaction }: Pick<Database, "db" | "transaction">): SettingsStore {
  return {
    read: readSettings(db),
    list: () => translated(() => db.select().from(settings).orderBy(settings.area)),
    write: write => transaction(queries => writeSettings(queries, write)),
    async record(record) {
      await translated(() => add(db, record))
    },
    async records({ area, limit, offset }) {
      const matches = area === undefined ? undefined : eq(settingsChanges.area, area)
      const [items, [total]] = await Promise.all([
        translated(() => db.select().from(settingsChanges).where(matches).orderBy(desc(settingsChanges.id)).limit(limit).offset(offset)),
        translated(() => db.select({ total: count() }).from(settingsChanges).where(matches)),
      ])
      return { items: items.map(({ id, ...record }) => ({ ...record, id: String(id) })), total: total!.total }
    },
  }
}

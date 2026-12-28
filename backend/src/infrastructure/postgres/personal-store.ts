import { and, eq, sql } from "drizzle-orm"
import type { SavedQuery } from "@beliefloop/contracts/http"
import type { PersonalStore, SavedFilter } from "../../modules/personal"
import type { Database } from "./database"
import { DatabaseError, translated } from "./errors"
import { memberPreferences, savedFilters } from "../../../db/core/schema/personal"

const NAME_UNIQUE = "saved_filters_name_unique"

const { id, name, list, filters, createdAt, updatedAt } = savedFilters
const FILTER = { id, name, list, filters, createdAt, updatedAt }
type Row = Omit<SavedFilter<SavedQuery>, "query"> & SavedQuery
const toFilter = ({ list, filters, ...filter }: { list: SavedQuery["list"]; filters: SavedQuery["filters"] } & Omit<Row, "list" | "filters">) => ({ ...filter, query: { list, filters } as SavedQuery })

export function createPersonalStore({ db, transaction }: Pick<Database, "db" | "transaction">): PersonalStore<SavedQuery> {
  const { language, timeZone } = memberPreferences
  const own = (personId: string, filterId: string) => and(eq(savedFilters.personId, personId), eq(savedFilters.id, filterId))

  return {
    async preferences(personId) {
      const [row] = await translated(() => db.select({ language, timeZone }).from(memberPreferences).where(eq(memberPreferences.personId, personId)))
      return row ?? null
    },
    async setPreferences(personId, change, defaults) {
      const set = { personId, ...change }
      const [row] = await translated(() =>
        db.insert(memberPreferences).values({ ...defaults, ...set }).onConflictDoUpdate({ target: memberPreferences.personId, set }).returning({ language, timeZone }),
      )
      return row!
    },

    async filters(personId, list) {
      const rows = await translated(() => db.select(FILTER).from(savedFilters).where(and(eq(savedFilters.personId, personId), list === null ? undefined : eq(savedFilters.list, list))))
      return rows.map(toFilter)
    },
    async filter(personId, filterId) {
      const [row] = await translated(() => db.select(FILTER).from(savedFilters).where(own(personId, filterId)))
      return row ? toFilter(row) : null
    },

    addFilter: (personId, { query, ...filter }, limit) =>
      transaction(async queries => {
        // One at a time for each person, so that the count holds until the commit.
        await queries.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`saved_filters:${personId}`}, 0))`)
        if ((await queries.$count(savedFilters, eq(savedFilters.personId, personId))) >= limit) return "too_many"
        const added = await queries.insert(savedFilters).values({ ...filter, ...query, personId }).onConflictDoNothing({ target: [savedFilters.personId, savedFilters.list, savedFilters.key] }).returning({ id })
        return added.length === 1 ? "done" : "name_taken"
      }),
    async updateFilter(personId, filterId, { query, ...change }, at) {
      try {
        const updated = await translated(() => db.update(savedFilters).set({ ...change, ...(query && { filters: query.filters }), updatedAt: at }).where(own(personId, filterId)).returning({ id }))
        return updated.length === 1 ? "done" : "not_found"
      } catch (error) {
        if (error instanceof DatabaseError && error.constraint === NAME_UNIQUE) return "name_taken"
        throw error
      }
    },
    removeFilter: async (personId, filterId) => (await translated(() => db.delete(savedFilters).where(own(personId, filterId)).returning({ id }))).length === 1,
  }
}

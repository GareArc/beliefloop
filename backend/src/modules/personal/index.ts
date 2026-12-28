import type { Id } from "@beliefloop/contracts"
import type { Clock } from "../../shared/clock"
import { nameKey } from "../../shared/names"
import type { PersonalStore, Preferences, Query, SavedFilter } from "./ports"

export * from "./ports"

export const FilterStatus = { Done: "done", NotFound: "not_found", NameTaken: "name_taken", TooMany: "too_many", OtherList: "other_list" } as const
export type FilterResult<Q extends Query> = { status: "done"; filter: SavedFilter<Q> } | { status: "not_found" | "name_taken" | "too_many" } | { status: "other_list"; list: Q["list"] }

// They are shown all at once, so there is an end to them.
export const MAX_FILTERS = 200

// What one person set for themselves. The caller takes `personId` from the session and from nowhere else. Nothing here is
// read by the cognition, changes a Ticket or is visible to anybody else.
export type Personal<Q extends Query> = {
  preferences(personId: Id): Promise<Preferences>
  // What is left out stays.
  setPreferences(personId: Id, change: Partial<Preferences>): Promise<Preferences>
  // By name, of one list or of all for null.
  filters(personId: Id, list: Q["list"] | null): Promise<SavedFilter<Q>[]>
  saveFilter(personId: Id, content: { name: string; query: Q }): Promise<FilterResult<Q>>
  // What is left out stays. A filter never moves to another list. One of somebody else is not found.
  changeFilter(personId: Id, id: Id, change: { name?: string; query?: Q }): Promise<FilterResult<Q>>
  removeFilter(personId: Id, id: Id): Promise<boolean>
}

const FOLLOWS_BROWSER: Preferences = { language: null, timeZone: null }
const byName = <Q extends Query>(one: SavedFilter<Q>, other: SavedFilter<Q>) => one.name.localeCompare(other.name) || (one.id < other.id ? -1 : 1)

export function createPersonal<Q extends Query>({ store, clock }: { store: PersonalStore<Q>; clock: Clock }): Personal<Q> {
  const now = () => clock.now().toISOString()

  return {
    preferences: async personId => (await store.preferences(personId)) ?? FOLLOWS_BROWSER,
    setPreferences: (personId, change) => store.setPreferences(personId, change, FOLLOWS_BROWSER),

    filters: async (personId, list) => (await store.filters(personId, list)).toSorted(byName),

    async saveFilter(personId, { name, query }) {
      const at = now()
      const filter = { id: `filter-${crypto.randomUUID()}`, name, query, createdAt: at, updatedAt: at }
      const status = await store.addFilter(personId, { ...filter, key: nameKey(name) }, MAX_FILTERS)
      return status === FilterStatus.Done ? { status, filter } : { status }
    },

    async changeFilter(personId, id, { name, query }) {
      const known = await store.filter(personId, id)
      if (!known) return { status: FilterStatus.NotFound }
      const { list } = known.query
      if (query && query.list !== list) return { status: FilterStatus.OtherList, list }
      if (name === undefined && !query) return { status: FilterStatus.Done, filter: known }
      const status = await store.updateFilter(personId, id, { ...(name !== undefined && { name, key: nameKey(name) }), ...(query && { query }) }, now())
      if (status !== FilterStatus.Done) return { status }
      const changed = await store.filter(personId, id)
      return changed ? { status, filter: changed } : { status: FilterStatus.NotFound }
    },
    removeFilter: (personId, id) => store.removeFilter(personId, id),
  }
}

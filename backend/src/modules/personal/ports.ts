import type { Id, Timestamp } from "@beliefloop/contracts"

// Null follows the browser.
export type Preferences = { language: string | null; timeZone: string | null }

// A list of the product and what to ask it for. Only the contract of the API knows which lists there are and what each of
// them takes, and it checks that before anything arrives here.
export type Query = { list: string; filters: object }
export type SavedFilter<Q extends Query> = { id: Id; name: string; query: Q; createdAt: Timestamp; updatedAt: Timestamp }
// `key` is the name as it is compared.
export type NamedFilter<Q extends Query> = SavedFilter<Q> & { key: string }

// Every call names the person, and none reaches what belongs to somebody else.
export interface PersonalStore<Q extends Query> {
  preferences(personId: Id): Promise<Preferences | null>
  // In one step, so that two changes of different fields at the same moment both stay. Returns what is stored then.
  setPreferences(personId: Id, change: Partial<Preferences>, defaults: Preferences): Promise<Preferences>

  filters(personId: Id, list: Q["list"] | null): Promise<SavedFilter<Q>[]>
  filter(personId: Id, id: Id): Promise<SavedFilter<Q> | null>
  // Stores nothing if the person has `limit` of them already, or one of this list with this name.
  addFilter(personId: Id, filter: NamedFilter<Q>, limit: number): Promise<"done" | "name_taken" | "too_many">
  // Changes neither the list nor when it was created.
  updateFilter(personId: Id, id: Id, change: Partial<Pick<NamedFilter<Q>, "name" | "key" | "query">>, at: Timestamp): Promise<"done" | "name_taken" | "not_found">
  // False if the person has no such filter.
  removeFilter(personId: Id, id: Id): Promise<boolean>
}

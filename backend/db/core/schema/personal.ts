import { pgTable, unique } from "drizzle-orm/pg-core"
import type { Id } from "@beliefloop/contracts"
import type { SavedQuery } from "@beliefloop/contracts/http"
import { exactText, instant, jsonb } from "../../columns"

// What a member set for themselves. Both are personal and change nothing that is shared. As in a Ticket, no foreign key,
// because a preset member can be named.

export const memberPreferences = pgTable("member_preferences", {
  personId: exactText("person_id").$type<Id>().primaryKey(),
  // Null follows the browser.
  language: exactText(),
  timeZone: exactText("time_zone"),
})

export const savedFilters = pgTable(
  "saved_filters",
  {
    id: exactText().$type<Id>().primaryKey(),
    personId: exactText("person_id").$type<Id>().notNull(),
    list: exactText().$type<SavedQuery["list"]>().notNull(),
    name: exactText().notNull(),
    // The name as it is compared, so that two filters of a list cannot differ in case alone.
    key: exactText().notNull(),
    filters: jsonb().$type<SavedQuery["filters"]>().notNull(),
    createdAt: instant("created_at").notNull(),
    updatedAt: instant("updated_at").notNull(),
  },
  table => [unique("saved_filters_name_unique").on(table.personId, table.list, table.key)],
)

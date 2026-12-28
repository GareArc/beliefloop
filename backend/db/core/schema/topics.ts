import { foreignKey, pgTable, primaryKey, unique } from "drizzle-orm/pg-core"
import type { Id } from "@beliefloop/contracts"
import { exactText, instant } from "../../columns"

// The topic catalog. `key` is the normalized name, so equal names are one row. Which Tickets carry a Tag stands in the
// Tickets, and whether it is active is counted from them. No row is updated.
export const tags = pgTable(
  "tags",
  {
    id: exactText().$type<Id>().primaryKey(),
    key: exactText().notNull(),
    name: exactText().notNull(),
    description: exactText().notNull(),
    createdAt: instant("created_at").notNull(),
  },
  table => [unique("tags_key_unique").on(table.key)],
)

// A row says that this person has pinned this Tag. It is personal and changes nothing else.
export const tagPins = pgTable(
  "tag_pins",
  {
    tagId: exactText("tag_id").$type<Id>().notNull(),
    personId: exactText("person_id").$type<Id>().notNull(),
  },
  table => [
    primaryKey({ name: "tag_pins_pk", columns: [table.personId, table.tagId] }),
    foreignKey({ name: "tag_pins_tag_fk", columns: [table.tagId], foreignColumns: [tags.id] }),
  ],
)

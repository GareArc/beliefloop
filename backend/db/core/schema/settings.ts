import { bigint, boolean, index, integer, pgTable } from "drizzle-orm/pg-core"
import type { Id, JsonValue } from "@beliefloop/contracts"
import type { SettingsAction, SettingsActor, SettingsOutcome } from "../../../src/modules/settings"
import { exactText, instant, jsonb } from "../../columns"

// The present settings of one area. `secrets` holds sealed texts by name, whose key is not in the database. No row means
// that nothing was ever stored, and no row is ever deleted: a cleared value has to stay cleared.
export const settings = pgTable("settings", {
  area: exactText().primaryKey(),
  version: integer().notNull(),
  values: jsonb().$type<JsonValue>().notNull(),
  secrets: jsonb().$type<Record<string, string>>().notNull(),
  isImported: boolean("is_imported").notNull(),
  updatedAt: instant("updated_at").notNull(),
  updatedBy: jsonb("updated_by").$type<SettingsActor>().notNull(),
})

// Who changed what, by name and never by value. Rows are only added.
export const settingsChanges = pgTable(
  "settings_changes",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    area: exactText().notNull(),
    at: instant().notNull(),
    actor: jsonb().$type<SettingsActor>().notNull(),
    action: exactText().$type<SettingsAction>().notNull(),
    outcome: exactText().$type<SettingsOutcome>().notNull(),
    version: integer(),
    keys: jsonb().$type<string[]>().notNull(),
    // As in `audit_events`.
    correlationId: exactText("correlation_id").$type<Id>(),
  },
  table => [index("settings_changes_area_index").on(table.area)],
)

// One row, written by the migration. Every paid model call starts while it holds a shared lock on it, so a pause is
// acknowledged only when no call can start any more. See `paid-call-gate.ts`.
export const paidCallControl = pgTable("paid_call_control", {
  id: exactText().$type<"all">().primaryKey(),
  isPaused: boolean("is_paused").notNull(),
  // Of the last change. Null if there never was one.
  changedAt: instant("changed_at"),
  changedBy: exactText("changed_by").$type<Id>(),
  reason: exactText(),
})

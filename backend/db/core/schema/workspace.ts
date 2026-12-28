import { pgTable } from "drizzle-orm/pg-core"
import type { Id } from "@beliefloop/contracts"
import { exactText, instant } from "../../columns"

// A row says that the shared setup of this workspace is done. It is written once and never updated or deleted.
export const workspaceSetups = pgTable("workspace_setups", {
  workspaceId: exactText("workspace_id").$type<Id>().primaryKey(),
  completedAt: instant("completed_at").notNull(),
  // The member who completed it. As in a Ticket, no foreign key, because a preset member can be named.
  completedBy: exactText("completed_by").$type<Id>().notNull(),
})

// A row says that this member acknowledged the personal welcome. It is personal and changes nothing else.
export const memberOnboardings = pgTable("member_onboardings", {
  personId: exactText("person_id").$type<Id>().primaryKey(),
  acknowledgedAt: instant("acknowledged_at").notNull(),
})

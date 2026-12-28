import { boolean, foreignKey, index, pgTable, primaryKey, unique } from "drizzle-orm/pg-core"
import type { ActorRef, Id } from "@beliefloop/contracts"
import type { NoticeKind, NoticeTarget } from "../../../src/modules/notifications"
import { exactText, instant, jsonb } from "../../columns"

// Something that was recorded elsewhere and has been told to whom it concerns. The row and its notifications are written
// in one transaction, so an event without a row is still to be told, whatever was interrupted.
export const notificationEvents = pgTable(
  "notification_events",
  {
    // Derived from the record, such as `ticket.published/<ticket>`, so the same event has one row in every process.
    key: exactText().primaryKey(),
    occurredAt: instant("occurred_at").notNull(),
    // Each one later than all that were committed before it, whatever the clocks of the processes say.
    deliveredAt: instant("delivered_at").notNull(),
  },
  table => [index("notification_events_delivered_index").on(table.deliveredAt)],
)

export const notifications = pgTable(
  "notifications",
  {
    id: exactText().$type<Id>().primaryKey(),
    eventKey: exactText("event_key").notNull(),
    // As in a Ticket, no foreign key, because a preset member can be named.
    personId: exactText("person_id").$type<Id>().notNull(),
    kind: exactText().$type<NoticeKind>().notNull(),
    at: instant().notNull(),
    // When its event was delivered. Reading everything up to a moment goes by this one.
    createdAt: instant("created_at").notNull(),
    actor: jsonb().$type<ActorRef>(),
    excerpt: exactText(),
    // Without `canOpen`, which is decided on every read.
    target: jsonb().$type<NoticeTarget>().notNull(),
    readAt: instant("read_at"),
  },
  table => [
    unique("notifications_event_person_unique").on(table.eventKey, table.personId),
    foreignKey({ name: "notifications_event_fk", columns: [table.eventKey], foreignColumns: [notificationEvents.key] }),
    index("notifications_person_index").on(table.personId, table.createdAt),
  ],
)

// A kind without a row makes a notification.
export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    personId: exactText("person_id").$type<Id>().notNull(),
    kind: exactText().$type<NoticeKind>().notNull(),
    isEnabled: boolean("is_enabled").notNull(),
  },
  table => [primaryKey({ name: "notification_preferences_pk", columns: [table.personId, table.kind] })],
)

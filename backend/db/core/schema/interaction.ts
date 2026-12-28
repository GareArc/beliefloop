import { foreignKey, integer, pgTable, primaryKey, unique } from "drizzle-orm/pg-core"
import type {
  ActorKind,
  AdmissionResult,
  Basis,
  BeliefRef,
  Classification,
  DiscussionTurn,
  Id,
  OperationFailure,
  Resolution,
  ReviewDelivery,
  TraceRef,
} from "@beliefloop/contracts"
import { exactText, instant, json, jsonb } from "../../columns"

// One published finding. A row is never updated. The candidate, which is an operation and an output position, has at
// most one Ticket. As in Trace, nothing refers to a canonical table by a foreign key.
export const tickets = pgTable(
  "tickets",
  {
    id: exactText().$type<Id>().primaryKey(),
    operationId: exactText("operation_id").$type<Id>().notNull(),
    resultIndex: integer("result_index").notNull(),
    outputIndex: integer("output_index").notNull(),
    proposerKind: exactText("proposer_kind").$type<ActorKind>().notNull(),
    proposerId: exactText("proposer_id").$type<Id>().notNull(),
    target: jsonb().$type<BeliefRef>().notNull(),
    question: exactText().notNull(),
    reason: exactText().notNull(),
    classification: exactText().$type<Classification>().notNull(),
    delivery: exactText().$type<ReviewDelivery>().notNull(),
    basis: jsonb().$type<Basis>().notNull(),
    reads: jsonb().$type<TraceRef[]>().notNull(),
    approval: jsonb().$type<TraceRef>().notNull(),
    tags: jsonb().$type<Id[]>().notNull(),
    publishedAt: instant("published_at").notNull(),
  },
  table => [unique("tickets_candidate_unique").on(table.operationId, table.resultIndex, table.outputIndex)],
)

// The discussion, one row per turn. `position` counts from zero. No row is updated, and none follows a resolution.
export const ticketTurns = pgTable(
  "ticket_turns",
  {
    ticketId: exactText("ticket_id").$type<Id>().notNull(),
    position: integer().notNull(),
    turn: jsonb().$type<DiscussionTurn>().notNull(),
  },
  table => [
    primaryKey({ name: "ticket_turns_pk", columns: [table.ticketId, table.position] }),
    foreignKey({ name: "ticket_turns_ticket_fk", columns: [table.ticketId], foreignColumns: [tickets.id] }),
  ],
)

// The one resolution of a Ticket. `snapshot` is never updated, and `json` keeps its exact text. The other columns say how
// far its handoff to the Human Provider got. `admission` is null until the outcome is final. Until then `claimable_at` is
// when the handoff may be tried: at once, after a retry delay, or when the lease of its present `claim` runs out.
// `settled_at` is when the outcome became final. A person who asks for another try clears both.
export const ticketResolutions = pgTable(
  "ticket_resolutions",
  {
    ticketId: exactText("ticket_id").$type<Id>().primaryKey(),
    snapshot: json().$type<Resolution>().notNull(),
    admission: jsonb().$type<AdmissionResult>(),
    attempts: integer().notNull(),
    lastFailure: jsonb("last_failure").$type<OperationFailure>(),
    claim: exactText().$type<Id>(),
    claimableAt: instant("claimable_at").notNull(),
    settledAt: instant("settled_at"),
  },
  table => [foreignKey({ name: "ticket_resolutions_ticket_fk", columns: [table.ticketId], foreignColumns: [tickets.id] })],
)

// A row says that this person has read this Ticket. It is personal and changes nothing else.
export const ticketReceipts = pgTable(
  "ticket_receipts",
  {
    ticketId: exactText("ticket_id").$type<Id>().notNull(),
    personId: exactText("person_id").$type<Id>().notNull(),
  },
  table => [
    primaryKey({ name: "ticket_receipts_pk", columns: [table.ticketId, table.personId] }),
    foreignKey({ name: "ticket_receipts_ticket_fk", columns: [table.ticketId], foreignColumns: [tickets.id] }),
  ],
)

import { bigint, index, pgTable } from "drizzle-orm/pg-core"
import type { Id } from "@beliefloop/contracts"
import type { AuditAction, AuditActor, AuditDetails, AuditOutcome, AuditTarget } from "../../../src/modules/audit"
import { exactText, instant, jsonb } from "../../columns"

// Who did what to the administration of this workspace, and who signed in, where no other record says it. A change of the
// settings stands in `settings_changes` and nowhere else. No column holds a request, a secret, an address or a message of
// another service.
export const auditEvents = pgTable(
  "audit_events",
  {
    id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    at: instant().notNull(),
    // Null for an operator at the command line, the server itself or a person whom a sign-in did not let in.
    memberId: exactText("member_id").$type<Id>(),
    actorKind: exactText("actor_kind").$type<AuditActor["kind"]>().notNull(),
    action: exactText().$type<AuditAction>().notNull(),
    targetKind: exactText("target_kind").$type<AuditTarget>(),
    targetId: exactText("target_id"),
    outcome: exactText().$type<AuditOutcome>().notNull(),
    // A code of this product, never the words of a failure.
    reason: exactText(),
    // Names and safe values, such as the earlier role. Never a secret.
    details: jsonb().$type<AuditDetails>().notNull(),
    // The same for everything that one request did.
    correlationId: exactText("correlation_id").$type<Id>(),
    endedAt: instant("ended_at"),
  },
  table => [index("audit_events_at_index").on(table.at), index("audit_events_target_index").on(table.targetKind, table.targetId)],
)

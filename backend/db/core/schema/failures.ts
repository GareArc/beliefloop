import { bigint, pgTable } from "drizzle-orm/pg-core"
import type { AdmissionResult, Id, OperationFailure } from "@beliefloop/contracts"
import type { SettledDelivery } from "../../../src/modules/sources"
import { instant, jsonb } from "../../columns"

// What failed for good, as it was at that moment. A Ticket and its resolution never change, so the ID is enough for them.
type Failed = { type: "intake_failed"; subject: SettledDelivery["subject"]; failure: OperationFailure } | { type: "conclusion_failed"; ticketId: Id; admission: AdmissionResult }

// The lasting record of each delivery or handoff that ended in failure, written in the transaction that ends it. No row is
// updated, because a retry clears the failure where it happened. A failure that is tried again on its own has no row. It
// belongs to the owners of that work and says nothing of whoever reads it, such as the notifications.
export const failureOccurrences = pgTable("failure_occurrences", {
  id: bigint({ mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  at: instant().notNull(),
  failed: jsonb().$type<Failed>().notNull(),
})

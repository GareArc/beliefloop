import { explain } from "../src/application/audit"
import type { Database } from "../src/infrastructure/postgres/database"
import { createAuditStore } from "../src/infrastructure/postgres/audit-store"
import { type AuditRecord, type AuditStore, createAudit } from "../src/modules/audit"
import { type Clock, systemClock } from "../src/shared/clock"
import type { Log } from "../src/shared/log"

export const auditWith = (store: AuditStore, clock: Clock = systemClock, log: Log = () => undefined) => createAudit({ store, clock, log, correlationId: () => null, explain })
export const auditIn = (database: Pick<Database, "db">, clock?: Clock) => auditWith(createAuditStore(database), clock)

// SIMULATED. Keeps the records in memory.
export function memoryAudit(clock?: Clock, log?: Log) {
  const records: AuditRecord[] = []
  const store: AuditStore = {
    add: async record => records.push(record),
    end: async (id, end) => void (records[id - 1] = { ...records[id - 1]!, ...end }),
  }
  return { records, store, audit: auditWith(store, clock, log) }
}

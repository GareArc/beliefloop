import { and, desc, eq, inArray, sql } from "drizzle-orm"
import type { SignInHistory } from "../../application/sessions"
import type { Database } from "./database"
import { translated } from "./errors"
import { auditEvents } from "../../../db/core/schema/audit"

const SIGNED_IN = "session.signed_in"

// Only reads. The owner of the audit writes these rows.
export function createSignInHistory({ db }: Pick<Database, "db">): SignInHistory {
  const { at, outcome, reason, action, targetKind, targetId, id } = auditEvents
  const sessionId = sql<string | null>`${auditEvents.details} ->> 'sessionId'`
  const ofMember = (memberId: string) => and(eq(targetKind, "member"), eq(targetId, memberId), eq(action, SIGNED_IN), inArray(outcome, ["applied", "refused"]))

  return {
    async page(memberId, { limit, offset }) {
      const where = ofMember(memberId)
      const [rows, total] = await translated(() =>
        Promise.all([
          db.select({ at, outcome: sql<"applied" | "refused">`${outcome}`, reason, sessionId }).from(auditEvents).where(where).orderBy(desc(at), desc(id)).limit(limit).offset(offset),
          db.$count(auditEvents, where),
        ]),
      )
      return { items: rows, total }
    },
    async started(memberId, started) {
      const found = await translated(() => db.select({ id }).from(auditEvents).where(and(ofMember(memberId), eq(sessionId, started))).limit(1))
      return found.length > 0
    },
  }
}

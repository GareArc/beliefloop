import { and, desc, eq, gt, inArray, lte, ne, sql } from "drizzle-orm"
import type { AuditRecord } from "../../modules/audit"
import type { SessionStore, StoredSession } from "../../modules/sessions"
import { addAuditRecord } from "./audit-store"
import type { Database } from "./database"
import { translated } from "./errors"
import { members, memberSessions } from "../../../db/core/schema/members"
import type { Queries } from "./transaction"

// The lock waits for a transaction that disables the account, and then the condition is checked again. One that starts
// later waits for this statement and finds the session to end it. Use it inside of a transaction.
export async function addSession(queries: Queries, { id, publicId, memberId, createdAt, expiresAt }: StoredSession, signedIn: AuditRecord): Promise<boolean> {
  const added = await translated(() =>
    queries.execute(sql`
      insert into ${memberSessions} (id, public_id, member_id, created_at, expires_at)
      select ${id}::text, ${publicId}::text, ${members.id}, ${createdAt}::timestamptz, ${expiresAt}::timestamptz
      from ${members} where ${members.id} = ${memberId} and ${members.disabledAt} is null
      for share
      returning public_id`),
  )
  if (added.length === 0) return false
  await addAuditRecord(queries, { ...signedIn, details: { ...signedIn.details, sessionId: publicId } })
  return true
}

// A sign-in stores the address in lower case.
export async function removeSessionsOutside(queries: Queries, domain: string): Promise<number> {
  const ending = `@${domain}`
  const outside = queries.select({ id: members.id }).from(members).where(sql`right(${members.email}, ${ending.length}) <> ${ending}`)
  const removed = await translated(() => queries.delete(memberSessions).where(inArray(memberSessions.memberId, outside)).returning({ id: memberSessions.id }))
  return removed.length
}

export function createSessionStore({ db, transaction }: Pick<Database, "db" | "transaction">): SessionStore {
  return {
    add: (session, signedIn) => transaction(queries => addSession(queries, session, signedIn)),
    removeOutside: domain => removeSessionsOutside(db, domain),

    async find(id) {
      const { memberId, publicId, expiresAt } = memberSessions
      const [session] = await translated(() => db.select({ memberId, publicId, expiresAt }).from(memberSessions).where(eq(memberSessions.id, id)))
      return session ?? null
    },

    async remove(id) {
      await translated(() => db.delete(memberSessions).where(eq(memberSessions.id, id)))
    },

    async listOf(memberId, now, { current, limit, offset }) {
      const { publicId, createdAt, expiresAt } = memberSessions
      const open = and(eq(memberSessions.memberId, memberId), gt(expiresAt, now))
      const [items, total] = await translated(() =>
        Promise.all([
          db.select({ publicId, createdAt, expiresAt }).from(memberSessions).where(open).orderBy(ne(publicId, current), desc(createdAt), publicId).limit(limit).offset(offset),
          db.$count(memberSessions, open),
        ]),
      )
      return { items, total }
    },
    async removeOf(memberId, publicId) {
      const removed = await translated(() => db.delete(memberSessions).where(and(eq(memberSessions.memberId, memberId), eq(memberSessions.publicId, publicId))).returning({ publicId: memberSessions.publicId }))
      return removed.length === 1
    },
    async removeOthers(memberId, publicId) {
      const removed = await translated(() => db.delete(memberSessions).where(and(eq(memberSessions.memberId, memberId), ne(memberSessions.publicId, publicId))).returning({ expiresAt: memberSessions.expiresAt }))
      return removed.map(({ expiresAt }) => expiresAt)
    },

    async removeExpired(now) {
      await translated(() => db.delete(memberSessions).where(lte(memberSessions.expiresAt, now)))
    },
  }
}

import { eq, inArray, lte, sql } from "drizzle-orm"
import type { SessionStore, StoredSession } from "../../modules/sessions"
import type { Database } from "./database"
import { translated } from "./errors"
import { members, memberSessions } from "./schema/members"
import type { Queries } from "./transaction"

// The lock waits for a transaction that disables the account, and then the condition is checked again. One that starts
// later waits for this statement and finds the session to end it.
export async function addSession(queries: Queries, { id, memberId, createdAt, expiresAt }: StoredSession): Promise<boolean> {
  const added = await translated(() =>
    queries.execute(sql`
      insert into ${memberSessions} (id, member_id, created_at, expires_at)
      select ${id}::text, ${members.id}, ${createdAt}::timestamptz, ${expiresAt}::timestamptz
      from ${members} where ${members.id} = ${memberId} and ${members.disabledAt} is null
      for share
      returning id`),
  )
  return added.length === 1
}

// A sign-in stores the address in lower case.
export async function removeSessionsOutside(queries: Queries, domain: string): Promise<number> {
  const ending = `@${domain}`
  const outside = queries.select({ id: members.id }).from(members).where(sql`right(${members.email}, ${ending.length}) <> ${ending}`)
  const removed = await translated(() => queries.delete(memberSessions).where(inArray(memberSessions.memberId, outside)).returning({ id: memberSessions.id }))
  return removed.length
}

export function createSessionStore({ db }: Pick<Database, "db">): SessionStore {
  return {
    add: session => addSession(db, session),
    removeOutside: domain => removeSessionsOutside(db, domain),

    async find(id) {
      const { memberId, expiresAt } = memberSessions
      const [session] = await translated(() => db.select({ memberId, expiresAt }).from(memberSessions).where(eq(memberSessions.id, id)))
      return session ?? null
    },

    async remove(id) {
      await translated(() => db.delete(memberSessions).where(eq(memberSessions.id, id)))
    },

    async removeExpired(now) {
      await translated(() => db.delete(memberSessions).where(lte(memberSessions.expiresAt, now)))
    },
  }
}

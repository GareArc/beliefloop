import { eq, inArray, lte, sql } from "drizzle-orm"
import type { SessionStore } from "../../modules/sessions"
import type { Database } from "./database"
import { translated } from "./errors"
import { members, memberSessions } from "./schema/members"

export function createSessionStore({ db }: Pick<Database, "db">): SessionStore {
  return {
    // The lock waits for a transaction that disables the account, and then the condition is checked again. One that
    // starts later waits for this statement and finds the session to end it.
    async add({ id, memberId, createdAt, expiresAt }) {
      const added = await translated(() =>
        db.execute(sql`
          insert into ${memberSessions} (id, member_id, created_at, expires_at)
          select ${id}::text, ${members.id}, ${createdAt}::timestamptz, ${expiresAt}::timestamptz
          from ${members} where ${members.id} = ${memberId} and ${members.disabledAt} is null
          for share
          returning id`),
      )
      return added.length === 1
    },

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

    // A sign-in stores the address in lower case.
    async removeOutside(domain) {
      const ending = `@${domain}`
      const outside = db.select({ id: members.id }).from(members).where(sql`right(${members.email}, ${ending.length}) <> ${ending}`)
      const removed = await translated(() => db.delete(memberSessions).where(inArray(memberSessions.memberId, outside)).returning({ id: memberSessions.id }))
      return removed.length
    },
  }
}

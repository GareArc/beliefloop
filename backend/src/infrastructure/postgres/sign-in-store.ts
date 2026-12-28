import { and, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm"
import type { Activate, ChangeOutcome, ChangeStore, StoredChange } from "../../modules/sign-in"
import { addAuditRecord } from "./audit-store"
import type { Database } from "./database"
import { translated } from "./errors"
import { type PolicyOf, takeTurn } from "./member-store"
import { signInChanges as changes } from "../../../db/core/schema/members"
import { addSession, removeSessionsOutside } from "./session-store"
import { writeSettings } from "./settings-store"
import type { Queries } from "./transaction"

const isOpenAt = (now: string) => and(isNull(changes.endedAt), gt(changes.expiresAt, now))
// The candidate goes too, so that no secret waits in an ended change.
const endedAt = (now: string, outcome: ChangeOutcome) => ({ endedAt: now, outcome, candidate: null })
const toChange = ({ endedAt: _, outcome: __, ...change }: typeof changes.$inferSelect): StoredChange => change

// Keeps every other writer of changes out until the commit. Two that begin at once would not see each other.
const lock = (queries: Queries) => queries.execute(sql`lock table ${changes} in share row exclusive mode`)

export function createChangeStore({ db, transaction }: Pick<Database, "db" | "transaction">): ChangeStore {
  return {
    begin: (change, supersedes) =>
      transaction(async queries => {
        await lock(queries)
        await queries.update(changes).set(endedAt(change.createdAt, "superseded")).where(and(isNull(changes.endedAt), inArray(changes.purpose, supersedes)))
        await queries.insert(changes).values(change)
      }),

    // One statement, so that of several browsers with the same code one gets in.
    redeem: (codeHash, claimHash, now, redeemed) =>
      transaction(async queries => {
        const isUnused = and(eq(changes.codeHash, codeHash), isNull(changes.claimHash), gt(changes.codeExpiresAt, now), isOpenAt(now))
        const [row] = await queries.update(changes).set({ claimHash }).where(isUnused).returning()
        if (!row) return null
        await addAuditRecord(queries, redeemed(row.purpose))
        return toChange(row)
      }),

    async find(by, now) {
      const matches = "id" in by ? eq(changes.id, by.id) : "claimHash" in by ? eq(changes.claimHash, by.claimHash) : eq(changes.purpose, by.purpose)
      const [row] = await translated(() => db.select().from(changes).where(and(matches, isOpenAt(now))))
      return row ? toChange(row) : null
    },

    async stage(id, candidate, now) {
      const staged = await translated(() => db.update(changes).set({ candidate }).where(and(eq(changes.id, id), isOpenAt(now))).returning({ id: changes.id }))
      return staged.length === 1
    },

    async cancel(purpose, now) {
      await translated(() => db.update(changes).set(endedAt(now, "cancelled")).where(and(eq(changes.purpose, purpose), isNull(changes.endedAt))))
    },
  }
}

export const createActivate =
  ({ transaction }: Pick<Database, "transaction">, policyOf: PolicyOf): Activate =>
  work =>
    transaction(async queries => {
      const accounts = await takeTurn(queries, policyOf)
      await lock(queries)
      return work({
        accounts,
        async isOpen({ id, candidate }, now) {
          if (candidate === null) return false
          const found = await queries.select({ id: changes.id }).from(changes).where(and(eq(changes.id, id), eq(changes.candidate, candidate), isOpenAt(now)))
          return found.length === 1
        },
        writeSettings: write => writeSettings(queries, write),
        async finish(id, now) {
          await queries.update(changes).set(endedAt(now, "activated")).where(eq(changes.id, id))
          await queries.update(changes).set(endedAt(now, "superseded")).where(and(isNull(changes.endedAt), ne(changes.id, id)))
        },
        addSession: (session, signedIn) => addSession(queries, session, signedIn),
        endSessionsOutside: domain => removeSessionsOutside(queries, domain),
      })
    })

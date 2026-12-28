import { and, eq, isNull, sql } from "drizzle-orm"
import type { Id, Timestamp } from "../../../contracts"
import type { Account, AccountsInTurn, MemberPolicy, MemberStore } from "../../modules/members"
import type { SettingsStore } from "../../modules/settings"
import { addAuditRecord } from "./audit-store"
import type { Database } from "./database"
import { translated } from "./errors"
import { members, memberSessions } from "./schema/members"
import { readSettings } from "./settings-store"
import type { Queries } from "./transaction"

// Who may enter. `read` reads the settings inside of the transaction that decides by it.
export type PolicyOf = (read?: SettingsStore["read"]) => Promise<MemberPolicy>

// Keeps every other writer of accounts out until the commit and no reader. A row lock would not do, because the first
// account and the first Admin have no row yet.
export async function takeTurn(queries: Queries, policyOf: PolicyOf): Promise<AccountsInTurn> {
  await queries.execute(sql`lock table ${members} in share row exclusive mode`)
  return {
    policy: () => policyOf(readSettings(queries)),
    find: readsOf(queries).find,
    async findByIdentity({ issuer, subject }) {
      const [row] = await queries.select().from(members).where(and(eq(members.issuer, issuer), eq(members.subject, subject)))
      return row ? toAccount(row) : null
    },
    async admins() {
      const rows = await queries.select().from(members).where(and(eq(members.role, "admin"), isNull(members.disabledAt)))
      return rows.map(toAccount)
    },
    async add({ isActive, ...account }, identity) {
      await queries.insert(members).values({ ...account, ...identity })
    },
    async refresh(id, { email, googleName, avatarUrl, lastSignedInAt }) {
      await queries.update(members).set({ email, googleName, avatarUrl, lastSignedInAt }).where(eq(members.id, id))
    },
    async setStanding({ id, role, isActive }, at) {
      // An account that is disabled already keeps the time at which that happened.
      const disabledAt = isActive ? null : sql<Timestamp>`coalesce(${members.disabledAt}, ${at}::timestamptz)`
      await queries.update(members).set({ role, disabledAt }).where(eq(members.id, id))
    },
    async endSessions(id) {
      await queries.delete(memberSessions).where(eq(memberSessions.memberId, id))
    },
    async record(event) {
      await addAuditRecord(queries, event)
    },
  }
}

// Whether nobody but one person can work here. Before the first sign-in there is nobody at all.
export async function isSingleUser({ db }: Pick<Database, "db">): Promise<boolean> {
  const rows = await translated(() => db.select({ id: members.id }).from(members).where(isNull(members.disabledAt)).limit(2))
  return rows.length < 2
}

export function createMemberStore({ db, transaction }: Pick<Database, "db" | "transaction">, policyOf: PolicyOf): MemberStore {
  return {
    inTurn: work => transaction(async queries => work(await takeTurn(queries, policyOf))),
    policy: () => policyOf(),

    ...readsOf(db),
    list: async () => (await translated(() => db.select().from(members))).map(toAccount),

    async updateProfile(id, { displayName, title }) {
      if (displayName === undefined && title === undefined) {
        const account = await readsOf(db).find(id)
        return account?.isActive ? account : null
      }
      const isActive = and(eq(members.id, id), isNull(members.disabledAt))
      const [row] = await translated(() => db.update(members).set({ displayName, title }).where(isActive).returning())
      return row ? toAccount(row) : null
    },
  }
}

const readsOf = (queries: Queries) => ({
  async find(id: Id): Promise<Account | null> {
    const [row] = await translated(() => queries.select().from(members).where(eq(members.id, id)))
    return row ? toAccount(row) : null
  },
})

const toAccount = ({ issuer, subject, disabledAt, ...account }: typeof members.$inferSelect): Account => ({ ...account, isActive: disabledAt === null })

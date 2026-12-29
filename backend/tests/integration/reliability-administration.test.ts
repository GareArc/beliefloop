// Each change of the administration belongs together with its record. The connection breaks before the last write of the
// transaction, before its commit and after it, and then the same request comes again.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { OperationErrorCode } from "@beliefloop/contracts"
import { type Database, openDatabase } from "../../src/infrastructure/postgres/database"
import { createPaidCallControl } from "../../src/infrastructure/postgres/paid-call-gate"
import { createSessionStore } from "../../src/infrastructure/postgres/session-store"
import { createSettingsStore } from "../../src/infrastructure/postgres/settings-store"
import { createChangeStore } from "../../src/infrastructure/postgres/sign-in-store"
import type { AuditRecord } from "../../src/modules/audit"
import type { SettingsWrite } from "../../src/modules/settings"
import type { StoredChange } from "../../src/modules/sign-in"
import { auditIn } from "../audit"
import { ControlledClock } from "../clock"
import { Cut, startProxy } from "./proxy"
import { createMigratedDatabase } from "./support"

setDefaultTimeout(20_000)

const AT = "2026-12-20T09:00:00.000Z"
const LATER = "2026-12-21T09:00:00.000Z"
const TABLES = ["settings", "settings_changes", "paid_call_control", "audit_events", "sign_in_changes", "member_sessions"]

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
beforeAll(async () => {
  migrated = await createMigratedDatabase()
})
afterAll(() => migrated.drop())

const contents = async () =>
  Object.fromEntries(
    await Promise.all(TABLES.map(async table => [table, (await migrated.database.db.execute<{ row: string }>(sql.raw(`select to_jsonb(t)::text as row from ${table} t order by 1`))).map(({ row }) => row)] as const)),
  )

const setting = (area: string): SettingsWrite => ({
  expectedVersion: 0,
  next: { area, version: 1, values: { limit: 5 }, secrets: {}, isImported: false, updatedAt: AT, updatedBy: { kind: "operator" } },
  record: { area, at: AT, actor: { kind: "operator" }, action: "updated", outcome: "applied", version: 1, keys: ["limit"], correlationId: null },
})
const change = (id: string): StoredChange => ({ id, purpose: "bootstrap", createdAt: AT, createdBy: null, codeHash: `code-${id}`, codeExpiresAt: LATER, claimHash: null, expiresAt: LATER, candidate: null })
const record = (id: string): AuditRecord => ({ at: AT, endedAt: AT, actor: { kind: "operator" }, action: "sign_in.code_redeemed", target: { kind: "sign_in", id }, outcome: "applied", reason: null, correlationId: null, details: {} }) as unknown as AuditRecord

type Case = {
  name: string
  // The last write before the commit.
  last: RegExp
  prepare?: (direct: Database, id: string) => Promise<unknown>
  act: (database: Database, id: string) => Promise<unknown>
  // What the same request gets once it is stored, and what that adds.
  again: unknown
  adds: Record<string, number>
}
const CASES: Case[] = [
  {
    name: "a change of the settings",
    last: /insert into "settings_changes"/,
    act: (database, id) => createSettingsStore(database).write(setting(id)),
    again: false,
    // That it came too late.
    adds: { settings_changes: 1 },
  },
  {
    name: "a pause of paid calls",
    last: /insert into "paid_call_control"/,
    prepare: direct => createPaidCallControl(direct, auditIn(direct, new ControlledClock(Date.parse(AT)))).release({ by: "alex", at: AT }),
    act: async (database, id) => (await createPaidCallControl(database, auditIn(database, new ControlledClock(Date.parse(AT)))).pause({ by: "alex", at: AT, reason: id })).isPaused,
    again: true,
    // That it changed nothing.
    adds: { audit_events: 1 },
  },
  {
    name: "the use of a setup code",
    last: /insert into "audit_events"/,
    prepare: (direct, id) => createChangeStore(direct).begin(change(id), []),
    act: async (database, id) => (await createChangeStore(database).redeem(`code-${id}`, `claim-${id}`, AT, () => record(id)))?.id ?? null,
    // A code works once. The operator makes another one.
    again: null,
    adds: {},
  },
  {
    name: "a session with its sign-in",
    last: /insert into "audit_events"/,
    prepare: (direct, id) => direct.db.execute(sql`insert into members (id, issuer, subject, email, google_name, role, first_signed_in_at, last_signed_in_at) values (${id}, 'google', ${id}, ${`${id}@example.com`}, 'Alex', 'admin', ${AT}, ${AT})`),
    act: (database, id) => createSessionStore(database).add({ id: `session-${id}`, publicId: `public-${id}`, memberId: id, createdAt: AT, expiresAt: LATER }, record(id)),
    again: expect.objectContaining({ code: OperationErrorCode.InvalidInput }),
    adds: {},
  },
]

describe.each(CASES.map(entry => [entry.name, entry] as const))("%s", (_, { last, prepare, act, again, adds }) => {
  test.each<[string, Cut, RegExp, boolean]>([
    ["before its last write", Cut.Request, last, false],
    ["before its commit", Cut.Request, /\bcommit\b/, false],
    ["after its commit", Cut.Answer, /\bcommit\b/, true],
  ])("that loses the connection %s is stored with its record or not at all, and can be asked for again", async (_, cut, message, isStored) => {
    // Random, because the proxy looks for the statements by their words.
    const id = crypto.randomUUID()
    await prepare?.(migrated.database, id)
    const before = await contents()
    const proxy = await startProxy(migrated.url)
    const remote = openDatabase(proxy.url)
    try {
      proxy.break(cut, message)
      await expect(act(remote, id)).rejects.toMatchObject({ code: OperationErrorCode.Unavailable })
      proxy.repair()
      const lost = await contents()
      if (!isStored) expect(lost).toEqual(before)
      else expect(lost).not.toEqual(before)

      const repeated = await act(remote, id).catch(error => error)
      const after = await contents()
      const count = (rows: Record<string, string[]>) => Object.fromEntries(TABLES.map(table => [table, rows[table]!.length]))
      if (!isStored) {
        expect([repeated, after]).not.toEqual([again, before])
        // The third one finds what the second one stored.
        expect(await act(remote, id).catch(error => error)).toEqual(again)
      } else {
        expect(repeated).toEqual(again)
        const [stored, present] = [count(lost), count(after)]
        expect(present).toEqual(Object.fromEntries(TABLES.map(table => [table, stored[table]! + (adds[table] ?? 0)])))
      }
    } finally {
      await remote.close()
      proxy.stop()
    }
  })
})

// The sign-in in the composed application, with PostgreSQL. The issuer is SIMULATED. The rules of a sign-in are in
// tests/unit/sign-in.test.ts, and here is what depends on the composition and on stored sessions.
import { afterAll, afterEach, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { eq } from "drizzle-orm"
import { type Session, SESSION_COOKIE } from "../../contracts/http"
import type { People } from "../../src/application/people"
import { type Application, compose } from "../../src/composition"
import { members as memberRows, memberSessions } from "../../src/infrastructure/postgres/schema/members"
import { createSessionStore } from "../../src/infrastructure/postgres/session-store"
import type { Members } from "../../src/modules/members"
import { SESSION_LIFETIME_MS } from "../../src/modules/sessions"
import { systemClock } from "../../src/shared/clock"
import { loadAuthConfig } from "../../src/shared/config"
import { Browser } from "../browser"
import { memoryMembers } from "../members"
import { type SimulatedGoogle, startSimulatedGoogle } from "../simulated-google"
import { createEmptyDatabase, memoryUrlOf, SIGN_IN_ENVIRONMENT } from "./support"

setDefaultTimeout(30_000)

const loaded = loadAuthConfig({ ...SIGN_IN_ENVIRONMENT, PUBLIC_BASE_URL: "http://localhost:3000", BOOTSTRAP_ADMIN_EMAIL: "mira@example.com" })
if (!("config" in loaded)) throw new Error("The invented settings are wrong")
const { config } = loaded
const PEOPLE = {
  mira: { sub: "google-1", email: "mira@example.com", name: "Mira Novak", hd: "example.com" },
  other: { sub: "google-2", email: "ann@other.example", hd: "other.example" },
}

let google: SimulatedGoogle
let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let app: Application
let accounts: Members
let people: People
const logged: unknown[] = []

// SIMULATED accounts, whose rows are stored too, because a session refers to one.
function storedAccounts() {
  return memoryMembers(systemClock, {
    bootstrapAdminEmail: config.bootstrapAdminEmail,
    async onChange({ isActive, ...account }, identity) {
      const row = { ...account, ...identity, disabledAt: isActive ? null : new Date().toISOString() }
      await app.database.db.insert(memberRows).values(row).onConflictDoUpdate({ target: memberRows.id, set: row })
    },
  })
}

async function start(sessionSecret = config.sessionSecret): Promise<Application> {
  return compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
    {
      log: (event, fields) => void logged.push({ event, ...fields }),
      identity: { kind: "google", config: { ...config, sessionSecret }, issuer: { url: google.issuer, allowHttp: true } },
      accounts: { members: accounts, people },
    },
  )
}

beforeAll(async () => {
  google = startSimulatedGoogle({ clientId: config.clientId, clientSecret: config.clientSecret, redirectUri: `${config.publicOrigin}/api/auth/google/callback`, people: PEOPLE })
  database = await createEmptyDatabase()
  ;({ members: accounts, people } = storedAccounts())
  app = await start()
})
afterAll(async () => {
  await app.close()
  await database.drop()
  google.stop()
})
beforeEach(async () => {
  await app.database.db.delete(memberSessions)
  await accounts.update("member-1", "member-1", { isActive: true })
})
afterEach(() => google.misbehave(null))

const browser = (of = app) => new Browser(config.publicOrigin, request => of.api.fetch(request))
const statusOf = async (client: Browser) => (await client.request("/api/session")).status
const storedSessions = () => app.database.db.select().from(memberSessions)

test("a member signs in, is recognized after a restart and signs out", async () => {
  const client = browser()
  expect(await statusOf(client)).toBe(401)
  expect(await client.signIn({ as: "mira", returnTo: "/findings" })).toBe("http://localhost:3000/findings")
  const session = (await (await client.request("/api/session")).json()) as Session
  expect(session).toMatchObject({ authentication: "google", member: { id: "member-1", name: "Mira Novak", role: "admin" } })
  const [row] = await storedSessions()
  expect(row!.expiresAt).toBe(session.expiresAt!)
  expect(Date.parse(row!.expiresAt) - Date.parse(row!.createdAt)).toBe(SESSION_LIFETIME_MS)
  expect(await app.readiness()).toMatchObject({ auth: { ready: true, problems: [] } })
  // Without HTTPS, which only localhost may do.
  expect(client.setCookies.find(cookie => cookie.startsWith(SESSION_COOKIE))).toMatch(/; Path=\/; HttpOnly; SameSite=Lax$/)

  const restarted = await start()
  const rekeyed = await start("another-session-secret-of-32-characters")
  const at = (of: Application) => {
    const same = browser(of)
    for (const [name, cookie] of client.cookies) same.cookies.set(name, cookie)
    return same
  }
  expect([await statusOf(at(restarted)), await statusOf(at(rekeyed))]).toEqual([200, 401])
  await Promise.all([restarted.close(), rekeyed.close()])

  const stolen = at(app)
  expect((await client.request("/api/auth/logout", { method: "POST", body: {} })).status).toBe(204)
  expect([await statusOf(stolen), await storedSessions()]).toEqual([401, []])
})

test("another domain leaves neither an account nor a session", async () => {
  const before = await app.database.db.select().from(memberRows)
  expect(await browser().signIn({ as: "other" })).toBe("http://localhost:3000/?signInError=domain_not_allowed")
  expect([await app.database.db.select().from(memberRows), await storedSessions()]).toEqual([before, []])
})

test("every business operation needs a session, also a read, and no header replaces it", async () => {
  for (const path of ["/api/session", "/api/findings", "/api/members", "/api/status", "/api/topics"]) {
    expect([path, (await browser().request(path, { headers: { "X-Member-Id": "alex" } })).status]).toEqual([path, 401])
  }
})

test("no session for an account that does not exist or is disabled, and an expired row goes with the next sign-in", async () => {
  const store = createSessionStore(app.database)
  const session = { createdAt: "2026-01-01T00:00:00.000Z", expiresAt: "2026-01-02T00:00:00.000Z" }
  expect(await store.add({ id: "s-1", memberId: "nobody", ...session })).toBe(false)
  expect(await store.add({ id: "s-2", memberId: "member-1", ...session })).toBe(true)
  expect(await store.find("s-2")).toEqual({ memberId: "member-1", expiresAt: session.expiresAt })
  await accounts.update("member-1", "member-1", { isActive: false })
  expect(await store.add({ id: "s-3", memberId: "member-1", ...session })).toBe(false)
  await accounts.update("member-1", "member-1", { isActive: true })
  await browser().signIn({ as: "mira" })
  expect((await storedSessions()).filter(({ id }) => id.startsWith("s-"))).toEqual([])
})

// What the accounts of #86 do when an Admin disables one.
const disable = (hold: Promise<void>, started: () => void) =>
  app.database.transaction(async queries => {
    await queries.update(memberRows).set({ disabledAt: new Date().toISOString() }).where(eq(memberRows.id, "member-1"))
    started()
    await hold
    await queries.delete(memberSessions).where(eq(memberSessions.memberId, "member-1"))
  })

test("a session that starts while its account is being disabled waits and is refused", async () => {
  const store = createSessionStore(app.database)
  const started = Promise.withResolvers<void>()
  const held = Promise.withResolvers<void>()
  const disabling = disable(held.promise, started.resolve)
  await started.promise
  let isDone = false
  const adding = store.add({ id: "late", memberId: "member-1", createdAt: "2026-01-01T00:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z" }).finally(() => (isDone = true))
  await Bun.sleep(100)
  expect(isDone).toBe(false)
  held.resolve()
  await disabling
  expect([await adding, await storedSessions()]).toEqual([false, []])
})

test("neither the database nor a log line holds a token, a code or a secret", async () => {
  const client = browser()
  await client.signIn({ as: "mira" })
  google.misbehave({ forged: true })
  await client.signIn({ as: "mira" })
  const held = client.setCookies.map(cookie => cookie.slice(cookie.indexOf("=") + 1, cookie.indexOf(";"))).filter(Boolean)
  const secrets = [...held, ...google.issued, config.sessionSecret, config.clientSecret]
  expect(held.length).toBeGreaterThanOrEqual(3)

  const { db } = app.database
  const tables = await db.execute<{ name: string }>("select quote_ident(table_schema) || '.' || quote_ident(table_name) as name from information_schema.tables where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema')")
  expect(tables.map(({ name }) => name)).toContain("public.member_sessions")
  let stored = ""
  for (const { name } of tables) stored += JSON.stringify(await db.execute(`select t::text as row from ${name} t`))
  // The search sees what is stored.
  expect(stored).toContain("mira@example.com")
  for (const secret of secrets) {
    expect(stored).not.toContain(secret)
    expect(JSON.stringify(logged)).not.toContain(secret)
  }
  expect(JSON.stringify(logged)).not.toContain("mira@example.com")
})

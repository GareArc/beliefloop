// The sign-in in the composed application, with PostgreSQL. The issuer is SIMULATED. The rules of a sign-in are in
// tests/unit/sign-in.test.ts, and here is what depends on the composition and on stored sessions.
import { afterAll, afterEach, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { eq, like } from "drizzle-orm"
import { type Session, SESSION_COOKIE } from "../../contracts/http"
import { type Application, compose } from "../../src/composition"
import { members as memberRows, memberSessions } from "../../src/infrastructure/postgres/schema/members"
import { createSessionStore } from "../../src/infrastructure/postgres/session-store"
import type { Members } from "../../src/modules/members"
import { SESSION_LIFETIME_MS } from "../../src/modules/sessions"
import { loadAuthSettings } from "../../src/shared/config"
import { memoryAudit } from "../audit"
import { Browser } from "../browser"
import { type SimulatedGoogle, startSimulatedGoogle } from "../simulated-google"
import { createStoredMembers } from "./member-support"
import { createEmptyDatabase, memoryUrlOf, SIGN_IN_ENVIRONMENT } from "./support"

setDefaultTimeout(30_000)

// An installation of an earlier version without SETTINGS_ENCRYPTION_KEY: nothing is stored, and the environment applies.
const loaded = loadAuthSettings({ ...SIGN_IN_ENVIRONMENT, PUBLIC_BASE_URL: "http://localhost:3000", BOOTSTRAP_ADMIN_EMAIL: "mira@example.com" })
if (!loaded.config || !loaded.legacy.signIn) throw new Error("The invented settings are wrong")
const config = { ...loaded.config, ...loaded.legacy.signIn }
const PEOPLE = {
  mira: { sub: "google-1", email: "mira@example.com", name: "Mira Novak", hd: "example.com" },
  ben: { sub: "google-3", email: "ben@example.com", name: "Ben Ruiz", hd: "example.com" },
  other: { sub: "google-2", email: "ann@other.example", hd: "other.example" },
  otherVisitor: { sub: "google-4", email: "vic@other.example", hd: "other.example" },
}

let google: SimulatedGoogle
let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let app: Application
let accounts: Members
let miraId: string
const logged: unknown[] = []

const setActive = (isActive: boolean) => app.database.db.update(memberRows).set({ disabledAt: isActive ? null : new Date().toISOString() }).where(eq(memberRows.id, miraId))

async function start(changes: Partial<typeof config> = {}): Promise<Application> {
  const { publicOrigin, sessionSecret, ...signIn } = { ...config, ...changes }
  return compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
    {
      log: (event, fields) => void logged.push({ event, ...fields }),
      identity: { kind: "google", auth: { ...loaded, config: { publicOrigin, sessionSecret }, legacy: { ...loaded.legacy, signIn } }, issuer: { url: google.issuer, allowHttp: true } },
    },
  )
}

beforeAll(async () => {
  google = startSimulatedGoogle({ clientId: config.clientId, clientSecret: config.clientSecret, redirectUri: `${config.publicOrigin}/api/auth/google/callback`, people: PEOPLE })
  database = await createEmptyDatabase()
  app = await start()
  accounts = createStoredMembers(app.database, undefined, config.bootstrapAdminEmail)
  await browser().signIn({ as: "mira" })
  miraId = (await accounts.list())[0]!.id
})
afterAll(async () => {
  await app.close()
  await database.drop()
  google.stop()
})
beforeEach(async () => {
  await app.database.db.delete(memberSessions)
  await setActive(true)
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
  expect(session).toMatchObject({ authentication: "google", member: { id: miraId, name: "Mira Novak", role: "admin" } })
  const [row] = await storedSessions()
  expect(row!.expiresAt).toBe(session.expiresAt!)
  expect(Date.parse(row!.expiresAt) - Date.parse(row!.createdAt)).toBe(SESSION_LIFETIME_MS)
  expect(await app.readiness()).toMatchObject({ auth: { ready: true, problems: [] } })
  // Without HTTPS, which only localhost may do.
  expect(client.setCookies.find(cookie => cookie.startsWith(SESSION_COOKIE))).toMatch(/; Path=\/; HttpOnly; SameSite=Lax$/)

  const restarted = await start()
  const rekeyed = await start({ sessionSecret: "another-session-secret-of-32-characters" })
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

test("another allowed domain with the same database and secret ends every earlier session for good, and has an Admin of its own", async () => {
  const [mira, ben] = [browser(), browser()]
  await mira.signIn({ as: "mira" })
  await ben.signIn({ as: "ben" })
  const at = (of: Application, { cookies }: Browser) => {
    const same = browser(of)
    for (const [name, cookie] of cookies) same.cookies.set(name, cookie)
    return same
  }
  const sessionOf = async (client: Browser) => (await (await client.request("/api/session")).json()) as Session

  // A start with the same settings, now without the bootstrap address, because there is an Admin.
  const same = await start({ bootstrapAdminEmail: null })
  expect(await same.readiness()).toMatchObject({ auth: { ready: true } })
  expect([await statusOf(at(same, mira)), await statusOf(at(same, ben))]).toEqual([200, 200])
  await same.close()

  // The Admin of the earlier domain is none here, so the installation needs an address.
  const blocked = await start({ allowedDomain: "other.example", bootstrapAdminEmail: null })
  expect((await blocked.readiness()).auth).toEqual({ ready: false, problems: ["BOOTSTRAP_ADMIN_EMAIL is required while no active account of GOOGLE_ALLOWED_DOMAIN is an Admin"], state: "misconfigured" })
  expect(await statusOf(at(blocked, mira))).toBe(503)
  expect(await storedSessions()).toEqual([])
  expect(logged).toContainEqual(expect.objectContaining({ event: "sessions_ended", count: 2 }))
  await blocked.close()

  const moved = await start({ allowedDomain: "other.example", bootstrapAdminEmail: "ann@other.example" })
  expect((await moved.readiness()).auth.ready).toBe(true)
  // A session that a process with the earlier domain still starts now is worth nothing here either.
  const late = browser()
  await late.signIn({ as: "mira" })
  expect([await statusOf(at(moved, mira)), await statusOf(at(moved, late)), await storedSessions()]).toEqual([401, 401, []])
  expect(await at(moved, mira).signIn({ as: "mira" })).toContain("signInError=domain_not_allowed")
  const [visitor, ann] = [browser(moved), browser(moved)]
  await visitor.signIn({ as: "otherVisitor" })
  await ann.signIn({ as: "other" })
  expect([(await sessionOf(visitor)).member.role, (await sessionOf(ann)).member.role]).toEqual(["member", "admin"])
  // The earlier people stay with what they wrote.
  const { members } = (await (await ann.request("/api/members")).json()) as { members: { id: string; role: string }[] }
  expect(members.find(({ id }) => id === miraId)).toMatchObject({ role: "admin" })
  await moved.close()

  const back = await start({ bootstrapAdminEmail: null })
  expect((await back.readiness()).auth.ready).toBe(true)
  for (const client of [mira, ben, late, ann]) expect(await statusOf(at(back, client))).toBe(401)
  const again = browser(back)
  await again.signIn({ as: "mira" })
  expect((await sessionOf(again)).member).toMatchObject({ id: miraId, role: "admin" })
  await back.close()
  await app.database.db.delete(memberRows).where(like(memberRows.email, "%@other.example"))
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

const signedIn = memoryAudit().audit.settled({ actor: { kind: "server" }, action: "session.signed_in", target: null, outcome: "applied" })

test("no session for an account that does not exist or is disabled, and an expired row goes with the next sign-in", async () => {
  const store = createSessionStore(app.database)
  const session = { createdAt: "2026-01-01T00:00:00.000Z", expiresAt: "2026-01-02T00:00:00.000Z" }
  expect(await store.add({ id: "s-1", publicId: "p-1", memberId: "nobody", ...session }, signedIn)).toBe(false)
  expect(await store.add({ id: "s-2", publicId: "p-2", memberId: miraId, ...session }, signedIn)).toBe(true)
  expect(await store.find("s-2")).toEqual({ memberId: miraId, publicId: "p-2", expiresAt: session.expiresAt })
  await setActive(false)
  expect(await store.add({ id: "s-3", publicId: "p-3", memberId: miraId, ...session }, signedIn)).toBe(false)
  await setActive(true)
  await browser().signIn({ as: "mira" })
  expect((await storedSessions()).filter(({ id }) => id.startsWith("s-"))).toEqual([])
})

// What the accounts do when an Admin disables one, held open in between.
const disable = (hold: Promise<void>, started: () => void) =>
  app.database.transaction(async queries => {
    await queries.update(memberRows).set({ disabledAt: new Date().toISOString() }).where(eq(memberRows.id, miraId))
    started()
    await hold
    await queries.delete(memberSessions).where(eq(memberSessions.memberId, miraId))
  })

test("an Admin disables somebody, whose session ends and who cannot sign in until the account is enabled again", async () => {
  const [admin, member] = [browser(), browser()]
  await admin.signIn({ as: "mira" })
  await member.signIn({ as: "ben" })
  const { member: ben } = (await (await member.request("/api/session")).json()) as Session
  expect(ben).toMatchObject({ name: "Ben Ruiz", role: "member" })
  const change = async (isActive: boolean) => (await admin.request(`/api/members/${ben.id}`, { method: "PATCH", body: { isActive } })).status
  expect((await member.request(`/api/members/${miraId}`, { method: "PATCH", body: { isActive: false } })).status).toBe(403)
  expect([await change(false), await statusOf(member)]).toEqual([200, 401])
  expect((await storedSessions()).map(({ memberId }) => memberId)).toEqual([miraId])
  expect(await member.signIn({ as: "ben" })).toBe("http://localhost:3000/?signInError=account_disabled")
  expect([await change(true), await statusOf(member)]).toEqual([200, 401])
  await member.signIn({ as: "ben" })
  // The same account as before.
  expect(((await (await member.request("/api/session")).json()) as Session).member.id).toBe(ben.id)
})

test("a session that starts while its account is being disabled waits and is refused", async () => {
  const store = createSessionStore(app.database)
  const started = Promise.withResolvers<void>()
  const held = Promise.withResolvers<void>()
  const disabling = disable(held.promise, started.resolve)
  await started.promise
  let isDone = false
  const adding = store.add({ id: "late", publicId: "p-late", memberId: miraId, createdAt: "2026-01-01T00:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z" }, signedIn).finally(() => (isDone = true))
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

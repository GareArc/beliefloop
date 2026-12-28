// The own sessions and sign-ins of a member (#121), over HTTP on the composed application with PostgreSQL. SIMULATED:
// Google and the people, and older rows of the audit.
import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { type MemberSession, SESSION_COOKIE } from "@beliefloop/contracts/http"
import { type Application, compose } from "../../src/composition"
import { SESSION_LIFETIME_MS } from "../../src/modules/sessions"
import { ControlledClock } from "../clock"
import { SIMULATED_IDENTITY } from "../identity"
import { createInstallation, errorOf, type Google, type Installation, setUp, startGoogle, Visitor } from "./sign-in-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"

setDefaultTimeout(60_000)

const SESSIONS = "/api/me/sessions"
const OTHERS = `${SESSIONS}/end-others`
const SIGN_INS = "/api/me/sign-ins"

const clock = new ControlledClock()
let google: Google
let installation: Installation
let app: Application
let other: Application
beforeAll(async () => {
  google = startGoogle()
  installation = await createInstallation(google)
  app = await installation.start({ clock })
  await setUp(app)
  // Another process of the same server.
  other = await installation.start({ clock })
})
afterAll(async () => {
  await installation.drop()
  google.stop()
})
beforeEach(async () => {
  const { db } = app.database
  await db.execute(sql`delete from member_sessions`)
  await db.execute(sql`delete from audit_events`)
})

async function enter(as: string, at = app): Promise<Visitor> {
  const visitor = new Visitor(at)
  await visitor.go("signIn", as)
  // So that no two sessions begin at the same moment.
  clock.advance(1_000)
  return visitor
}
async function sessionsOf(visitor: Visitor, query = "") {
  const { status, body } = await visitor.call("GET", SESSIONS + query)
  expect(status).toBe(200)
  return body as { items: MemberSession[]; total: number }
}
const idOf = async (visitor: Visitor) => (await sessionsOf(visitor)).items.find(({ isCurrent }) => isCurrent)!.id
const isIn = async (visitor: Visitor) => (await visitor.who()) !== null
const tokenOf = (visitor: Visitor) => visitor.cookies.get(SESSION_COOKIE)!.value

test("a member sees the own sessions, the present one first and marked, and nobody else's", async () => {
  const [first, second, third, ben] = [await enter("mira"), await enter("mira"), await enter("mira", other), await enter("ben")]
  const { items, total } = await sessionsOf(first)
  expect(total).toBe(3)
  expect(items.map(({ id }) => id)).toEqual([await idOf(first), await idOf(third), await idOf(second)])
  expect(items.map(({ isCurrent }) => isCurrent)).toEqual([true, false, false])
  for (const { startedAt, expiresAt } of items) expect(Date.parse(expiresAt) - Date.parse(startedAt)).toBe(SESSION_LIFETIME_MS)
  // Pages of the same order.
  const pages = await Promise.all([0, 1, 2, 3].map(offset => sessionsOf(first, `?limit=1&offset=${offset}`)))
  expect(pages.flatMap(({ items }) => items)).toEqual(items)
  expect((await sessionsOf(ben)).items).toEqual([expect.objectContaining({ id: await idOf(ben), isCurrent: true })])
  expect((await sessionsOf(ben)).total).toBe(1)
})

test("an ended session is refused at the next request, also at another process, and the others go on", async () => {
  const [phone, laptop] = [await enter("mira"), await enter("mira")]
  const id = await idOf(phone)
  expect(await laptop.call("DELETE", `${SESSIONS}/${id}`)).toEqual({ status: 200, body: { ended: id } })
  expect([await isIn(phone), await isIn(phone.moveTo(other)), await isIn(laptop), await isIn(laptop.moveTo(other))]).toEqual([false, false, true, true])
  expect((await sessionsOf(laptop)).total).toBe(1)
})

test("ending the present session signs out", async () => {
  const phone = await enter("mira")
  expect((await phone.call("DELETE", `${SESSIONS}/${await idOf(phone)}`)).status).toBe(200)
  expect(errorOf(await phone.call("GET", SESSIONS))).toEqual([401, "unauthenticated"])
})

test("ending it again answers the same while a sign-in names it, and otherwise there is no such session", async () => {
  const [phone, laptop, ben] = [await enter("mira"), await enter("mira"), await enter("ben")]
  const [known, unrecorded, mine, bens] = [await idOf(phone), await idOf(await enter("mira")), await idOf(laptop), await idOf(ben)]
  // As if it had begun before sign-ins were recorded.
  await app.database.db.execute(sql`delete from audit_events where details ->> 'sessionId' = ${unrecorded}`)
  const end = (id: string) => laptop.call("DELETE", `${SESSIONS}/${id}`)
  for (let times = 0; times < 3; times++) expect(await end(known)).toEqual({ status: 200, body: { ended: known } })
  expect((await end(unrecorded)).status).toBe(200)
  expect(errorOf(await end(unrecorded))).toEqual([404, "not_found"])

  // One of somebody else is as unknown as one that never was, also for an Admin, and it goes on.
  const never = await end("never")
  expect(errorOf(never)).toEqual([404, "not_found"])
  expect(await end(bens)).toEqual(never)
  expect(await isIn(ben)).toBe(true)
  expect(await idOf(laptop)).toBe(mine)
})

test("ending the others keeps the caller, can be repeated and leaves other members alone", async () => {
  const [phone, laptop, tablet, ben] = [await enter("mira"), await enter("mira"), await enter("mira", other), await enter("ben")]
  expect((await laptop.call("POST", OTHERS)).body).toEqual({ ended: 2 })
  expect((await laptop.call("POST", OTHERS)).body).toEqual({ ended: 0 })
  expect(await Promise.all([phone, laptop, tablet, ben].map(isIn))).toEqual([false, true, false, true])
  // A request that was sent before and arrives late changes nothing either.
  expect(errorOf(await phone.call("POST", OTHERS))).toEqual([401, "unauthenticated"])
  expect(await isIn(laptop)).toBe(true)
})

test("an expired session is neither listed nor counted as ended", async () => {
  const old = await enter("mira")
  clock.advance(SESSION_LIFETIME_MS - 60_000)
  const { db } = app.database
  const present = await enter("mira")
  clock.advance(120_000)
  expect((await db.execute(sql`select id from member_sessions`)).length).toBe(2)
  expect((await sessionsOf(present)).total).toBe(1)
  expect((await present.call("POST", OTHERS)).body).toEqual({ ended: 0 })
  expect([await isIn(old), await isIn(present)]).toEqual([false, true])
})

test("a disabled account cannot go on, at any process, and finds no session when it is enabled again", async () => {
  const [mira, ben, benToo] = [await enter("mira"), await enter("ben"), await enter("ben", other)]
  const { id } = (await ben.who())!
  const setActive = async (isActive: boolean) => expect((await mira.call("PATCH", `/api/members/${id}`, { isActive })).status).toBe(200)
  await setActive(false)
  for (const visitor of [ben, benToo]) {
    for (const [method, path] of [["GET", SESSIONS], ["GET", SIGN_INS], ["POST", OTHERS], ["GET", "/api/me/preferences"], ["GET", "/api/discovery"]] as const) {
      expect([path, ...errorOf(await visitor.call(method, path))]).toEqual([path, 401, "unauthenticated"])
    }
  }
  await setActive(true)
  expect([await isIn(ben), await isIn(benToo)]).toEqual([false, false])
  expect((await sessionsOf(await enter("ben"))).total).toBe(1)
})

test("the ID of a session opens nothing, and no answer holds a cookie, a token or its hash", async () => {
  const [mira, ben] = [await enter("mira"), await enter("ben")]
  const { id: miraId } = (await mira.who())!
  const id = await idOf(mira)
  await signedIn(miraId, { sessionId: id })
  const thief = new Visitor(app)
  thief.cookies.set(SESSION_COOKIE, { value: id, path: "/" })
  expect(await isIn(thief)).toBe(false)

  const rows = await app.database.db.execute<{ id: string; public_id: string }>(sql`select id, public_id from member_sessions`)
  expect(rows.map(({ public_id }) => public_id)).toContain(id)
  const secrets = [...rows.map(({ id }) => id), tokenOf(mira), tokenOf(ben)]
  const answers = await Promise.all([SESSIONS, SIGN_INS, "/api/session", "/api/me"].map(async path => JSON.stringify((await mira.call("GET", path)).body)))
  const text = answers.join("\n") + JSON.stringify(installation.logged)
  for (const secret of secrets) expect(text).not.toContain(secret)
  expect(text).not.toContain(await idOf(ben))
  // Another token for the same member gives another ID that has nothing in common with it.
  expect(await idOf(await enter("mira"))).not.toBe(id)
})

// As the audit writes a sign-in.
async function signedIn(memberId: string, { sessionId, outcome = "applied", reason = null, at = clock.now().toISOString() }: { sessionId?: string; outcome?: string; reason?: string | null; at?: string } = {}) {
  const details = JSON.stringify(sessionId === undefined ? {} : { sessionId })
  await app.database.db.execute(sql`insert into audit_events (at, member_id, actor_kind, action, target_kind, target_id, outcome, reason, details) values (${at}::timestamptz, ${outcome === "applied" ? memberId : null}, ${outcome === "applied" ? "member" : "unknown"}, 'session.signed_in', 'member', ${memberId}, ${outcome}, ${reason}, ${details}::text::jsonb)`)
}

test("the sign-ins are the own ones, the last first, with those that were refused", async () => {
  const [mira, ben] = [await enter("mira"), await enter("ben")]
  const [miraId, benId] = [(await mira.who())!.id, (await ben.who())!.id]
  const present = { at: (await sessionsOf(ben)).items[0]!.startedAt, outcome: "applied", reason: null, sessionId: await idOf(ben) }
  expect((await ben.call("GET", SIGN_INS)).body).toEqual({ items: [present], total: 1, limit: 50, offset: 0 })
  const at = (day: number) => `2026-12-0${day}T10:00:00.000Z`
  await signedIn(benId, { at: at(1), sessionId: "ended-long-ago" })
  await signedIn(benId, { at: at(2), outcome: "refused", reason: "account_disabled" })
  await signedIn(benId, { at: at(3), outcome: "refused", reason: "a code that this version does not know" })
  // Two at the same moment stay in the order in which they were recorded.
  await signedIn(benId, { at: at(3), sessionId: "ended-too" })
  await signedIn(miraId, { at: at(4), sessionId: "of-mira" })
  // Not a sign-in, although it is about the same member.
  await app.database.db.execute(sql`insert into audit_events (at, member_id, actor_kind, action, target_kind, target_id, outcome, details) values (${at(5)}::timestamptz, ${miraId}, 'member', 'member.role_changed', 'member', ${benId}, 'applied', '{}')`)

  const { body } = await ben.call("GET", SIGN_INS)
  expect(body).toEqual({
    items: [
      { at: at(3), outcome: "applied", reason: null, sessionId: "ended-too" },
      { at: at(3), outcome: "refused", reason: null, sessionId: null },
      { at: at(2), outcome: "refused", reason: "account_disabled", sessionId: null },
      { at: at(1), outcome: "applied", reason: null, sessionId: "ended-long-ago" },
      present,
    ],
    total: 5,
    limit: 50,
    offset: 0,
  })
  expect((await ben.call("GET", `${SIGN_INS}?limit=2&offset=1`)).body).toEqual({ items: body.items.slice(1, 3), total: 5, limit: 2, offset: 1 })
  expect((await ben.call("GET", `${SIGN_INS}?limit=500`)).status).toBe(400)
  // Mira is an Admin and sees only the own ones.
  expect((await mira.call("GET", SIGN_INS)).body).toMatchObject({ total: 2, items: [{ sessionId: "of-mira" }, { sessionId: await idOf(mira) }] })
})

test("simulated members have no session, and nothing pretends that one ended", async () => {
  const { url, drop } = await createEmptyDatabase()
  const simulated = await compose({ databaseUrl: url, memoryDatabaseUrl: memoryUrlOf(url), host: "127.0.0.1", port: 0 }, { identity: SIMULATED_IDENTITY, log: () => {} })
  const visitor = new Visitor(simulated)
  try {
    for (const path of [SESSIONS, SIGN_INS]) expect(await visitor.call("GET", path)).toEqual({ status: 200, body: { items: [], total: 0, limit: 50, offset: 0 } })
    for (const [method, path] of [["DELETE", `${SESSIONS}/any`], ["POST", OTHERS]] as const) expect(errorOf(await visitor.call(method, path))).toEqual([422, "unsupported"])
  } finally {
    await simulated.close()
    await drop()
  }
})

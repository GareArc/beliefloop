// How an Admin replaces the client at Google and the domain, while people use the server.
import { afterAll, afterEach, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { eq } from "drizzle-orm"
import type { Application } from "../../src/composition"
import { members as memberRows, memberSessions } from "../../src/infrastructure/postgres/schema/members"
import { REPLACEMENT_LIFETIME_MS } from "../../src/modules/sign-in"
import { ControlledClock } from "../clock"
import { CLIENT, createInstallation, errorOf, type Google, type Installation, NEXT, ORIGIN, replaceBy, setUp, startGoogle, Visitor } from "./sign-in-support"

setDefaultTimeout(30_000)

const PREPARED = "/api/settings/sign-in/prepared"
const next = { expectedVersion: 1, clientId: NEXT.clientId, clientSecret: replaceBy(NEXT.clientSecret), allowedDomain: "example.com" }

let google: Google
let installation: Installation
let app: Application
let mira: Visitor
beforeAll(() => {
  google = startGoogle()
})
afterAll(() => google.stop())
beforeEach(async () => {
  installation = await createInstallation(google)
  app = await installation.start()
  mira = await setUp(app)
})
afterEach(async () => {
  google.misbehave(null)
  google.register(CLIENT.clientId, CLIENT.clientSecret)
  google.register(NEXT.clientId, NEXT.clientSecret)
  await installation.drop()
})

const settingsOf = async (visitor: Visitor) => (await visitor.call("GET", "/api/settings/sign-in")).body
async function memberOf(name: "ben" | "heir" | "ann"): Promise<Visitor> {
  const visitor = new Visitor(app)
  await visitor.signIn({ as: name })
  return visitor
}

test("another client is in use once the same Admin came back with it, without a restart and without ending a session", async () => {
  const ben = await memberOf("ben")
  const present = await settingsOf(mira)
  expect(present).toMatchObject({ version: 1, clientId: CLIENT.clientId, allowedDomain: "example.com", clientSecret: { isSet: true, isReadable: true }, callbackUrl: `${ORIGIN}/api/auth/google/callback`, canBeChanged: true, prepared: null })

  const checked = await mira.call("PUT", PREPARED, { ...next, validateOnly: true })
  expect(checked).toMatchObject({ status: 200, body: { prepared: { clientId: NEXT.clientId } } })
  expect(await settingsOf(mira)).toEqual(present)

  const { body } = await mira.call("PUT", PREPARED, next)
  expect(body).toMatchObject({ version: 1, clientId: CLIENT.clientId, prepared: { clientId: NEXT.clientId, allowedDomain: "example.com", baseVersion: 1 } })
  expect(await settingsOf(mira)).toEqual(body)
  // Everybody still signs in with the present one.
  const leaving = await new Visitor(app).start()
  expect(leaving.searchParams.get("client_id")).toBe(CLIENT.clientId)
  for (const subject of ["active", "prepared"]) expect((await mira.call("POST", "/api/settings/sign-in/test", { subject })).body).toMatchObject({ outcome: "accepted" })

  const under = new Visitor(app)
  const callback = await under.leave("signIn", "ben")
  expect(await mira.go("activateSignInSettings", "mira", "/settings")).toBe(`${ORIGIN}/settings`)
  expect(await settingsOf(mira)).toMatchObject({ version: 2, origin: "stored", clientId: NEXT.clientId, prepared: null })
  expect([await mira.who(), await ben.who()]).toMatchObject([{ role: "admin" }, { role: "member" }])
  // Who began with the earlier client starts again, and the two are never mixed.
  expect(await under.finish(callback)).toBe(`${ORIGIN}/?signInError=expired`)
  expect((await under.start()).searchParams.get("client_id")).toBe(NEXT.clientId)
  expect(await under.signIn({ as: "ben" })).toBe(`${ORIGIN}/`)
  expect((await mira.call("GET", "/api/settings/changes")).body.items[0]).toMatchObject({ area: "sign_in", action: "activated", version: 2, actor: { kind: "member" } })
})

test("whatever fails, the present sign-in goes on", async () => {
  await memberOf("ben")
  await mira.call("PUT", PREPARED, { ...next, clientSecret: replaceBy("wrong-secret") })
  expect((await mira.call("POST", "/api/settings/sign-in/test", { subject: "prepared" })).body).toMatchObject({ outcome: "refused", unproven: expect.arrayContaining(["client_accepted"]) })
  expect(await mira.go("activateSignInSettings", "mira")).toBe(`${ORIGIN}/?signInError=failed`)

  // The kept secret belongs to what is prepared. Another account of the domain, also one with the address of the Admin.
  await mira.call("PUT", PREPARED, next)
  expect((await mira.call("PUT", PREPARED, { ...next, clientSecret: undefined })).status).toBe(200)
  expect(await mira.go("activateSignInSettings", "ben")).toBe(`${ORIGIN}/?signInError=wrong_account`)
  expect(await mira.go("activateSignInSettings", "heir")).toBe(`${ORIGIN}/?signInError=wrong_account`)
  expect(await mira.go("activateSignInSettings", "unverified")).toBe(`${ORIGIN}/?signInError=email_not_verified`)
  // A domain that does not have the Admin would lock everybody out.
  await mira.call("PUT", PREPARED, { ...next, allowedDomain: "other.example" })
  expect(await mira.go("activateSignInSettings", "mira")).toBe(`${ORIGIN}/?signInError=domain_not_allowed`)

  // Prepared again while the browser was at Google, and discarded while it was there.
  const replaced = await mira.leave("activateSignInSettings", "movedMira")
  await mira.call("PUT", PREPARED, next)
  expect(await mira.finish(replaced)).toBe(`${ORIGIN}/?signInError=expired`)
  const discarded = await mira.leave("activateSignInSettings", "mira")
  expect((await mira.call("POST", `${PREPARED}/discard`)).body).toMatchObject({ version: 1, prepared: null })
  expect(await mira.finish(discarded)).toBe(`${ORIGIN}/?signInError=expired`)
  expect((await mira.request("/api/auth/google/activation")).status).toBe(409)
  expect(errorOf(await mira.call("POST", "/api/settings/sign-in/test", { subject: "prepared" }))).toEqual([409, "conflict"])

  expect(await settingsOf(mira)).toMatchObject({ version: 1, clientId: CLIENT.clientId })
  expect(await mira.who()).toMatchObject({ role: "admin" })
  expect(await new Visitor(app).signIn({ as: "ben" })).toBe(`${ORIGIN}/`)
})

test("another domain ends the sessions outside of it at once and keeps the accounts", async () => {
  const ben = await memberOf("ben")
  const before = await mira.who()
  await mira.call("PUT", PREPARED, { ...next, clientId: CLIENT.clientId, clientSecret: undefined, allowedDomain: "other.example" })
  const under = new Visitor(app)
  const callback = await under.leave("signIn", "ben")
  // The same Google account, which moved with the company.
  expect(await mira.go("activateSignInSettings", "movedMira")).toBe(`${ORIGIN}/`)
  expect(await mira.who()).toMatchObject({ id: before!.id, email: "mira@other.example", role: "admin" })
  expect([await ben.who(), await under.finish(callback)]).toEqual([null, `${ORIGIN}/?signInError=expired`])
  expect(await app.database.db.select().from(memberSessions)).toHaveLength(1)
  expect(await app.database.db.select().from(memberRows)).toHaveLength(2)
  expect(await new Visitor(app).signIn({ as: "ben" })).toBe(`${ORIGIN}/?signInError=domain_not_allowed`)
  expect(await new Visitor(app).signIn({ as: "ann" })).toBe(`${ORIGIN}/`)
  expect(installation.logged.filter(({ event }) => event === "sessions_ended")).toMatchObject([{ count: 1 }])
})

test("only an Admin prepares, only the one who prepared activates, and only on the version that they saw", async () => {
  const [ben, stranger] = [await memberOf("ben"), new Visitor(app)]
  for (const [visitor, status] of [[ben, 403], [stranger, 401]] as const) {
    const answers = await Promise.all([visitor.call("GET", "/api/settings/sign-in"), visitor.call("PUT", PREPARED, next), visitor.call("POST", "/api/settings/sign-in/test", { subject: "active" }), visitor.call("POST", `${PREPARED}/discard`), visitor.request("/api/auth/google/activation")])
    expect(answers.map(answer => answer.status)).toEqual([status, status, status, status, status])
  }
  expect(errorOf(await mira.call("PUT", PREPARED, { ...next, expectedVersion: 0 }))).toEqual([409, "conflict"])
  expect(errorOf(await mira.call("PUT", PREPARED, { ...next, clientSecret: undefined }))).toEqual([400, "invalid_input"])
  expect(errorOf(await mira.call("PUT", PREPARED, { ...next, allowedDomain: "example.com, other.example" }))).toEqual([400, "invalid_input"])

  await mira.call("PUT", PREPARED, next)
  const { id } = (await ben.who())!
  await app.database.db.update(memberRows).set({ role: "admin" }).where(eq(memberRows.id, id))
  expect((await ben.request("/api/auth/google/activation")).status).toBe(403)
  // Who loses the role meanwhile cannot finish.
  const callback = await mira.leave("activateSignInSettings", "mira")
  await app.database.db.update(memberRows).set({ role: "member" }).where(eq(memberRows.id, (await mira.who())!.id))
  expect(await mira.finish(callback)).toBe(`${ORIGIN}/?signInError=wrong_account`)
  expect(await settingsOf(ben)).toMatchObject({ version: 1 })
})

test("of two activations at once one wins, and a recovery in between makes the prepared one stale", async () => {
  await mira.call("PUT", PREPARED, next)
  const tabs = await Promise.all(
    Array.from({ length: 3 }, async () => {
      const tab = new Visitor(app)
      for (const [name, value] of mira.cookies) tab.cookies.set(name, value)
      return { tab, callback: await tab.leave("activateSignInSettings", "mira") }
    }),
  )
  const ends = await Promise.all(tabs.map(({ tab, callback }) => tab.finish(callback)))
  expect(ends.toSorted()).toEqual([`${ORIGIN}/`, `${ORIGIN}/?signInError=expired`, `${ORIGIN}/?signInError=expired`])

  const admin = tabs[ends.indexOf(`${ORIGIN}/`)]!.tab
  await admin.call("PUT", PREPARED, { expectedVersion: 2, clientId: CLIENT.clientId, clientSecret: replaceBy(CLIENT.clientSecret), allowedDomain: "example.com" })
  const callback = await admin.leave("activateSignInSettings", "mira")
  const recovering = new Visitor(app)
  await recovering.redeem((await app.identity.issueSetupCode({ isRecovery: true })).code)
  await recovering.step("saveSetupSignIn", { clientId: NEXT.clientId, allowedDomain: "example.com", adminEmail: "ben@example.com" })
  expect(await recovering.go("startSetupSignIn", "ben")).toBe(`${ORIGIN}/`)
  expect(await admin.finish(callback)).toBe(`${ORIGIN}/?signInError=expired`)
  expect(await settingsOf(recovering)).toMatchObject({ version: 3, clientId: NEXT.clientId })
})

test("a prepared change survives a restart and ends after a day", async () => {
  await mira.call("PUT", PREPARED, next)
  app = await installation.restart(app)
  expect(await settingsOf(mira.moveTo(app))).toMatchObject({ prepared: { clientId: NEXT.clientId } })
  const clock = new ControlledClock(Date.now() + REPLACEMENT_LIFETIME_MS)
  app = await installation.restart(app, { clock })
  expect(await settingsOf(mira.moveTo(app))).toMatchObject({ prepared: null })
})

// The first setup, the recovery and the upgrade of an installation that held its sign-in in the environment.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { eq } from "drizzle-orm"
import { SETUP_COOKIE } from "../../contracts/http"
import { memberSessions, members as memberRows, signInChanges } from "../../src/infrastructure/postgres/schema/members"
import { settings as settingsRows, settingsChanges } from "../../src/infrastructure/postgres/schema/settings"
import type { Application, Readiness } from "../../src/composition"
import { CODE_LIFETIME_MS, defineSignInSettings, SETUP_LIFETIME_MS } from "../../src/modules/sign-in"
import { ControlledClock } from "../clock"
import { CLIENT, createInstallation, errorOf, type Google, type Installation, KEY, LEGACY, NEXT, ORIGIN, replaceBy, setUp, STAGED, startGoogle, Visitor } from "./sign-in-support"

setDefaultTimeout(30_000)

let google: Google
let installation: Installation
beforeAll(() => {
  google = startGoogle()
})
afterAll(() => google.stop())
beforeEach(async () => {
  installation = await createInstallation(google)
})
afterEach(async () => {
  google.misbehave(null)
  google.register(CLIENT.clientId, CLIENT.clientSecret)
  await installation.drop()
})

// A copy, because a matcher of Bun writes itself into the object that it looks at.
const authOf = async (app: Application): Promise<Readiness["auth"]> => structuredClone((await app.readiness()).auth)
// Other areas can take over what the environment of the test run holds.
const signInRows = (db: Application["database"]["db"]) => db.select().from(settingsRows).where(eq(settingsRows.area, "sign_in"))
const eventsOf = (event: string) => installation.logged.filter(entry => entry.event === event)
const SETUP_REQUIRED: Readiness["auth"] = { ready: true, problems: [], state: "setup_required" }
const CONFIGURED: Readiness["auth"] = { ready: true, problems: [], state: "configured" }

describe("the first setup", () => {
  test("a code from the command line, a client, a test and a sign-in at Google make the first Admin, without a restart", async () => {
    const app = await installation.start()
    expect(await app.readiness()).toMatchObject({ ready: true, auth: SETUP_REQUIRED })
    const mira = new Visitor(app)
    const waiting = { authentication: "google", initialized: false, codeRedeemed: false, callbackUrl: `${ORIGIN}/api/auth/google/callback`, problems: [] }
    expect(await mira.status()).toEqual(waiting as never)
    // Nothing is open meanwhile, also not with the header of a simulated member.
    for (const path of ["/api/session", "/api/findings", "/api/settings/sign-in"]) expect([path, (await mira.request(path, { headers: { "X-Member-Id": "alex" } })).status]).toEqual([path, 401])
    expect((await mira.request("/api/auth/google/login?returnTo=%2Ffindings")).headers.get("Location")).toBe(`${ORIGIN}/findings?signInError=setup_required`)

    const { code, address } = await app.identity.issueSetupCode({ isRecovery: false })
    expect(address).toBe(`${ORIGIN}/setup`)
    expect(await mira.redeem(` ${code} `)).toMatchObject({ purpose: "bootstrap", signIn: null })
    expect(mira.setCookies.at(-1)).toMatch(/^beliefloop_setup=[\w-]{43}; Max-Age=5[34]\d\d; Path=\/api\/auth\/setup; HttpOnly; SameSite=Lax$/)
    expect(await mira.status()).toEqual({ ...waiting, codeRedeemed: true } as never)
    expect(errorOf(await mira.call("POST", "/api/auth/setup/sign-in/test"))).toEqual([409, "conflict"])
    expect(errorOf(await mira.call("PUT", "/api/auth/setup/sign-in", { ...STAGED, clientSecret: undefined }))).toEqual([400, "invalid_input"])
    expect(errorOf(await mira.call("PUT", "/api/auth/setup/sign-in", { ...STAGED, adminEmail: "ann@other.example" }))).toEqual([400, "invalid_input"])

    // A wrong secret, then the right one.
    await mira.step("saveSetupSignIn", { ...STAGED, clientSecret: replaceBy("wrong-secret") })
    expect(await mira.step("testSetupSignIn")).toMatchObject({ outcome: "refused", proven: ["provider_reachable"] })
    expect(await mira.go("startSetupSignIn", "mira")).toBe(`${ORIGIN}/?signInError=failed`)
    const signIn = { clientId: CLIENT.clientId, allowedDomain: "example.com", adminEmail: "mira@example.com" }
    expect(await mira.step("saveSetupSignIn", { ...STAGED, allowedDomain: " Example.COM " })).toMatchObject({ signIn })
    expect(await mira.step("getSetupSignIn")).toMatchObject({ signIn })
    expect(await mira.step("testSetupSignIn")).toMatchObject({ outcome: "accepted", proven: ["provider_reachable", "client_accepted"], unproven: ["redirect_uri", "consent_screen", "allowed_domain"] })
    expect(await authOf(app)).toEqual(SETUP_REQUIRED)
    expect(await app.database.db.select().from(memberRows)).toEqual([])

    expect(await mira.go("startSetupSignIn", "mira", "/findings?q=a")).toBe(`${ORIGIN}/findings?q=a`)
    expect(await mira.who()).toMatchObject({ name: "Mira Novak", email: "mira@example.com", role: "admin" })
    expect(mira.cookies.has(SETUP_COOKIE)).toBe(false)
    expect([await authOf(app), await mira.status()]).toEqual([CONFIGURED, { ...waiting, initialized: true }] as never)
    expect(await mira.call("GET", "/api/settings/changes?area=sign_in")).toMatchObject({ body: { items: [{ area: "sign_in", action: "activated", outcome: "applied", version: 1, actor: { kind: "operator" }, keys: ["allowedDomain", "clientId", "clientSecret"] }] } })

    // Everybody else of the domain signs in as a member.
    const ben = new Visitor(app)
    expect(await ben.signIn({ as: "ben" })).toBe(`${ORIGIN}/`)
    expect(await ben.who()).toMatchObject({ role: "member" })

    // And nothing over HTTP starts it again.
    await expect(app.identity.issueSetupCode({ isRecovery: false })).rejects.toThrow("is set up already")
    expect(errorOf(await ben.call("POST", "/api/auth/setup/code", { code }))).toEqual([403, "forbidden"])
    expect((await ben.request("/api/auth/setup/google")).status).toBe(401)
  })

  test("a code works once, for half an hour, and only the last one", async () => {
    const clock = new ControlledClock(Date.now())
    const app = await installation.start({ clock })
    const codeOf = async () => (await app.identity.issueSetupCode({ isRecovery: false })).code
    const refusalOf = async (code: string) => errorOf(await new Visitor(app).call("POST", "/api/auth/setup/code", { code }))
    const FORBIDDEN = [403, "forbidden"]

    const [replaced, late] = [await codeOf(), await codeOf()]
    expect([await refusalOf(replaced), await refusalOf("guess"), await refusalOf("")]).toEqual([FORBIDDEN, FORBIDDEN, [400, "invalid_input"]])
    clock.advance(CODE_LIFETIME_MS)
    expect(await refusalOf(late)).toEqual(FORBIDDEN)

    const code = await codeOf()
    const rivals = Array.from({ length: 6 }, () => new Visitor(app))
    const answers = await Promise.all(rivals.map(rival => rival.call("POST", "/api/auth/setup/code", { code })))
    expect(answers.map(({ status }) => status).toSorted()).toEqual([200, 403, 403, 403, 403, 403])
    const winner = rivals[answers.findIndex(({ status }) => status === 200)]!
    await winner.step("saveSetupSignIn", STAGED)
    // A later code takes the setup away from whoever has it, also on their way back from Google.
    const callback = await winner.leave("startSetupSignIn", "mira")
    const later = await codeOf()
    expect(errorOf(await winner.call("GET", "/api/auth/setup/sign-in"))).toEqual([401, "unauthenticated"])
    expect(await winner.finish(callback)).toBe(`${ORIGIN}/?signInError=expired`)

    const slow = new Visitor(app)
    await slow.redeem(later)
    clock.advance(SETUP_LIFETIME_MS)
    expect(errorOf(await slow.call("PUT", "/api/auth/setup/sign-in", STAGED))).toEqual([401, "unauthenticated"])
    expect([await app.database.db.select().from(memberRows), await signInRows(app.database.db)]).toEqual([[], []])
  })

  test("many wrong codes are slowed down, and a right one works a minute later", async () => {
    const clock = new ControlledClock(Date.now())
    const app = await installation.start({ clock })
    const { code } = await app.identity.issueSetupCode({ isRecovery: false })
    const visitor = new Visitor(app)
    const statuses = []
    for (let guess = 0; guess < 22; guess++) statuses.push((await visitor.call("POST", "/api/auth/setup/code", { code: `guess-${guess}` })).status)
    expect(statuses).toEqual([...Array.from({ length: 20 }, () => 403), 503, 503])
    expect(errorOf(await visitor.call("POST", "/api/auth/setup/code", { code }))).toEqual([503, "unavailable"])
    clock.advance(60_000)
    expect(await visitor.redeem(code)).toMatchObject({ purpose: "bootstrap" })
  })

  test("only the staged address, verified and of the staged domain, finishes it, and a refusal leaves it open", async () => {
    const app = await installation.start()
    const visitor = new Visitor(app)
    await visitor.redeem((await app.identity.issueSetupCode({ isRecovery: false })).code)
    await visitor.step("saveSetupSignIn", STAGED)
    for (const [as, error] of [["ben", "wrong_account"], ["ann", "domain_not_allowed"], ["private", "domain_not_allowed"], ["unverified", "email_not_verified"]] as const) {
      expect([as, await visitor.go("startSetupSignIn", as, "/setup")]).toEqual([as, `${ORIGIN}/setup?signInError=${error}`])
    }
    google.misbehave({ forged: true })
    expect(await visitor.go("startSetupSignIn", "mira")).toBe(`${ORIGIN}/?signInError=failed`)
    google.misbehave(null)
    // What a sign-in began with has to be what it ends with.
    const callback = await visitor.leave("startSetupSignIn", "mira")
    await visitor.step("saveSetupSignIn", { ...STAGED, clientSecret: undefined })
    expect(await visitor.finish(callback)).toBe(`${ORIGIN}/?signInError=expired`)
    const { db } = app.database
    expect([await db.select().from(memberRows), await signInRows(db), await db.select().from(memberSessions)]).toEqual([[], [], []])
    expect(await visitor.status()).toMatchObject({ initialized: false, codeRedeemed: true })
    expect(await visitor.go("startSetupSignIn", "mira")).toBe(`${ORIGIN}/`)
    expect(await visitor.who()).toMatchObject({ role: "admin" })
  })

  test("of several activations at once, in two processes, one wins and leaves one Admin", async () => {
    const [one, other] = [await installation.start(), await installation.start()]
    const visitor = new Visitor(one)
    await visitor.redeem((await one.identity.issueSetupCode({ isRecovery: false })).code)
    await visitor.step("saveSetupSignIn", STAGED)
    const claim = visitor.cookies.get(SETUP_COOKIE)!
    const tabs = await Promise.all(
      [one, other, one, other].map(async app => {
        const tab = new Visitor(app)
        tab.cookies.set(SETUP_COOKIE, claim)
        return { tab, callback: await tab.leave("startSetupSignIn", "mira") }
      }),
    )
    const ends = await Promise.all(tabs.map(({ tab, callback }) => tab.finish(callback)))
    expect(ends.toSorted()).toEqual([`${ORIGIN}/`, ...Array.from({ length: 3 }, () => `${ORIGIN}/?signInError=expired`)])
    const { db } = other.database
    expect(await db.select().from(memberRows)).toMatchObject([{ role: "admin" }])
    expect(await signInRows(db)).toMatchObject([{ version: 1 }])
    expect(await db.select().from(memberSessions)).toHaveLength(1)
  })

  test("a restart in the middle loses nothing, and one afterwards needs no variable of Google", async () => {
    let app = await installation.start()
    const mira = new Visitor(app)
    await mira.redeem((await app.identity.issueSetupCode({ isRecovery: false })).code)
    await mira.step("saveSetupSignIn", STAGED)
    const callback = await mira.leave("startSetupSignIn", "mira")
    app = await installation.restart(app)
    expect(await mira.moveTo(app).status()).toMatchObject({ initialized: false, codeRedeemed: true })
    expect(await mira.finish(callback)).toBe(`${ORIGIN}/`)
    app = await installation.restart(app)
    expect([await authOf(app), await mira.moveTo(app).who()]).toMatchObject([CONFIGURED, { role: "admin" }])
    expect(await new Visitor(app).signIn({ as: "ben" })).toBe(`${ORIGIN}/`)
  })

  test("without a key nothing can be stored, and the server says so before anybody starts", async () => {
    const app = await installation.start({ key: null })
    const auth = await authOf(app)
    expect([(await app.readiness()).ready, auth.ready, auth.state]).toEqual([false, false, "misconfigured"])
    expect(auth.problems.join()).toMatch(/^SETTINGS_ENCRYPTION_KEY is required/)
    const visitor = new Visitor(app)
    expect(await visitor.status()).toMatchObject({ initialized: false, callbackUrl: null, problems: auth.problems })
    expect((await visitor.call("GET", "/api/session")).status).toBe(503)
    await expect(app.identity.issueSetupCode({ isRecovery: false })).rejects.toThrow("SETTINGS_ENCRYPTION_KEY")
  })

  test("a request from a page of another origin cannot redeem or stage", async () => {
    const app = await installation.start()
    const headers = { "Content-Type": "application/json", Origin: "https://evil.example" }
    for (const [method, path] of [["POST", "/api/auth/setup/code"], ["PUT", "/api/auth/setup/sign-in"]] as const) {
      expect((await app.api.request(path, { method, headers, body: "{}" })).status).toBe(403)
    }
  })
})

describe("an installation whose sign-in stood in the environment", () => {
  test("goes on with its accounts and sessions, and never reads the environment again", async () => {
    // As it ran before: without a key.
    let app = await installation.start({ environment: LEGACY, key: null })
    const mira = new Visitor(app)
    await mira.signIn({ as: "mira" })
    const before = await mira.who()
    expect(before).toMatchObject({ role: "admin" })
    expect(await mira.call("GET", "/api/settings/sign-in")).toMatchObject({ status: 200, body: { version: 0, origin: "environment", canBeChanged: false, clientId: CLIENT.clientId } })
    expect(errorOf(await mira.call("PUT", "/api/settings/sign-in/prepared", { expectedVersion: 0, clientId: "x", allowedDomain: "example.com" }))).toEqual([503, "unavailable"])
    expect(eventsOf("settings_not_stored")).toHaveLength(1)
    await expect(app.identity.issueSetupCode({ isRecovery: true })).rejects.toThrow("SETTINGS_ENCRYPTION_KEY")

    app = await installation.restart(app, { environment: LEGACY })
    expect(await mira.moveTo(app).who()).toEqual(before)
    expect([await authOf(app), await mira.status()]).toMatchObject([CONFIGURED, { initialized: true }])
    expect(await mira.call("GET", "/api/settings/sign-in")).toMatchObject({ body: { version: 1, origin: "environment", canBeChanged: true, allowedDomain: "example.com" } })
    expect(eventsOf("environment_ignored")).toEqual([{ event: "environment_ignored", area: "sign_in", variables: Object.keys(LEGACY), note: expect.any(String) }])

    // Other values there change nothing, and none at all neither.
    app = await installation.restart(app, { environment: { ...LEGACY, GOOGLE_CLIENT_ID: "another", GOOGLE_ALLOWED_DOMAIN: "other.example", BOOTSTRAP_ADMIN_EMAIL: "ann@other.example" } })
    expect(await mira.moveTo(app).who()).toEqual(before)
    expect(await new Visitor(app).signIn({ as: "ann" })).toBe(`${ORIGIN}/?signInError=domain_not_allowed`)
    app = await installation.restart(app)
    expect(await mira.moveTo(app).who()).toEqual(before)
    expect(await new Visitor(app).signIn({ as: "ben" })).toBe(`${ORIGIN}/`)
  })

  test("takes the address of the first Admin over, which counts until there is one", async () => {
    const app = await installation.restart(await installation.start({ environment: LEGACY }))
    const [ben, mira, heir] = [new Visitor(app), new Visitor(app), new Visitor(app)]
    await ben.signIn({ as: "ben" })
    await mira.signIn({ as: "mira" })
    await heir.signIn({ as: "heir" })
    expect([await ben.who(), await mira.who(), await heir.who()].map(member => member?.role)).toEqual(["member", "admin", "member"])
  })

  test("an incomplete environment is named and not taken over, and a complete one is later", async () => {
    let app = await installation.start({ environment: { ...LEGACY, GOOGLE_ALLOWED_DOMAIN: "" } })
    expect(await authOf(app)).toEqual({ ready: false, problems: ["GOOGLE_ALLOWED_DOMAIN is required"], state: "misconfigured" })
    app = await installation.restart(app, { environment: { ...LEGACY, BOOTSTRAP_ADMIN_EMAIL: "" } })
    expect((await authOf(app)).problems).toEqual(["BOOTSTRAP_ADMIN_EMAIL is required while no active account of GOOGLE_ALLOWED_DOMAIN is an Admin"])
    expect(await signInRows(app.database.db)).toEqual([])
    app = await installation.restart(app, { environment: LEGACY })
    expect(await authOf(app)).toEqual(CONFIGURED)
  })

  test("a cleared secret stays cleared, and one under another key is not replaced by the environment", async () => {
    let app = await installation.start({ environment: LEGACY })
    const mira = new Visitor(app)
    await mira.signIn({ as: "mira" })
    for (const key of ["another-settings-key-of-32-characters", null]) {
      app = await installation.restart(app, { environment: LEGACY, key })
      expect(await authOf(app)).toMatchObject({ ready: false, state: "misconfigured", problems: [expect.stringContaining("cannot be read with this SETTINGS_ENCRYPTION_KEY")] })
      expect((await new Visitor(app).start()).href).toBe(`${ORIGIN}/?signInError=failed`)
      // Whoever has a session keeps it, and sees why.
      expect(await mira.moveTo(app).call("GET", "/api/settings/sign-in")).toMatchObject({ body: { clientSecret: { isSet: false, isReadable: false }, canBeChanged: key !== null } })
    }
    app = await installation.restart(app, { environment: LEGACY })
    expect(await authOf(app)).toEqual(CONFIGURED)

    // No operation clears it, so this goes through the service.
    await defineSignInSettings(app.settings).change({ actor: { kind: "server" }, expectedVersion: 1, secrets: { clientSecret: { action: "clear" } } })
    app = await installation.restart(app, { environment: LEGACY })
    expect((await authOf(app)).state).toBe("misconfigured")
    expect((await new Visitor(app).start()).href).toBe(`${ORIGIN}/?signInError=failed`)
  })
})

describe("the recovery", () => {
  test("replaces a client that Google no longer accepts and a lost domain, and needs the command line", async () => {
    const app = await installation.start()
    const mira = await setUp(app)
    const ben = new Visitor(app)
    await ben.signIn({ as: "ben" })
    google.register(CLIENT.clientId, "rotated-at-google")
    expect(await new Visitor(app).signIn({ as: "mira" })).toBe(`${ORIGIN}/?signInError=failed`)

    const ann = new Visitor(app)
    expect((await ann.call("GET", "/api/auth/setup/sign-in")).status).toBe(401)
    expect(await ann.redeem((await app.identity.issueSetupCode({ isRecovery: true })).code)).toMatchObject({ purpose: "recovery" })
    // The secret of another client is of no use.
    expect(errorOf(await ann.call("PUT", "/api/auth/setup/sign-in", { ...STAGED, clientId: NEXT.clientId, clientSecret: undefined }))).toEqual([400, "invalid_input"])
    await ann.step("saveSetupSignIn", { clientId: NEXT.clientId, clientSecret: replaceBy(NEXT.clientSecret), allowedDomain: "other.example", adminEmail: "ann@other.example" })
    expect(await ann.go("startSetupSignIn", "mira")).toBe(`${ORIGIN}/?signInError=domain_not_allowed`)
    // Until it is finished, the present sign-in and its sessions stay.
    expect(await mira.who()).toMatchObject({ role: "admin" })

    expect(await ann.go("startSetupSignIn", "ann")).toBe(`${ORIGIN}/`)
    expect(await ann.who()).toMatchObject({ name: "Ann Lee", role: "admin" })
    expect([await mira.who(), await ben.who()]).toEqual([null, null])
    expect(await ann.call("GET", "/api/settings/sign-in")).toMatchObject({ body: { version: 2, origin: "stored", clientId: NEXT.clientId, allowedDomain: "other.example", updatedBy: null } })
    // Everybody who was there still is, for attribution.
    expect((await ann.call("GET", "/api/members")).body.members.map(({ name }: { name: string }) => name).toSorted()).toEqual(["Ann Lee", "Ben Ruiz", "Mira Novak"])
  })

  test("brings an Admin back if none is left, also from a disabled account, and works under another key", async () => {
    let app = await installation.start()
    await setUp(app)
    // Only the database can lead here.
    await app.database.db.update(memberRows).set({ disabledAt: new Date().toISOString() })
    expect(await authOf(app)).toMatchObject({ ready: false, state: "misconfigured", problems: [expect.stringContaining("setup-code --recover")] })
    app = await installation.restart(app, { key: "another-settings-key-of-32-characters" })
    expect((await authOf(app)).problems).toHaveLength(2)

    const mira = new Visitor(app)
    await mira.redeem((await app.identity.issueSetupCode({ isRecovery: true })).code)
    expect(errorOf(await mira.call("PUT", "/api/auth/setup/sign-in", { ...STAGED, clientSecret: undefined }))).toEqual([400, "invalid_input"])
    await mira.step("saveSetupSignIn", STAGED)
    expect(await mira.go("startSetupSignIn", "mira")).toBe(`${ORIGIN}/`)
    expect(await mira.who()).toMatchObject({ role: "admin", isActive: true })
    expect(await authOf(app)).toEqual(CONFIGURED)
    expect(await app.database.db.select().from(memberRows)).toHaveLength(1)
  })

  test("is refused before the first setup", async () => {
    await expect((await installation.start()).identity.issueSetupCode({ isRecovery: true })).rejects.toThrow("is not set up yet")
  })
})

test("no secret, code or cookie stands in the database, in a log line or in an answer", async () => {
  const app = await installation.start()
  const { code } = await app.identity.issueSetupCode({ isRecovery: false })
  const mira = new Visitor(app)
  const answers = [
    await mira.redeem(code),
    await mira.step("saveSetupSignIn", STAGED),
    await mira.step("testSetupSignIn"),
    await mira.step("getSetupSignIn"),
    await mira.go("startSetupSignIn", "ben"),
  ]
  const contents = async () => {
    const { db } = app.database
    return JSON.stringify([await db.select().from(signInChanges), await db.select().from(settingsRows), await db.select().from(settingsChanges), await db.select().from(memberSessions)])
  }
  const staged = await contents()
  answers.push(await mira.go("startSetupSignIn", "mira"))
  const { code: recovery } = await app.identity.issueSetupCode({ isRecovery: true })
  for (const path of ["/api/settings", "/api/settings/changes", "/api/settings/sign-in", "/api/auth/setup"]) answers.push((await mira.call("GET", path)).body)

  const cookies = mira.setCookies.map(cookie => cookie.slice(cookie.indexOf("=") + 1, cookie.indexOf(";"))).filter(Boolean)
  expect(cookies.length).toBeGreaterThanOrEqual(4)
  expect(staged).toContain("bootstrap")
  const told = [staged, await contents(), JSON.stringify(installation.logged), JSON.stringify(answers)]
  for (const secret of [code, recovery, CLIENT.clientSecret, KEY, ...cookies, ...google.issued]) for (const text of told) expect(text).not.toContain(secret)
  expect(JSON.stringify(installation.logged)).not.toContain("mira@example.com")
  // What was staged is gone once it is in use.
  expect((await app.database.db.select().from(signInChanges)).map(({ candidate, outcome }) => [candidate, outcome])).toEqual(expect.arrayContaining([[null, "activated"], [null, null]]))
})

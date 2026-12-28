// The sign-in over HTTP. The HTTP layer, the sign-in service, the sessions, their secrets and the OpenID Connect adapter
// are real. The issuer is SIMULATED with real signatures, and accounts and stored sessions are held in memory.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import { API_OPERATIONS, AUTH_EXCHANGES, type Principal, SESSION_COOKIE } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"
import { ATTEMPT_COOKIE, ATTEMPT_LIFETIME_MS, CALLBACK_PATH, createSignIn } from "../../src/application/sign-in"
import { createApi } from "../../src/http/api"
import { fixtureHandlers } from "../../src/http/fixtures"
import { createGoogleIdentityProvider } from "../../src/infrastructure/google/identity-provider"
import { createSeal, createSessionTokens } from "../../src/infrastructure/secrets"
import { type Account } from "../../src/modules/members"
import { createSessions, SESSION_LIFETIME_MS, type SessionStore, type StoredSession } from "../../src/modules/sessions"
import type { SignInSettings, SignInValues } from "../../src/modules/sign-in"
import { memoryAudit } from "../audit"
import { Browser } from "../browser"
import { ControlledClock } from "../clock"
import { memoryMembers } from "../members"
import { type Misbehaviour, type SimulatedGoogle, startSimulatedGoogle } from "../simulated-google"

const ORIGIN = "https://beliefloop.example.com"
const DOMAIN = "example.com"
const SECRET = "simulated-session-secret-of-32-characters"
const CLIENT = { clientId: "simulated-client", clientSecret: "simulated-client-secret" }
const CALL_LIMIT_MS = 300

const PEOPLE = {
  mira: { sub: "google-1", email: "Mira@example.com", name: "Mira Novak", hd: DOMAIN, picture: "https://images.example.com/mira.png" },
  jonas: { sub: "google-2", email: "jonas@example.com", name: "Jonas", hd: "Example.COM" },
  private: { sub: "google-3", email: "somebody@gmail.example" },
  // A private account can use a company address without belonging to the Workspace.
  unmanaged: { sub: "google-4", email: "former@example.com" },
  other: { sub: "google-5", email: "ann@other.example", hd: "other.example" },
  subdomain: { sub: "google-6", email: "ann@sub.example.com", hd: "sub.example.com" },
  alias: { sub: "google-7", email: "ann@other.example", hd: DOMAIN },
  unverified: { sub: "google-8", email: "new@example.com", hd: DOMAIN, email_verified: false },
  bare: { sub: "google-9", email: "bare@example.com", hd: DOMAIN, picture: "javascript:alert(1)" },
}

function memorySessions(accountOf: (id: string) => Promise<Account | null>): SessionStore & { rows: Map<string, StoredSession> } {
  const rows = new Map<string, StoredSession>()
  return {
    rows,
    async add(session) {
      if (!(await accountOf(session.memberId))?.isActive) return false
      rows.set(session.id, session)
      return true
    },
    find: async id => rows.get(id) ?? null,
    remove: async id => void rows.delete(id),
    async removeExpired(now) {
      for (const [id, { expiresAt }] of rows) if (expiresAt <= now) rows.delete(id)
    },
    // Of the composition, see tests/integration/sign-in.test.ts.
    removeOutside: async () => 0,
    // What a member does with the own sessions is in tests/integration/own-sessions.test.ts.
    listOf: async () => ({ items: [], total: 0 }),
    removeOf: async () => false,
    removeOthers: async () => [],
  }
}

const fixedSettings = (values: SignInValues, secrets: Record<string, string>) =>
  ({ current: async () => ({ version: 1, origin: "stored", values, secrets, stored: {}, updatedAt: null, updatedBy: null }) }) as unknown as SignInSettings

let google: SimulatedGoogle
beforeAll(() => {
  google = startSimulatedGoogle({ ...CLIENT, redirectUri: ORIGIN + CALLBACK_PATH, people: PEOPLE })
})
afterAll(() => google.stop())
afterEach(() => google.misbehave(null))

type SetUp = { secret?: string; clientSecret?: string; issuer?: string; allowHttp?: boolean }
function serve({ secret = SECRET, clientSecret = CLIENT.clientSecret, issuer = google.issuer, allowHttp = true }: SetUp = {}) {
  const clock = new ControlledClock()
  const logged: { event: string; [field: string]: unknown }[] = []
  const accounts: Account[] = []
  const { members } = memoryMembers(clock, { bootstrapAdminEmail: "mira@example.com", onChange: async account => void accounts.push(account) })
  const store = memorySessions(members.find)
  const seen: Principal[] = []

  function start(secret: string) {
    const identity = createSignIn({
      provider: createGoogleIdentityProvider({ redirectUri: ORIGIN + CALLBACK_PATH, issuer: { url: issuer, allowHttp }, callLimitMs: CALL_LIMIT_MS }),
      members,
      sessions: createSessions({ store, tokens: createSessionTokens(secret), clock }),
      seal: createSeal(secret, "sign-in attempt v1"),
      clock,
      log: (event, fields = {}) => void logged.push({ event, ...fields }),
      // What is in use here never changes. How it does is in tests/integration/sign-in-setup.test.ts.
      settings: fixedSettings({ clientId: CLIENT.clientId, allowedDomain: DOMAIN, bootstrapAdminEmail: null }, { clientSecret }),
      changes: null,
      audit: memoryAudit(clock).audit,
      activate: () => Promise.reject(new Error("Nothing is prepared here")),
      publicOrigin: ORIGIN,
    })
    const handlers = {
      ...fixtureHandlers,
      getSession: async ({ principal }: { principal: Principal }) => {
        seen.push(principal)
        return EXAMPLES.getSession.response as never
      },
    }
    return createApi(API_OPERATIONS, handlers, {
      log: (event, fields = {}) => void logged.push({ event, ...fields }),
      authenticate: identity.authenticate,
      exchanges: { operations: AUTH_EXCHANGES, handlers: identity.exchanges },
      publicOrigin: identity.publicOrigin,
    })
  }

  let api = start(secret)
  const browser = () => new Browser(ORIGIN, request => api.fetch(request))
  return {
    clock,
    logged,
    members,
    accounts,
    sessions: store.rows,
    browser,
    restartWith: (secret: string) => void (api = start(secret)),
    // Who the server takes the browser for. Null if it answers 401.
    async whoIs(client: Browser, headers: Record<string, string> = {}): Promise<Principal | null> {
      const { status } = await client.request("/api/session", { headers })
      if (status === 401) return null
      expect(status).toBe(200)
      return seen.at(-1)!
    },
  }
}

const errorIn = (location: string) => new URL(location).searchParams.get("signInError")
const sessionOf = (client: Browser) => client.cookies.get(SESSION_COOKIE)?.value

// Nothing may be left behind by a sign-in that was refused.
async function expectRefused(app: ReturnType<typeof serve>, client: Browser, location: string, code: string) {
  expect(location).toBe(`${ORIGIN}/?signInError=${code}`)
  expect([app.accounts, [...app.sessions], [...client.cookies]]).toEqual([[], [], []])
  expect(await app.whoIs(client)).toBeNull()
  expect(app.logged.at(-1)).toEqual({ event: "sign_in_refused", code })
}

describe("signing in", () => {
  test("a Google account of the domain gets an account, a session and its way back", async () => {
    const app = serve()
    const client = app.browser()
    expect(await app.whoIs(client)).toBeNull()
    expect(await client.signIn({ as: "mira", returnTo: "/findings?status=open&q=a%20b#top" })).toBe(`${ORIGIN}/findings?status=open&q=a%20b#top`)

    expect(app.accounts).toMatchObject([{ email: "mira@example.com", googleName: "Mira Novak", avatarUrl: "https://images.example.com/mira.png", role: "admin" }])
    const expiresAt = new Date(app.clock.now().getTime() + SESSION_LIFETIME_MS).toISOString()
    expect(await app.whoIs(client)).toEqual({ memberId: "member-1", role: "admin", expiresAt, sessionId: expect.any(String) })
    expect([...client.cookies.keys()]).toEqual([SESSION_COOKIE])
    expect(app.logged).toEqual([{ event: "sign_in_completed", memberId: "member-1" }])
  })

  test("asks Google for a code with PKCE, state, nonce, the fixed address and the domain as a hint", async () => {
    const client = serve().browser()
    const [first, second] = [await client.start(), await client.start()]
    const { state, nonce, code_challenge, ...rest } = Object.fromEntries(first.searchParams)
    expect(rest).toEqual({
      client_id: CLIENT.clientId,
      redirect_uri: `${ORIGIN}/api/auth/google/callback`,
      response_type: "code",
      scope: "openid email profile",
      code_challenge_method: "S256",
      hd: DOMAIN,
      prompt: "select_account",
    })
    for (const name of ["state", "nonce", "code_challenge"]) {
      expect(first.searchParams.get(name)!.length).toBeGreaterThanOrEqual(43)
      expect(first.searchParams.get(name)).not.toBe(second.searchParams.get(name))
    }
  })

  test("a repeated sign-in finds the same account, starts a new session and ends the old one of this browser only", async () => {
    const app = serve()
    const [client, elsewhere] = [app.browser(), app.browser()]
    await client.signIn({ as: "mira" })
    await elsewhere.signIn({ as: "mira" })
    const old = sessionOf(client)!
    await client.signIn({ as: "mira" })
    expect(new Set(app.accounts.map(({ id }) => id)).size).toBe(1)
    expect(sessionOf(client)).not.toBe(old)
    const thief = app.browser()
    thief.cookies.set(SESSION_COOKIE, { value: old, path: "/" })
    expect(await app.whoIs(thief)).toBeNull()
    for (const signedIn of [client, elsewhere]) expect(await app.whoIs(signedIn)).toMatchObject({ memberId: "member-1" })
  })

  test("the domain is compared without regard to case, and what cannot be shown is left out", async () => {
    const app = serve()
    expect(errorIn(await app.browser().signIn({ as: "jonas" }))).toBeNull()
    expect(errorIn(await app.browser().signIn({ as: "bare" }))).toBeNull()
    expect(app.accounts.at(-1)).toMatchObject({ email: "bare@example.com", googleName: "bare@example.com", avatarUrl: null, role: "member" })
  })
})

describe("who is refused", () => {
  test.each([
    ["private", "domain_not_allowed"],
    ["unmanaged", "domain_not_allowed"],
    ["other", "domain_not_allowed"],
    ["subdomain", "domain_not_allowed"],
    ["alias", "domain_not_allowed"],
    ["unverified", "email_not_verified"],
  ])("%s: %s, and no account", async (as, code) => {
    const app = serve()
    const client = app.browser()
    await expectRefused(app, client, await client.signIn({ as }), code)
  })

  const now = () => Math.floor(Date.now() / 1000)
  test.each<[string, () => Misbehaviour, string]>([
    ["an ID token signed by another key", () => ({ forged: true }), "failed"],
    ["an ID token without a signature", () => ({ unsigned: true }), "failed"],
    ["claims that were changed after they were signed", () => ({ altered: { hd: DOMAIN, email: "ceo@example.com" } }), "failed"],
    ["another audience", () => ({ claims: { aud: "another-client" } }), "failed"],
    ["another issuer", () => ({ claims: { iss: "https://accounts.evil.example" } }), "failed"],
    ["another nonce", () => ({ claims: { nonce: "another-nonce" } }), "failed"],
    ["no nonce", () => ({ claims: { nonce: undefined } }), "failed"],
    ["an expired ID token", () => ({ claims: { iat: now() - 7200, exp: now() - 3600 } }), "failed"],
    ["no subject", () => ({ claims: { sub: undefined } }), "failed"],
    ["no address", () => ({ claims: { email: undefined } }), "failed"],
    ["an address that is none", () => ({ claims: { email: "ann@evil.example@example.com" } }), "failed"],
    ["no word about the address", () => ({ claims: { email_verified: undefined } }), "email_not_verified"],
    ["a word about the address that is no boolean", () => ({ claims: { email_verified: "true" } }), "email_not_verified"],
    ["a domain that is no text", () => ({ claims: { hd: [DOMAIN] } }), "domain_not_allowed"],
    ["a domain with something around it", () => ({ claims: { hd: ` ${DOMAIN}` } }), "domain_not_allowed"],
    ["a person who declines", () => ({ error: "access_denied" }), "cancelled"],
  ])("%s", async (_, misbehaviour, code) => {
    google.misbehave(misbehaviour())
    const app = serve()
    const client = app.browser()
    await expectRefused(app, client, await client.signIn({ as: "mira" }), code)
  })

  test("a refused sign-in keeps an earlier session and its way back", async () => {
    const app = serve()
    const client = app.browser()
    await client.signIn({ as: "mira" })
    expect(await client.signIn({ as: "other", returnTo: "/settings?tab=profile#name" })).toBe(`${ORIGIN}/settings?tab=profile&signInError=domain_not_allowed#name`)
    expect(await app.whoIs(client)).toMatchObject({ memberId: "member-1" })
    // The next attempt from there does not carry the old outcome along.
    expect(await client.signIn({ as: "mira", returnTo: "/settings?tab=profile&signInError=domain_not_allowed" })).toBe(`${ORIGIN}/settings?tab=profile`)
  })

  test("a wrong client secret is told to the operator without the answer of Google", async () => {
    const app = serve({ clientSecret: "wrong-client-secret" })
    const client = app.browser()
    await expectRefused(app, client, await client.signIn({ as: "mira" }), "failed")
    expect(app.logged).toEqual([{ event: "sign_in_failed", reason: "client_refused" }, { event: "sign_in_refused", code: "failed" }])
  })
})

describe("the answer has to belong to the attempt of this browser", () => {
  test("another state, a missing one, and a browser that never asked", async () => {
    const app = serve()
    for (const change of [(url: URL) => url.searchParams.set("state", "another"), (url: URL) => url.searchParams.delete("state")]) {
      const client = app.browser()
      const callback = await client.answerOf(await client.start("/findings"))
      change(callback)
      await expectRefused(app, client, await client.finish(callback), "expired")
    }
    const victim = app.browser()
    const attacker = app.browser()
    await expectRefused(app, victim, await victim.finish(await attacker.answerOf(await attacker.start())), "expired")
    // Also if it has an attempt of its own.
    await victim.start()
    await expectRefused(app, victim, await victim.finish(await attacker.answerOf(await attacker.start())), "expired")
  })

  test("a changed cookie, one that another secret closed, and one that is too old", async () => {
    const app = serve()
    const attempt = async () => {
      const client = app.browser()
      const callback = await client.answerOf(await client.start())
      return { client, callback, cookie: client.cookies.get(ATTEMPT_COOKIE)! }
    }
    const changed = await attempt()
    const { value } = changed.cookie
    for (const wrong of [value.slice(0, -4), `${value[0] === "A" ? "B" : "A"}${value.slice(1)}`, "", "x", btoa(JSON.stringify({ state: changed.callback.searchParams.get("state") }))]) {
      changed.client.cookies.set(ATTEMPT_COOKIE, { ...changed.cookie, value: wrong })
      await expectRefused(app, changed.client, await changed.client.finish(changed.callback), "expired")
    }
    const late = await attempt()
    app.clock.advance(ATTEMPT_LIFETIME_MS)
    await expectRefused(app, late.client, await late.client.finish(late.callback), "expired")
    const foreign = await attempt()
    app.restartWith("another-session-secret-of-32-characters")
    await expectRefused(app, foreign.client, await foreign.client.finish(foreign.callback), "expired")
  })

  test("a callback works once, also with the cookie of its attempt", async () => {
    const app = serve()
    const client = app.browser()
    const callback = await client.answerOf(await client.start())
    const attempt = client.cookies.get(ATTEMPT_COOKIE)!
    expect(errorIn(await client.finish(callback))).toBeNull()
    expect(client.cookies.has(ATTEMPT_COOKIE)).toBe(false)
    expect(errorIn(await client.finish(callback))).toBe("expired")
    const thief = app.browser()
    thief.cookies.set(ATTEMPT_COOKIE, attempt)
    expect(errorIn(await thief.finish(callback))).toBe("failed")
    expect(await app.whoIs(thief)).toBeNull()
  })

  test("a code of another attempt is refused, because its verifier and nonce are others", async () => {
    const app = serve()
    const [client, attacker] = [app.browser(), app.browser()]
    const callback = await client.answerOf(await client.start())
    callback.searchParams.set("code", (await attacker.answerOf(await attacker.start())).searchParams.get("code")!)
    expect(errorIn(await client.finish(callback))).toBe("failed")
  })

  test("an answer that names another issuer, or no code at all", async () => {
    const app = serve()
    for (const change of [(url: URL) => url.searchParams.set("iss", "https://accounts.evil.example"), (url: URL) => url.searchParams.delete("iss"), (url: URL) => url.searchParams.delete("code")]) {
      const client = app.browser()
      const callback = await client.answerOf(await client.start())
      change(callback)
      await expectRefused(app, client, await client.finish(callback), "failed")
    }
  })
})

describe("Google does not answer", () => {
  const cases = (["discovery", "token", "jwks"] as const).flatMap(endpoint => (["silent", "stalled", "error"] as const).map(failure => ({ endpoint, failure })))
  test.each(cases)("$endpoint is $failure: the browser comes back in bounded time, and a later attempt works", async misbehaviour => {
    const app = serve()
    const client = app.browser()
    google.misbehave(misbehaviour)
    const started = performance.now()
    const login = (await client.request("/api/auth/google/login?returnTo=%2Ffindings")).headers.get("Location")!
    const location = misbehaviour.endpoint === "discovery" ? login : await client.finish(await client.answerOf(new URL(login)))
    expect(performance.now() - started).toBeLessThan(5 * CALL_LIMIT_MS)
    expect(location).toBe(`${ORIGIN}/findings?signInError=failed`)
    expect(app.logged[0]).toEqual({ event: "sign_in_failed", reason: "provider_unavailable" })
    google.misbehave(null)
    expect(errorIn(await client.signIn({ as: "mira" }))).toBeNull()
  })

  test("nobody listens there", async () => {
    const app = serve({ issuer: "http://127.0.0.1:1" })
    const client = app.browser()
    expect((await client.start("/findings")).href).toBe(`${ORIGIN}/findings?signInError=failed`)
  })

  test("an issuer without HTTPS is refused unless a test allows it", async () => {
    const requests = google.requests.length
    expect(errorIn((await serve({ allowHttp: false }).browser().start()).href)).toBe("failed")
    expect(google.requests).toHaveLength(requests)
  })
})

describe("where the browser goes afterwards", () => {
  test("never to another server", async () => {
    const app = serve()
    for (const elsewhere of ["https://evil.example", "//evil.example", "/\\evil.example", "\\/evil.example", "/\tevil", "evil", "", "/ü"]) {
      const response = await app.browser().request(`/api/auth/google/login?returnTo=${encodeURIComponent(elsewhere)}`)
      expect([elsewhere, response.status]).toEqual([elsewhere, 400])
    }
    for (const tricky of ["/.//evil.example", "/..//evil.example/", "/@evil.example", "/%5Cevil.example", "/%2F%2Fevil.example", "/a/..//evil.example"]) {
      for (const as of ["mira", "other"]) {
        const location = await app.browser().signIn({ as, returnTo: tricky })
        expect([tricky, new URL(location).origin, location.startsWith(`${ORIGIN}/`)]).toEqual([tricky, ORIGIN, true])
      }
    }
  })

  test("the longest address fits into the cookie", async () => {
    const app = serve()
    const client = app.browser()
    const returnTo = `/${"a".repeat(1_999)}`
    await client.start(returnTo)
    expect(client.setCookies.at(-1)!.length).toBeLessThan(4_000)
    expect(await client.signIn({ as: "mira", returnTo })).toBe(ORIGIN + returnTo)
  })
})

describe("the session", () => {
  test("signing out ends it on the server, and doing so again changes nothing", async () => {
    const app = serve()
    const client = app.browser()
    await client.signIn({ as: "mira" })
    const cookie = client.cookies.get(SESSION_COOKIE)!
    const signOut = () => client.request("/api/auth/logout", { method: "POST", body: {} })
    expect([(await signOut()).status, client.cookies.size, app.sessions.size]).toEqual([204, 0, 0])
    client.cookies.set(SESSION_COOKIE, cookie)
    expect(await app.whoIs(client)).toBeNull()
    expect((await signOut()).status).toBe(204)
    expect((await signOut()).status).toBe(204)
  })

  test("it ends at a fixed time, however much it is used, and its row goes with the next sign-in", async () => {
    const app = serve()
    const client = app.browser()
    await client.signIn({ as: "mira" })
    app.clock.advance(SESSION_LIFETIME_MS - 1)
    expect(await app.whoIs(client)).not.toBeNull()
    app.clock.advance(1)
    expect(await app.whoIs(client)).toBeNull()
    await app.browser().signIn({ as: "jonas" })
    expect(app.sessions.size).toBe(1)
  })

  test("a changed token or another secret means nobody is signed in", async () => {
    const app = serve()
    const client = app.browser()
    await client.signIn({ as: "mira" })
    const { value } = client.cookies.get(SESSION_COOKIE)!
    // Neither does what the database holds help.
    for (const wrong of [value.slice(0, -1), `${value}A`, "", "signed-out", ...app.sessions.keys(), "member-1"]) {
      const thief = app.browser()
      thief.cookies.set(SESSION_COOKIE, { value: wrong, path: "/" })
      expect(await app.whoIs(thief)).toBeNull()
    }
    app.restartWith("another-session-secret-of-32-characters")
    expect(await app.whoIs(client)).toBeNull()
  })

  test("a disabled account is out with its next request, and cannot sign in again", async () => {
    const app = serve()
    const client = app.browser()
    await client.signIn({ as: "mira" })
    await app.members.update("member-1", "member-1", { isActive: false })
    expect(app.sessions.size).toBe(1)
    expect(await app.whoIs(client)).toBeNull()
    expect(errorIn(await app.browser().signIn({ as: "mira" }))).toBe("account_disabled")
    // The refused request ended what was left, so that enabling the account brings no session back.
    expect(app.sessions.size).toBe(0)
  })

  test("an account that is disabled while its sign-in ends gets no session", async () => {
    const app = serve()
    const { signIn } = app.members
    app.members.signIn = async identity => {
      const account = await signIn(identity)
      await app.members.update(account.id, account.id, { isActive: false })
      return account
    }
    const client = app.browser()
    expect(errorIn(await client.signIn({ as: "mira" }))).toBe("account_disabled")
    expect([app.sessions.size, client.cookies.size]).toEqual([0, 0])
  })

  test("another role counts from the next request on", async () => {
    const app = serve()
    const client = app.browser()
    await client.signIn({ as: "jonas" })
    const administer = async () => (await client.request("/api/members/unknown", { method: "PATCH", body: { isActive: false } })).status
    expect([(await app.whoIs(client))!.role, await administer()]).toEqual(["member", 403])
    await app.members.update("member-1", "member-1", { role: "admin" })
    expect([(await app.whoIs(client))!.role, await administer()]).toEqual(["admin", 404])
    await app.members.update("member-1", "member-1", { role: "member" })
    expect(await administer()).toBe(403)
  })

  test("no header names a member, an origin or a way back", async () => {
    const app = serve()
    await app.browser().signIn({ as: "mira" })
    const spoofed = { "X-Member-Id": "member-1", "X-Forwarded-User": "member-1", "X-Forwarded-Email": "mira@example.com", Authorization: "Bearer member-1", Host: "evil.example", "X-Forwarded-Host": "evil.example", "X-Forwarded-Proto": "http", Forwarded: "host=evil.example" }
    const client = app.browser()
    expect(await app.whoIs(client, spoofed)).toBeNull()

    const login = await client.request("/api/auth/google/login", { headers: spoofed })
    const authorization = new URL(login.headers.get("Location")!)
    expect(authorization.searchParams.get("redirect_uri")).toBe(ORIGIN + CALLBACK_PATH)
    authorization.searchParams.set("as", "jonas")
    const callback = await client.answerOf(authorization)
    const back = await client.request(callback.pathname + callback.search, { headers: spoofed })
    expect(back.headers.get("Location")).toBe(`${ORIGIN}/`)
    expect(back.headers.getSetCookie()[0]).toContain("Secure")
    expect(await app.whoIs(client, spoofed)).toMatchObject({ memberId: "member-2", role: "member" })
  })
})

test("cookies are out of the reach of scripts and other sites, and the attempt stays below its own path", async () => {
  const client = serve().browser()
  await client.signIn({ as: "mira" })
  await client.request("/api/auth/logout", { method: "POST", body: {} })
  const token = "[A-Za-z0-9_-]"
  const flags = "HttpOnly; Secure; SameSite=Lax"
  const expected = [
    `${ATTEMPT_COOKIE}=${token}+; Max-Age=600; Path=/api/auth/google; ${flags}`,
    `${SESSION_COOKIE}=${token}{43}; Max-Age=604800; Path=/; ${flags}`,
    `${ATTEMPT_COOKIE}=; Max-Age=0; Path=/api/auth/google; ${flags}`,
    `${SESSION_COOKIE}=; Max-Age=0; Path=/; ${flags}`,
  ]
  expect(client.setCookies).toHaveLength(expected.length)
  for (const [index, pattern] of expected.entries()) expect(client.setCookies[index]).toMatch(new RegExp(`^${pattern}$`))
})

test("no log line holds a token, a code, a secret or an address", async () => {
  const app = serve()
  const client = app.browser()
  await client.signIn({ as: "mira" })
  await client.signIn({ as: "other" })
  google.misbehave({ forged: true })
  await client.signIn({ as: "mira" })
  google.misbehave({ error: "access_denied" })
  await client.signIn({ as: "mira" })
  const text = JSON.stringify(app.logged)
  expect(app.logged.length).toBeGreaterThan(4)
  const held = client.setCookies.map(cookie => cookie.slice(cookie.indexOf("=") + 1, cookie.indexOf(";"))).filter(Boolean)
  for (const secret of [...google.issued, ...held, SECRET, CLIENT.clientSecret, "example.com", "Mira", "google-1"]) expect(text).not.toContain(secret)
})

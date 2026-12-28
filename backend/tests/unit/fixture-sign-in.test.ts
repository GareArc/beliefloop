import { beforeEach, describe, expect, test } from "bun:test"
import { API_OPERATIONS, AUTH_EXCHANGES, ExecutionMode, MODE_HEADER } from "@beliefloop/contracts/http"
import { EXAMPLES, EXCHANGE_EXAMPLES } from "@beliefloop/contracts/http/examples"
import { simulatedIdentity } from "../../src/application/identity"
import type { People } from "../../src/application/people"
import { createApi } from "../../src/http/api"
import { createFixtureSignIn, FIXTURE_CODE } from "../../src/http/fixture-sign-in"
import { createFixtureWorkspace } from "../../src/http/fixture-workspace"
import { Browser } from "../browser"

const ORIGIN = "http://localhost:3000"
const { members, groups } = EXAMPLES.listMembers.response
const people: People = { find: async id => members.find(member => member.id === id) ?? null, directory: async () => ({ members, historical: [], groups }) }

let browser: Browser
function serve(isSetupRequired: boolean): void {
  const { authenticate, exchanges, handlers } = createFixtureSignIn({ identity: simulatedIdentity(people), isSetupRequired })
  const options = { log: () => {}, authenticate, exchanges: { operations: AUTH_EXCHANGES, handlers: exchanges }, publicOrigin: null, mode: ExecutionMode.Fixture }
  const api = createApi(API_OPERATIONS, { ...createFixtureWorkspace(), ...handlers }, options)
  browser = new Browser(ORIGIN, request => api.fetch(request))
}
async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const response = await browser.request(path, { method, body: method === "GET" ? undefined : (body ?? {}) })
  expect(response.headers.get(MODE_HEADER)).toBe("fixture")
  return { status: response.status, body: await response.json() }
}
const go = async (path: string) => (await browser.request(path)).headers.get("Location")

describe("before the first setup", () => {
  beforeEach(() => serve(true))

  test("nobody has a session until the steps of the setup are done", async () => {
    expect(await call("GET", "/api/auth/setup")).toMatchObject({ body: { authentication: "simulated", initialized: false, codeRedeemed: false } })
    expect((await call("GET", "/api/session")).status).toBe(401)
    expect((await call("GET", "/api/auth/setup/sign-in")).status).toBe(401)
    expect((await call("POST", "/api/auth/setup/code", { code: "guess" })).status).toBe(403)
    expect((await call("POST", "/api/auth/setup/code", { code: FIXTURE_CODE })).status).toBe(200)
    expect((await call("POST", "/api/auth/setup/code", { code: FIXTURE_CODE })).status).toBe(403)
    expect((await browser.request("/api/auth/setup/google")).status).toBe(409)

    const { body } = EXCHANGE_EXAMPLES.saveSetupSignIn
    expect((await call("PUT", "/api/auth/setup/sign-in", { ...body, clientSecret: undefined })).status).toBe(400)
    await call("PUT", "/api/auth/setup/sign-in", { ...body, clientSecret: { action: "replace", value: "wrong" } })
    expect((await call("POST", "/api/auth/setup/sign-in/test")).body.outcome).toBe("refused")
    expect(await go("/api/auth/setup/google?returnTo=%2Fsetup")).toBe("/setup?signInError=failed")
    await call("PUT", "/api/auth/setup/sign-in", body)
    expect((await call("POST", "/api/auth/setup/sign-in/test")).body.outcome).toBe("accepted")
    expect(await go("/api/auth/setup/google?returnTo=%2Ffindings")).toBe("/findings")

    expect((await call("GET", "/api/session")).body).toMatchObject({ mode: "fixture", member: { role: "admin" } })
    expect(await call("GET", "/api/auth/setup")).toMatchObject({ body: { initialized: true, codeRedeemed: false } })
    expect(await call("GET", "/api/settings/sign-in")).toMatchObject({ body: { version: 1, clientId: body!.clientId } })
  })
})

describe("after it", () => {
  beforeEach(() => serve(false))

  test("an Admin prepares, tests and activates another client", async () => {
    const { body } = EXAMPLES.prepareSignInSettings
    expect((await browser.request("/api/auth/google/activation")).status).toBe(409)
    expect((await call("PUT", "/api/settings/sign-in/prepared", { ...body, expectedVersion: 7 })).status).toBe(409)
    expect((await call("PUT", "/api/settings/sign-in/prepared", { ...body, validateOnly: true })).body.prepared).not.toBeNull()
    expect((await call("GET", "/api/settings/sign-in")).body).toEqual(EXAMPLES.getSignInSettings.response)
    await call("PUT", "/api/settings/sign-in/prepared", body)
    expect((await call("POST", "/api/settings/sign-in/test", { subject: "prepared" })).body.outcome).toBe("accepted")
    expect(await go("/api/auth/google/activation?returnTo=%2Fsettings")).toBe("/settings")
    expect((await call("GET", "/api/settings/sign-in")).body).toMatchObject({ version: 2, clientId: body!.clientId, prepared: null })
    await call("PUT", "/api/settings/sign-in/prepared", { ...body, expectedVersion: 2 })
    expect((await call("POST", "/api/settings/sign-in/prepared/discard")).body.prepared).toBeNull()
  })

  test("the ordinary sign-in works as before", async () => {
    await browser.request("/api/auth/logout", { method: "POST", body: {} })
    expect((await call("GET", "/api/session")).status).toBe(401)
    expect(await go("/api/auth/google/login?returnTo=%2Ffindings")).toBe("/findings")
    expect((await call("GET", "/api/session")).body.member.id).toBe(members[0]!.id)
  })
})

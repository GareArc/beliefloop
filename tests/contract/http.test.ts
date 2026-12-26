import { describe, expect, test } from "bun:test"
import { API_OPERATIONS, ApiError, ApiErrorCode, type ApiOperations, displayId, type Handlers, SIMULATED_MEMBER_HEADER } from "../../contracts/http"
import { EXAMPLES } from "../../contracts/http/examples"
import { createApi, notBuilt } from "../../src/http/api"
import { fixtureHandlers } from "../../src/http/fixtures"
import { exampleApi, principalOf } from "../identity"

const NAMES = Object.keys(API_OPERATIONS) as (keyof ApiOperations)[]
const logged: unknown[] = []
const options = { mode: "fixture" as const, log: (...entry: unknown[]) => void logged.push(entry), ...exampleApi() }
const serve = (handlers: Partial<Handlers<ApiOperations>> = {}) => createApi(API_OPERATIONS, { ...fixtureHandlers, ...handlers }, options)

function requestOf(name: keyof ApiOperations): Request {
  const { params = {}, query = {}, body } = EXAMPLES[name] as { params?: object; query?: Record<string, string>; body?: unknown }
  const { method, path } = API_OPERATIONS[name]
  const url = Object.entries(params).reduce((text, [key, value]) => text.replace(`:${key}`, encodeURIComponent(String(value))), path as string)
  const init = body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }
  return new Request(`http://local${url}?${new URLSearchParams(query)}`, { method, ...init })
}

describe("the HTTP contract", () => {
  test.each(NAMES)("%s: its example is valid and comes back over HTTP", async name => {
    const response = await serve().fetch(requestOf(name))
    expect({ status: response.status, body: await response.json() }).toEqual({ status: 200, body: EXAMPLES[name].response as never })
  })

  test("no two operations share a route", () => {
    const routes = NAMES.map(name => `${API_OPERATIONS[name].method} ${API_OPERATIONS[name].path.replace(/:\w+/g, ":")}`)
    expect(new Set(routes).size).toBe(routes.length)
  })

  const failure = async (request: Request, handlers?: Partial<Handlers<ApiOperations>>) => {
    const response = await serve(handlers).fetch(request)
    const { error } = (await response.json()) as { error: { code: string; message: string; retryable: boolean } }
    return { status: response.status, ...error }
  }
  const get = (path: string, headers = {}) => new Request(`http://local${path}`, { headers })

  test("refuses what breaks the contract before a handler sees it", async () => {
    for (const path of ["/api/findings?limit=0", "/api/findings?typo=1", "/api/findings?limit=1&limit=2", "/api/beliefs/B-1"]) {
      expect(await failure(get(path))).toMatchObject({ status: 400, code: "invalid_input", retryable: false })
    }
    expect(await failure(get("/api/session", { [SIMULATED_MEMBER_HEADER]: "nobody" }))).toMatchObject({ status: 400 })
    expect(await failure(new Request("http://local/api/tickets/t/comments", { method: "POST", body: "{}" }))).toMatchObject({ status: 400 })
    expect(await failure(get("/api/unknown"))).toMatchObject({ status: 404, code: "not_found" })
  })

  test("names an expected failure and hides an unexpected one", async () => {
    const getSession = async () => {
      throw new Error("password=secret")
    }
    expect(await failure(get("/api/session"), { getSession })).toMatchObject({ status: 500, code: "internal" })
    expect(JSON.stringify(await failure(get("/api/session"), { getSession }))).not.toContain("secret")
    expect(JSON.stringify(logged)).not.toContain("secret")
    const conflict = async () => {
      throw new ApiError(ApiErrorCode.Conflict, "It is resolved")
    }
    expect(await failure(requestOf("addComment"), { addComment: conflict })).toMatchObject({ status: 409, message: "It is resolved" })
    expect(await failure(get("/api/session"), notBuilt(API_OPERATIONS))).toMatchObject({ status: 422, code: "unsupported" })
  })

  test("sends no answer that breaks the contract", async () => {
    const getSession = async () => ({ ...EXAMPLES.getSession.response, candidates: 3 })
    expect(await failure(get("/api/session"), { getSession })).toMatchObject({ status: 500, code: "internal" })
  })

  test("a display ID follows from the stable ID", () => {
    expect(displayId("F", "ticket-1")).toBe(displayId("F", "ticket-1"))
    expect(displayId("F", "ticket-1")).toMatch(/^F-[0-9A-Z]{5}$/)
    expect(displayId("F", "ticket-1")).not.toBe(displayId("F", "ticket-2"))
  })
})

describe("who may call it", () => {
  const { authenticate: _, ...simulated } = exampleApi()
  const PUBLIC = "https://beliefloop.example.com"
  const as = (role: "admin" | "member" | null, publicOrigin: string | null = PUBLIC) =>
    createApi(API_OPERATIONS, fixtureHandlers, {
      ...simulated,
      mode: "fixture",
      publicOrigin,
      log: () => undefined,
      async authenticate() {
        if (role === null) throw new ApiError(ApiErrorCode.Unauthenticated, "Sign in")
        return principalOf("alex", role)
      },
    })
  const statusOf = async (api: ReturnType<typeof as>, request: Request) => (await api.fetch(request)).status

  test.each(NAMES)("%s: nobody without a session, and a member only what `access` allows", async name => {
    expect(await statusOf(as(null), requestOf(name))).toBe(401)
    expect(await statusOf(as("member"), requestOf(name))).toBe(API_OPERATIONS[name].access === "admin" ? 403 : 200)
    expect(await statusOf(as("admin"), requestOf(name))).toBe(200)
  })

  test("a write from another origin is refused before anybody asks who sent it", async () => {
    const write = (origin?: string) => {
      const request = requestOf("addComment")
      if (origin) request.headers.set("Origin", origin)
      return request
    }
    for (const origin of ["https://evil.example.com", "null", "http://beliefloop.example.com"]) expect(await statusOf(as(null), write(origin))).toBe(403)
    for (const origin of [PUBLIC, undefined]) expect(await statusOf(as("member"), write(origin))).toBe(200)
    const signOut = new Request("http://local/api/auth/logout", { method: "POST", body: "{}", headers: { "Content-Type": "application/json", Origin: "https://evil.example.com" } })
    expect(await statusOf(as(null), signOut)).toBe(403)
  })

  test("a step of the sign-in answers without a body, and its cookie is out of the reach of scripts", async () => {
    const signOut = () => new Request("http://local/api/auth/logout", { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } })
    const response = await as(null).fetch(signOut())
    expect([response.status, await response.text()]).toEqual([204, ""])
    expect(response.headers.get("Set-Cookie")).toMatch(/^beliefloop_session=signed-out; Max-Age=\d+; Path=\/; HttpOnly; Secure; SameSite=Lax$/)
    expect((await as(null, "http://localhost:3000").fetch(signOut())).headers.get("Set-Cookie")).not.toContain("Secure")
    const signIn = (returnTo: string) => as(null).fetch(new Request(`http://local/api/auth/google/login?returnTo=${encodeURIComponent(returnTo)}`))
    expect((await signIn("/findings?status=open")).headers.get("Location")).toBe("/findings?status=open")
    for (const elsewhere of ["https://evil.example.com", "//evil.example.com", "/\\evil.example.com", "findings", "/a\nb"]) expect((await signIn(elsewhere)).status).toBe(400)
  })
})

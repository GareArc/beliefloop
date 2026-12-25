import { describe, expect, test } from "bun:test"
import { API_OPERATIONS, ApiError, ApiErrorCode, type ApiOperations, displayId, type Handlers, MEMBER_HEADER } from "../../contracts/http"
import { EXAMPLES } from "../../contracts/http/examples"
import { createApi, notBuilt } from "../../src/http/api"
import { fixtureHandlers } from "../../src/http/fixtures"

const NAMES = Object.keys(API_OPERATIONS) as (keyof ApiOperations)[]
const logged: unknown[] = []
const options = { log: (...entry: unknown[]) => void logged.push(entry), memberOf: (id: string | null) => (id === null || id === "alex" ? { id: "alex" } : null) }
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
    expect(await failure(get("/api/session", { [MEMBER_HEADER]: "nobody" }))).toMatchObject({ status: 400 })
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

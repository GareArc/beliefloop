import { describe, expect, test } from "bun:test"
import { z } from "zod"
import { Access, AnswerKind, ApiError, ApiErrorCode, API_OPERATIONS, type ApiOperations, HttpMethod, ImplementationStatus, MODE_HEADER, operation, type Operations } from "@beliefloop/contracts/http"
import document from "@beliefloop/api/openapi.json"
import { createApi } from "../../src/http/api"
import { fixtureHandlers } from "../../src/http/fixtures"
import { exampleApi, principalOf } from "../identity"
import { requestOf } from "../requests"

// What a planned operation does in a live server, on two operations of this test, so that it holds whatever the product
// still plans.
const PLANNED = {
  readPlan: operation({ method: HttpMethod.Get, path: "/api/plans/:planId", summary: "A plan", status: ImplementationStatus.Planned, params: { planId: z.string().max(5) }, response: z.strictObject({ made: z.literal(false) }) }),
  makePlan: operation({ method: HttpMethod.Post, path: "/api/plans", summary: "Makes one", access: Access.Admin, status: ImplementationStatus.Planned, body: z.strictObject({ name: z.string().min(1) }), response: z.strictObject({ made: z.boolean() }) }),
}
const answers = { readPlan: async () => ({ made: false as const }), makePlan: async () => ({ made: true }) }
const serve = (mode: "live" | "replay" | "fixture", role: "admin" | "member" | null = "admin", handlers: object = answers) =>
  createApi(PLANNED, handlers as typeof answers, {
    ...exampleApi(),
    log: () => {},
    mode,
    publicOrigin: "https://beliefloop.example.com",
    authenticate: async () => {
      if (role === null) throw new ApiError(ApiErrorCode.Unauthenticated, "Sign in")
      return principalOf("alex", role)
    },
  })
const outcome = async (response: Response | Promise<Response>) => {
  const settled = await response
  return { status: settled.status, mode: settled.headers.get(MODE_HEADER), body: await settled.json() }
}
const post = (body: string, headers = {}) => new Request("http://local/api/plans", { method: "POST", body, headers: { "Content-Type": "application/json", ...headers } })
const PENDING = { status: 501, body: { error: { code: "not_implemented", message: "Feature pending", retryable: false } } }

describe("a planned operation", () => {
  test("a live and a replay server refuse it with 501, also if somebody gave them an answer", async () => {
    for (const mode of ["live", "replay"] as const) {
      expect(await outcome(serve(mode).request("/api/plans/one"))).toEqual({ ...PENDING, mode })
      expect(await outcome(serve(mode, "admin", {}).request(post('{"name":"x"}')))).toEqual({ ...PENDING, mode })
    }
  })

  test("only a fixture server answers it, and it says that it is one", async () => {
    expect(await outcome(serve("fixture").request("/api/plans/one"))).toEqual({ status: 200, mode: "fixture", body: { made: false } })
  })

  test("the session, the permission, the origin and the input are checked first", async () => {
    expect((await serve("live", null).request("/api/plans/one")).status).toBe(401)
    expect(await outcome(serve("live", "member").request(post('{"name":"x"}')))).toMatchObject({ status: 403 })
    expect(await outcome(serve("live").request(post('{"name":"x"}', { Origin: "https://evil.example.com" })))).toMatchObject({ status: 403 })
    expect(await outcome(serve("live").request(post('{"name":""}')))).toMatchObject({ status: 400 })
    expect(await outcome(serve("live").request("/api/plans/too-long"))).toMatchObject({ status: 400 })
  })
})

// Every operation of the product that is planned. There can be none.
const PRODUCT: Operations = API_OPERATIONS
const names = (Object.keys(API_OPERATIONS) as (keyof ApiOperations)[]).filter(name => PRODUCT[name]!.status === ImplementationStatus.Planned)
describe.each(names)("the planned %s", name => {
  const { method, access, answers } = API_OPERATIONS[name]
  const live = (role: "admin" | "member" | null) =>
    createApi(API_OPERATIONS, fixtureHandlers, {
      ...exampleApi(),
      log: () => {},
      publicOrigin: "https://beliefloop.example.com",
      authenticate: async () => {
        if (role === null) throw new ApiError(ApiErrorCode.Unauthenticated, "Sign in")
        return principalOf("alex", role)
      },
    })
  const statusOf = async (role: "admin" | "member" | null, change: (request: Request) => Request = request => request) => (await live(role).fetch(change(requestOf(name)))).status

  test("checks the session, the permission, the origin and the input, and then says in JSON that it is pending", async () => {
    expect(await statusOf(null)).toBe(401)
    if (access === Access.Admin) expect(await statusOf("member")).toBe(403)
    expect(await statusOf(access, request => new Request(`${request.url}${request.url.endsWith("?") ? "" : "&"}typo=1`, request))).toBe(400)
    if (method !== HttpMethod.Get) {
      expect(await statusOf(access, request => new Request(request, { headers: { ...Object.fromEntries(request.headers), Origin: "https://evil.example.com" } }))).toBe(403)
      expect(await statusOf(access, request => new Request(request.url, { method, headers: request.headers, body: '{"typo":1}' }))).toBe(400)
    }
    const response = await live(access).fetch(requestOf(name))
    expect(response.headers.get("Content-Type")).toStartWith("application/json")
    expect({ status: response.status, body: await response.json() }).toEqual(PENDING)
  })

  test("a fixture server answers it in its own kind", async () => {
    const api = createApi(API_OPERATIONS, fixtureHandlers, { ...exampleApi(), log: () => {}, mode: "fixture" })
    const response = await api.fetch(requestOf(name))
    expect(response.status).toBe(200)
    expect(response.headers.get("Content-Type")).toStartWith(answers === AnswerKind.Events ? "text/event-stream" : "application/json")
    await response.body?.cancel()
  })
})

test("the OpenAPI document tells the status of every operation, and only a planned one can answer 501", () => {
  const found = Object.values(document.paths).flatMap(methods => Object.values(methods as object)) as { operationId: string; "x-implementation-status": string; responses: object }[]
  for (const { operationId, responses, ...documented } of found) {
    const status: string = API_OPERATIONS[operationId as keyof typeof API_OPERATIONS]?.status ?? "implemented"
    expect(documented["x-implementation-status"], operationId).toBe(status)
    expect("501" in responses, operationId).toBe(status === "planned")
  }
})

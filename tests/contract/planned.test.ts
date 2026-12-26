import { describe, expect, test } from "bun:test"
import { z } from "zod"
import { Access, ApiError, ApiErrorCode, API_OPERATIONS, HttpMethod, ImplementationStatus, MODE_HEADER, operation } from "../../contracts/http"
import document from "../../openapi/openapi.json"
import { createApi } from "../../src/http/api"
import { exampleApi, principalOf } from "../identity"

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

test("the OpenAPI document tells the status of every operation, and only a planned one can answer 501", () => {
  const found = Object.values(document.paths).flatMap(methods => Object.values(methods as object)) as { operationId: string; "x-implementation-status": string; responses: object }[]
  for (const { operationId, responses, ...documented } of found) {
    const status: string = API_OPERATIONS[operationId as keyof typeof API_OPERATIONS]?.status ?? "implemented"
    expect(documented["x-implementation-status"], operationId).toBe(status)
    expect("501" in responses, operationId).toBe(status === "planned")
  }
})

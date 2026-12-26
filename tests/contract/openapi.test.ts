import { expect, test } from "bun:test"
import type { z } from "zod"
import { Access, API_ERROR_STATUS, API_OPERATIONS, type ApiOperations, AUTH_EXCHANGES, errorsOf, SESSION_COOKIE } from "../../contracts/http"
import type { operations } from "../../openapi/api"
import document from "../../openapi/openapi.json"
import { createApi } from "../../src/http/api"
import { fixtureHandlers } from "../../src/http/fixtures"
import { exampleApi } from "../identity"

type Operation = { operationId: string; parameters: { $ref?: string; name: string; in: string; required?: boolean; schema: object }[]; requestBody?: unknown; security?: object[]; responses: Record<string, { content?: object; headers?: Record<string, object>; $ref?: string }>; "x-access"?: string }
const documented = Object.entries(document.paths).flatMap(([path, methods]) => Object.entries(methods as unknown as Record<string, Operation>).map(([method, operation]) => ({ path, method, ...operation })))
const parameter = (id: string, name: string) => documented.find(({ operationId }) => operationId === id)?.parameters.find(candidate => candidate.name === name)

// Checked by the compiler: what the contract answers fits the generated type of each operation. That the files are up
// to date is checked by `bun run docs:api --check`.
type Contract = { [K in keyof ApiOperations]: z.output<ApiOperations[K]["response"]> }
// Of an operation that answers with events, the schema is that of one event.
type ContentOf<T> = T extends { "application/json": infer Json } ? Json : T extends { "text/event-stream": infer Event } ? Event : never
type Generated = { [K in keyof ApiOperations]: ContentOf<operations[K]["responses"][200]["content"]> }
type Fits<A, B> = [A] extends [B] ? true : false

test("the generated types agree with the contract in both directions", () => {
  const agree: [Fits<Contract, Generated>, Fits<Generated, Contract>] = [true, true]
  expect(agree).toEqual([true, true])
})

test("it holds every operation once, with its route and its body", () => {
  const expected = Object.entries({ ...API_OPERATIONS, ...AUTH_EXCHANGES }).map(([name, { method, path }]) => ({ name, method: method.toLowerCase(), path: path.replace(/:(\w+)/g, "{$1}"), hasBody: method !== "GET" }))
  const found = documented.map(({ operationId: name, method, path, requestBody }) => ({ name, method, path, hasBody: requestBody !== undefined }))
  expect(found.toSorted((a, b) => (a.name < b.name ? -1 : 1))).toEqual(expected.toSorted((a, b) => (a.name < b.name ? -1 : 1)))
})

test("every operation needs the session cookie, apart from the steps of the sign-in", () => {
  expect(document.components.securitySchemes.session).toMatchObject({ type: "apiKey", in: "cookie", name: SESSION_COOKIE })
  expect(document.security).toEqual([{ session: [] }])
  const open = documented.filter(({ security }) => security?.length === 0).map(({ operationId }) => operationId)
  expect(open.toSorted()).toEqual(Object.keys(AUTH_EXCHANGES).toSorted())
  expect(documented.filter(({ security }) => security !== undefined && security.length > 0)).toEqual([])
  expect(JSON.stringify(document).toLowerCase()).not.toContain("x-member-id")
  expect(documented.filter(operation => operation["x-access"] === Access.Admin).map(({ operationId }) => operationId).toSorted()).toEqual(
    Object.entries(API_OPERATIONS).filter(([, { access }]) => access === Access.Admin).map(([name]) => name).toSorted(),
  )
})

test("an operation names exactly the answers that it can give", () => {
  for (const [name, definition] of Object.entries(API_OPERATIONS)) {
    const { responses } = documented.find(({ operationId }) => operationId === name)!
    expect(Object.keys(responses).map(Number), name).toEqual([200, ...errorsOf(definition).map(code => API_ERROR_STATUS[code])].toSorted((a, b) => a - b))
  }
  for (const [name, { status }] of Object.entries(AUTH_EXCHANGES)) {
    const answer = documented.find(({ operationId }) => operationId === name)!.responses[status]!
    expect(answer.content, name).toBeUndefined()
    expect(Object.keys(answer.headers!), name).toEqual(status === 302 ? ["Set-Cookie", "Location"] : ["Set-Cookie"])
  }
})

test("it needs no other file", () => {
  const refs = [...JSON.stringify(document).matchAll(/"\$ref":"([^"]+)"/g)].map(match => match[1]!)
  expect(refs.length).toBeGreaterThan(0)
  for (const ref of new Set(refs)) {
    expect(ref).toStartWith("#/")
    const target = ref.slice(2).split("/").reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], document)
    expect(target, ref).toBeDefined()
  }
})

test("a parameter says what the server accepts", () => {
  expect(parameter("listFindings", "limit")).toMatchObject({ in: "query", schema: { type: "integer", minimum: 1, maximum: 200, default: 50 } })
  expect(parameter("listFindings", "unread")).toMatchObject({ schema: { type: "string", enum: ["true", "false"] } })
  expect(parameter("search", "q")).toMatchObject({ required: true })
  expect(parameter("listFindings", "limit")?.required ?? false).toBe(false)
  expect(parameter("getBelief", "beliefKey")).toMatchObject({ in: "path", required: true, description: "An exact revision, `<belief_id>@<revision>`" })
})

test("a server hands it out unchanged, and only if it has one", async () => {
  const options = { log: () => undefined, ...exampleApi() }
  const get = async (served?: object) => createApi(API_OPERATIONS, fixtureHandlers, { ...options, document: served }).fetch(new Request("http://local/api/openapi.json"))
  const response = await get(document)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual(document as never)
  expect((await get()).status).toBe(404)
})

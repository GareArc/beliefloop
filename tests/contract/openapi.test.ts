import { expect, test } from "bun:test"
import type { z } from "zod"
import { Access, API_ERROR_STATUS, API_OPERATIONS, type ApiOperations, AUTH_EXCHANGES, errorsOf, type Exchange, SESSION_COOKIE, SETUP_COOKIE } from "../../contracts/http"
import type { operations } from "../../openapi/api"
import { EXCHANGE_EXAMPLES } from "../../contracts/http/examples"
import document from "../../openapi/openapi.json"
import { createApi } from "../../src/http/api"
import { fixtureHandlers } from "../../src/http/fixtures"
import { exampleApi } from "../identity"

type Operation = { operationId: string; parameters: { $ref?: string; name: string; in: string; required?: boolean; schema: object }[]; requestBody?: unknown; security?: object[]; responses: Record<string, { content?: object; headers?: Record<string, object>; $ref?: string }>; "x-access"?: string }
const documented = Object.entries(document.paths).flatMap(([path, methods]) => Object.entries(methods as unknown as Record<string, Operation>).map(([method, operation]) => ({ path, method, ...operation })))
const EXCHANGES = Object.entries<Exchange<any, any, any>>(AUTH_EXCHANGES)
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

test("every operation needs the session cookie, apart from the steps that lead to one", () => {
  expect(document.components.securitySchemes.session).toMatchObject({ type: "apiKey", in: "cookie", name: SESSION_COOKIE })
  expect(document.security).toEqual([{ session: [] }])
  expect(document.components.securitySchemes.setup).toMatchObject({ type: "apiKey", in: "cookie", name: SETUP_COOKIE })
  // Only a step of the sign-in or of the setup says something else, and each names who it is for.
  const SECURITY = { anyone: [], setup: [{ setup: [] }], admin: [{ session: [] }] }
  const special = documented.filter(({ security }) => security !== undefined).map(({ operationId, security }) => [operationId, security] as const)
  expect(Object.fromEntries(special)).toEqual(Object.fromEntries(EXCHANGES.map(([name, { admits }]) => [name, SECURITY[admits]])))
  // Written out, so that nobody opens another one by accident.
  expect(EXCHANGES.filter(([, { admits }]) => admits === "anyone").map(([name]) => name)).toEqual(["signIn", "completeSignIn", "signOut", "getSetupStatus", "redeemSetupCode"])
  expect(JSON.stringify(document).toLowerCase()).not.toContain("x-member-id")
  expect(documented.filter(operation => operation["x-access"] === Access.Admin).map(({ operationId }) => operationId).toSorted()).toEqual(
    [...Object.entries(API_OPERATIONS).filter(([, { access }]) => access === Access.Admin), ...EXCHANGES.filter(([, { admits }]) => admits === "admin")].map(([name]) => name).toSorted(),
  )
})

test("an operation names exactly the answers that it can give", () => {
  for (const [name, definition] of Object.entries(API_OPERATIONS)) {
    const { responses } = documented.find(({ operationId }) => operationId === name)!
    expect(Object.keys(responses).map(Number), name).toEqual([200, ...errorsOf(definition).map(code => API_ERROR_STATUS[code])].toSorted((a, b) => a - b))
  }
  for (const [name, { status, errors }] of EXCHANGES) {
    const { responses } = documented.find(({ operationId }) => operationId === name)!
    const answer = responses[status]!
    expect(answer.content !== undefined, name).toBe(status === 200)
    for (const code of errors) expect(responses, name).toHaveProperty(String(API_ERROR_STATUS[code]))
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

test("a Belief has one identity: nothing names a revision, a head or an entity that holds a finding beside the Ticket", () => {
  const names = new Set<string>()
  JSON.stringify(document, (key, value) => {
    if (key === "properties") for (const name of Object.keys(value)) names.add(name)
    return value
  })
  expect(names).toContain("belief_id")
  const gone = ["revision", "revisions", "head", "beliefKey", "recorded_at", "retirement_reason", "reviewId", "review_id"]
  expect(gone.filter(name => names.has(name) || documented.some(({ parameters }) => parameters.some(parameter => parameter.name === name)))).toEqual([])
})

test("a parameter says what the server accepts", () => {
  expect(parameter("listFindings", "limit")).toMatchObject({ in: "query", schema: { type: "integer", minimum: 1, maximum: 200, default: 50 } })
  expect(parameter("listFindings", "unread")).toMatchObject({ schema: { type: "string", enum: ["true", "false"] } })
  expect(parameter("search", "q")).toMatchObject({ required: true })
  expect(parameter("listFindings", "limit")?.required ?? false).toBe(false)
  expect(parameter("getBelief", "beliefId")).toMatchObject({ in: "path", required: true, description: "The ID of a Belief" })
})

test("a server hands it out unchanged, and only if it has one", async () => {
  const options = { log: () => undefined, ...exampleApi() }
  const get = async (served?: object) => createApi(API_OPERATIONS, fixtureHandlers, { ...options, document: served }).fetch(new Request("http://local/api/openapi.json"))
  const response = await get(document)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual(document as never)
  expect((await get()).status).toBe(404)
})

test("each step that answers with a body has an example, which its own contract accepts", () => {
  const answering = EXCHANGES.filter(([, { status }]) => status === 200)
  expect(Object.keys(EXCHANGE_EXAMPLES)).toEqual(answering.map(([name]) => name))
  for (const [name, { body, response }] of answering) {
    const example: { body?: unknown; response: unknown } = EXCHANGE_EXAMPLES[name as keyof typeof EXCHANGE_EXAMPLES]
    expect([name, response.parse(example.response)]).toEqual([name, example.response])
    if ("body" in example) expect([name, body.parse(example.body)]).toEqual([name, example.body])
  }
})

import { afterAll, beforeAll, expect, test } from "bun:test"
import createClient from "openapi-fetch"
import type { paths, TicketDetail } from "../../openapi/api"
import document from "../../openapi/openapi.json"

// A client that knows nothing but the folder `openapi/`, against the server that a frontend develops with. It imports no
// contract and no handler on purpose. Everything that the server answers is invented.

let server: ReturnType<typeof Bun.spawn>
let origin = ""
beforeAll(async () => {
  const started = Bun.spawn(["bun", "scripts/serve-fixtures.ts"], { cwd: `${import.meta.dir}/../..`, env: { ...process.env, PORT: "0" }, stdout: "pipe", stderr: "inherit" })
  server = started
  let log = ""
  for await (const text of started.stdout.pipeThrough(new TextDecoderStream())) if ((log += text).includes("api/session")) break
  origin = /http:\/\/127\.0\.0\.1:\d+/.exec(log)![0]
})
afterAll(() => server.kill())

type Documented = {
  operationId: string
  "x-implementation-status": string
  "x-access": string
  tags: string[]
  parameters?: { name: string; in: "path" | "query"; required?: boolean; example?: unknown }[]
  requestBody?: { content: { "application/json": { example?: unknown } } }
  responses: Record<string, unknown>
}
const operations = Object.entries(document.paths).flatMap(([path, methods]) => Object.entries(methods as unknown as Record<string, Documented>).map(([method, operation]) => ({ path, method: method.toUpperCase(), ...operation })))
const own = operations.filter(({ tags }) => !tags.includes("Sign-in"))

async function send({ path, method, parameters = [], requestBody }: (typeof operations)[number], member = "alex") {
  const valued = parameters.filter(({ example }) => example !== undefined)
  const url = valued.filter(each => each.in === "path").reduce((text, { name, example }) => text.replace(`{${name}}`, encodeURIComponent(String(example))), path)
  const query = new URLSearchParams(valued.filter(each => each.in === "query").map(({ name, example }): [string, string] => [name, String(example)]))
  const body = requestBody && { body: JSON.stringify(requestBody.content["application/json"].example), headers: { "Content-Type": "application/json" } }
  const response = await fetch(`${origin}${url}?${query}`, { method, ...body, headers: { "X-Member-Id": member, ...body?.headers } })
  await response.body?.cancel()
  return response.status
}

test("every operation has an example for each part of its request that is required", () => {
  for (const { operationId, parameters = [], requestBody } of own) {
    expect(parameters.filter(({ required, example }) => required && example === undefined).map(({ name }) => name), operationId).toEqual([])
    if (requestBody) expect(requestBody.content["application/json"].example, operationId).toBeDefined()
  }
})

// Before anything is written, because one of the documented writes makes this member an Admin.
test("a member is refused what the document keeps for an Admin", async () => {
  for (const each of own.filter(operation => operation["x-access"] === "admin")) expect([each.operationId, await send(each, "robin")]).toEqual([each.operationId, 403])
}, 30_000)

test("the documented request of every operation is answered, and a planned one like any other", async () => {
  // Reads first, because the server keeps what is written.
  const reads = own.filter(({ method }) => method === "GET")
  for (const each of reads) expect([each.operationId, await send(each)]).toEqual([each.operationId, 200])
  for (const each of own.filter(({ method }) => method !== "GET")) {
    const status = await send(each)
    // An earlier write can stand in the way of a later one, for example of the second resolution of a Ticket.
    expect([200, 404, 409], each.operationId).toContain(status)
    expect(each.responses, each.operationId).toHaveProperty(String(status))
  }
}, 30_000)

test("the generated types carry a workflow: read a finding, discuss it and administer the workspace", async () => {
  const client = createClient<paths>({ baseUrl: origin })
  const { data: findings, response } = await client.GET("/api/findings", { params: { query: { status: "open" } } })
  expect(response.headers.get("X-Execution-Mode")).toBe("fixture")
  const ticketId = findings!.items[0]!.id
  const { data: ticket } = await client.GET("/api/tickets/{ticketId}", { params: { path: { ticketId } } })
  const detail: TicketDetail = ticket!
  const { data: commented } = await client.POST("/api/tickets/{ticketId}/comments", { params: { path: { ticketId } }, body: { text: "From a generated client." } })
  expect(commented!.discussion.length).toBe(detail.discussion.length + 1)

  const { data: workspace } = await client.GET("/api/workspace")
  const change = { expectedVersion: workspace!.version, name: "Renamed by a generated client" }
  expect((await client.PATCH("/api/workspace", { body: change })).data!.name).toBe(change.name)
  const { error } = await client.PATCH("/api/workspace", { body: change })
  expect(error!.error.code).toBe("conflict")

  const { data: capabilities } = await client.GET("/api/capabilities")
  expect(capabilities!.features.find(({ id }) => id === "analytics")!.supported).toBe("none")
  const overview = await client.GET("/api/analytics/overview", { params: { query: { from: "2026-12-14T00:00:00.000Z", to: "2026-12-21T00:00:00.000Z" } } })
  expect(overview.error).toBeUndefined()
  expect(overview.data!.now.tickets.open).toBeGreaterThan(0)
})

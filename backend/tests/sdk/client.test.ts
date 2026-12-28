import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Socket } from "bun"
import * as sdk from "../../../openapi"
import document from "@beliefloop/api/openapi.json"
import * as generated from "../../../openapi/sdk"
import { streamed } from "../../../openapi/stream"

// A client that knows nothing but the folder `openapi/`, against the server that a frontend develops with. It imports no
// contract and no handler on purpose. Everything that the server answers is invented.

// Nobody calls this. It tells `bun test --changed` what the process below depends on.
export const spawned = () => import("../../scripts/serve-fixtures")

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

const clientOf = (baseUrl: string, headers = {}) => sdk.createClient(sdk.createConfig({ baseUrl, headers: { "X-Member-Id": "alex", ...headers } }))

test("a refusal is an `error` with the code of the contract, and `throwOnError` throws the same", async () => {
  const robin = clientOf(origin, { "X-Member-Id": "robin" })
  const { data, error, response } = await sdk.updateWorkspace({ client: robin, body: { expectedVersion: 1, name: "x" } })
  expect([data, response!.status, error!.error.code]).toEqual([undefined, 403, "forbidden"])
  const tooMany = await sdk.listFindings({ client: robin, query: { limit: 9999 } })
  expect([tooMany.response!.status, tooMany.error!.error.code]).toEqual([400, "invalid_input"])
  await expect(sdk.listFindings({ client: robin, query: { limit: 9999 }, throwOnError: true })).rejects.toEqual(tooMany.error!)
})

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

const isStream = ({ responses }: Documented) => "text/event-stream" in ((responses["200"] as { content?: object } | undefined)?.content ?? {})
// Each operation but a streamed one, which has tests of its own. The four steps that only redirect a browser are no calls.
const called = own.filter(operation => !isStream(operation))
test("the function of every operation sends what the document says", async () => {
  type Sent = { path: string; query: object; body: unknown; method: string }
  const sent: Sent[] = []
  const recording = async (request: Request) => {
    const { pathname, searchParams } = new URL(request.url)
    const text = await request.text()
    sent.push({ method: request.method, path: pathname, query: Object.fromEntries(searchParams), body: text ? JSON.parse(text) : undefined })
    return Response.json({})
  }
  const client = sdk.createClient(sdk.createConfig({ baseUrl: "http://local", fetch: recording as typeof fetch }))
  const functions = sdk as unknown as Record<string, (options: object) => Promise<unknown>>
  expect(operations.map(({ operationId }) => operationId).filter(name => typeof functions[name] !== "function")).toEqual([])
  for (const { operationId, method, path, parameters = [], requestBody } of called) {
    const valued = (place: string) => Object.fromEntries(parameters.filter(each => each.in === place && each.example !== undefined).map(({ name, example }) => [name, example]))
    const body = requestBody?.content["application/json"].example
    await functions[operationId]!({ client, path: valued("path"), query: valued("query"), body })
    const expected: Sent = {
      method,
      path: Object.entries(valued("path")).reduce((text, [name, value]) => text.replace(`{${name}}`, encodeURIComponent(String(value))), path),
      query: Object.fromEntries(Object.entries(valued("query")).map(([name, value]) => [name, String(value)])),
      body,
    }
    expect([operationId, sent.at(-1)]).toEqual([operationId, expected])
  }
  expect(sent.length).toBe(called.length)
})

test("the functions carry a workflow: read a finding, discuss it and administer the workspace", async () => {
  const client = clientOf(origin)
  const { data: findings, response } = await sdk.listFindings({ client, query: { status: "open" } })
  expect(response!.headers.get("X-Execution-Mode")).toBe("fixture")
  const path = { ticketId: findings!.items[0]!.id }
  const { data: ticket } = await sdk.getTicket({ client, path })
  const detail: sdk.TicketDetail = ticket!
  const { data: commented } = await sdk.addComment({ client, path, body: { text: "From a generated client." } })
  expect(commented!.discussion.length).toBe(detail.discussion.length + 1)

  const { data: workspace } = await sdk.getWorkspace({ client })
  const body = { expectedVersion: workspace!.version, name: "Renamed by a generated client" }
  expect((await sdk.updateWorkspace({ client, body })).data!.name).toBe(body.name)
  const { error } = await sdk.updateWorkspace({ client, body })
  expect(error!.error.code).toBe("conflict")

  const { data: capabilities } = await sdk.getCapabilities({ client })
  expect(capabilities!.features.find(({ id }) => id === "analytics")!.supported).toBe("all")
  const overview = await sdk.getAnalyticsOverview({ client, query: { from: "2026-12-14T00:00:00.000Z", to: "2026-12-21T00:00:00.000Z" } })
  expect(overview.error).toBeUndefined()
  expect(overview.data!.now.tickets.open).toBeGreaterThan(0)
})

test("an answer without a body, no server and a cancelled request", async () => {
  const left = await sdk.signOut({ client: clientOf(origin, { Origin: origin }), body: {} })
  expect([left.response!.status, left.error]).toEqual([204, undefined])
  const nobody = await sdk.getSession({ client: clientOf("http://127.0.0.1:9") })
  expect([nobody.data, nobody.response]).toEqual([undefined, undefined])
  expect(nobody.error).toBeInstanceOf(Error)
  const cancelled = await sdk.getSession({ client: clientOf(origin), signal: AbortSignal.abort() })
  expect(cancelled.error).toMatchObject({ name: "AbortError" })
})

// Whatever comes over the wire, byte for byte, because `Bun.serve` hides how a connection ends.
async function answering(run: (origin: string, state: { requests: string[]; closed: Promise<void> }) => Promise<void>, answer: (socket: Socket) => Promise<unknown> | unknown) {
  const { promise: closed, resolve } = Promise.withResolvers<void>()
  const requests: string[] = []
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data: (socket, text) => void (requests.push(String(text)), answer(socket)), close: () => resolve() } })
  try {
    await run(`http://127.0.0.1:${listener.port}`, { requests, closed })
  } finally {
    listener.stop(true)
  }
}
const HEAD = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n"
const chunk = (text: string) => `${Buffer.byteLength(text).toString(16)}\r\n${text}\r\n`
const delta = (text: string) => `event: delta\ndata: ${JSON.stringify({ type: "delta", text })}\n\n`

type Events = AsyncGenerator<sdk.AssistantEvent, void, undefined>
describe("a streamed answer", () => {
  test("no function of the package is one that sends its request again after a lost connection", () => {
    const functionOf = (from: object, name: string) => (from as Record<string, unknown>)[name]
    const names = operations.filter(isStream).map(({ operationId }) => operationId)
    expect(names).toContain("askAssistant")
    expect(names.filter(name => functionOf(sdk, name) === functionOf(generated, name))).toEqual([])
  })

  test("works for a read as for a write", async () => {
    type Watched = { type: "progress"; percent: number } | { type: "completed" }
    const watch = streamed<{ url: "/api/watch" }, { 200: Watched }, { 404: { error: { code: string } } }>(options => (options.client ?? sdk.client).sse.get({ url: "/api/watch", ...options }))
    const sent: string[] = []
    const answer = async (request: Request) => {
      sent.push(`${request.method} ${new URL(request.url).pathname}`)
      return new Response('data: {"type":"progress","percent":5}\n\ndata: {"type":"completed"}\n\n', { headers: { "Content-Type": "text/event-stream" } })
    }
    const { data } = await watch({ client: sdk.createClient({ baseUrl: "http://local", fetch: answer as typeof fetch }) })
    expect(await Array.fromAsync(data!)).toEqual([{ type: "progress", percent: 5 }, { type: "completed" }])
    expect(sent).toEqual(["GET /api/watch"])
  })

  const question = { path: { conversationId: "conversation-1" }, body: { text: "Is there a limit?" } }
  const ask = async (baseUrl: string, signal?: AbortSignal) => (await sdk.askAssistant({ client: clientOf(baseUrl, { Cookie: "beliefloop_session=s" }), ...question, signal })).data!

  test("hands out each event of the server and ends with its last one", async () => {
    const types = new Set<string>()
    let last = ""
    const { data: conversation } = await sdk.createConversation({ client: clientOf(origin), body: {} })
    const { data } = await sdk.askAssistant({ client: clientOf(origin), path: { conversationId: conversation!.conversation.id }, body: question.body })
    for await (const { type } of data!) types.add((last = type))
    expect([types.has("started"), types.has("delta"), last]).toEqual([true, true, "completed"])
  })

  test("a refusal is an `error` before the first event, and is asked once", async () => {
    const body = JSON.stringify({ error: { code: "unauthenticated", message: "No", retryable: false } })
    await answering(
      async (origin, { requests }) => {
        const { data, error, response } = await sdk.askAssistant({ client: clientOf(origin), ...question })
        expect([data, error!.error.code, response!.status, requests.length]).toEqual([undefined, "unauthenticated", 401, 1])
        const refusal = { error: { code: "unauthenticated" } }
        await expect(sdk.askAssistant({ client: clientOf(origin), ...question, throwOnError: true })).rejects.toMatchObject(refusal)
        await expect(sdk.askAssistant({ client: sdk.createClient({ baseUrl: origin, throwOnError: true }), ...question })).rejects.toMatchObject(refusal)
        expect(requests.length).toBe(3)
      },
      socket => socket.write(`HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`),
    )
  })

  test("does not wait for the end, and reads a character that arrives in two pieces", async () => {
    const bytes = Buffer.from(delta("Größe"))
    const middle = bytes.indexOf("ö") + 1
    const { promise: read, resolve } = Promise.withResolvers<void>()
    await answering(
      async origin => {
        const events = await ask(origin)
        expect((await events.next()).value).toEqual({ type: "delta", text: "Größe" })
        resolve()
        await expect(events.next()).rejects.toBeInstanceOf(sdk.StreamInterruptedError)
      },
      async socket => {
        socket.write(`${HEAD}${chunk(": keep-alive\n\n")}${bytes.length.toString(16)}\r\n`)
        socket.write(bytes.subarray(0, middle))
        await Bun.sleep(20)
        socket.write(Buffer.concat([bytes.subarray(middle), Buffer.from("\r\n")]))
        await read
        // It ends in good order, and still without a last event.
        socket.write("0\r\n\r\n")
      },
    )
  })

  test("a lost connection rejects, and the question is not asked again", async () => {
    await answering(
      async (origin, { requests }) => {
        const events = await ask(origin)
        expect((await events.next()).value).toEqual({ type: "delta", text: "a" })
        await expect(events.next()).rejects.toThrow()
        await Bun.sleep(50)
        expect(requests.length).toBe(1)
        expect(requests[0]).toStartWith("POST /api/me/assistant/conversations/conversation-1/messages ")
        expect(requests[0]).toContain("beliefloop_session=s")
      },
      async socket => {
        socket.write(`${HEAD}${chunk(delta("a"))}`)
        await Bun.sleep(20)
        socket.terminate()
      },
    )
  })

  test("a caller who cancels closes the connection", async () => {
    await answering(
      async (origin, { closed }) => {
        const controller = new AbortController()
        const events = await ask(origin, controller.signal)
        await events.next()
        const next = events.next()
        controller.abort()
        await expect(next).rejects.toMatchObject({ name: "AbortError" })
        await closed
      },
      socket => socket.write(`${HEAD}${chunk(delta("a"))}`),
    )
  })

  // Without a socket, because the `fetch` of Bun 1.3 keeps the connection of a cancelled body. Browsers and Node close it.
  test.each([
    ["in the loop", async (events: Events) => { for await (const _ of events) break }],
    ["before the first event", async (events: Events) => void (await events.return())],
    ["while the next event is awaited", async (events: Events) => {
      await events.next()
      const next = events.next()
      await events.return()
      expect(await next).toEqual({ done: true, value: undefined })
    }],
  ])("a caller who leaves %s cancels the body", async (_, leave) => {
    let isCancelled = false
    const body = new ReadableStream({ start: controller => controller.enqueue(new TextEncoder().encode(delta("a"))), cancel: () => void (isCancelled = true) })
    const client = sdk.createClient({ fetch: (async () => new Response(body, { headers: { "Content-Type": "text/event-stream" } })) as unknown as typeof fetch, baseUrl: "http://local" })
    const { data } = await sdk.askAssistant({ client, ...question })
    await leave(data!)
    expect(isCancelled).toBe(true)
    expect(await data!.next()).toEqual({ done: true, value: undefined })
  })
})

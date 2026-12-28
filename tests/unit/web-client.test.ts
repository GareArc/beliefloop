import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test"
import { AnswerKind, API_OPERATIONS, ApiError, ApiErrorCode, type ApiOperations, type AssistantEvent, BeliefKeyParam, eventText, SIMULATED_MEMBER_HEADER } from "../../contracts/http"
import { EXAMPLES } from "../../contracts/http/examples"
import { createApi } from "../../src/http/api"
import { fixtureHandlers } from "../../src/http/fixtures"
import { exampleApi } from "../identity"

// The web project has its own compiler settings, so its modules are loaded by name here and their types are not checked.
type Options = { signal?: AbortSignal; memberId?: string | null }
type Call = (input?: object, options?: Options) => Promise<unknown>
// The address of the page, which the client reads while it is loaded.
Object.assign(globalThis, { location: { origin: "http://local" } })
const { api, eventsOf, signOut } = (await import(`${import.meta.dir}/../../web/src/api/client.ts`)) as {
  api: Record<keyof ApiOperations, Call>
  eventsOf(name: keyof ApiOperations, input: object, options?: Options): AsyncGenerator<AssistantEvent>
  signOut(): Promise<void>
}
const { uniqueBy } = (await import(`${import.meta.dir}/../../web/src/api/hooks.ts`)) as { uniqueBy<T>(items: T[], idOf: (item: T) => string): T[] }
Reflect.deleteProperty(globalThis, "location")

const conflict = async () => {
  throw new ApiError(ApiErrorCode.Conflict, "It is resolved")
}
const seen: Request[] = []
const server = createApi(API_OPERATIONS, { ...fixtureHandlers, resolveTicket: conflict }, { mode: "fixture", log: () => undefined, ...exampleApi() })
let answer: (request: Request) => Response | Promise<Response> = request => server.fetch(request)
const fetching = spyOn(globalThis, "fetch")

beforeAll(() => {
  fetching.mockImplementation((async (request: Request) => {
    seen.push(request)
    return answer(request)
  }) as unknown as typeof fetch)
})
afterAll(() => fetching.mockRestore())

const isStream = (name: keyof ApiOperations) => API_OPERATIONS[name].answers === AnswerKind.Events
const names = (Object.keys(API_OPERATIONS) as (keyof ApiOperations)[]).filter(name => name !== "resolveTicket" && !isStream(name))
test.each(names)("%s: the client sends its example and reads the answer", async name => {
  const { params, response, ...rest } = EXAMPLES[name]
  // A caller passes a Belief as a reference and not as text.
  const values = params && "beliefId" in params ? { beliefId: BeliefKeyParam.parse(params.beliefId) } : params
  expect(await api[name]({ params: values, ...rest })).toEqual(response as never)
})

test("sends the member, a flag as text and a document name as one segment", async () => {
  await api.listFindings({ query: { unread: true, text: undefined, limit: 20 } }, { memberId: "alex" })
  expect(seen.at(-1)!.headers.get(SIMULATED_MEMBER_HEADER)).toBe("alex")
  expect(new URL(seen.at(-1)!.url).search).toBe("?unread=true&limit=20")
  await api.getDocument({ params: { document: "docs/规则 100%.md" } }).catch(() => undefined)
  expect(new URL(seen.at(-1)!.url).pathname).toBe("/api/documents/docs%2F%E8%A7%84%E5%88%99%20100%25.md")
})

test("maps every kind of failure to one error", async () => {
  await expect(api.resolveTicket({ params: { ticketId: "ticket-1" }, body: { conclusion: "x" } })).rejects.toMatchObject({ status: 409, code: "conflict", retryable: false, message: "It is resolved" })
  await expect(api.getSession({}, { memberId: "nobody" })).rejects.toMatchObject({ status: 400, code: "invalid_input" })
  answer = () => new Response("<html>", { status: 502 })
  await expect(api.getSession()).rejects.toMatchObject({ status: 502, code: "network", retryable: true })
  answer = () => Response.json({ mode: "live" })
  await expect(api.getSession()).rejects.toMatchObject({ code: "contract", retryable: false })
  answer = () => Promise.reject(new TypeError("refused"))
  await expect(api.getSession()).rejects.toMatchObject({ status: 0, code: "network", retryable: true })
  answer = () => new Response("<html>")
  await expect(api.getSession()).rejects.toMatchObject({ status: 200, code: "contract", retryable: false })
  const reason = new DOMException("left", "AbortError")
  answer = () => Promise.reject(reason)
  await expect(api.getSession({}, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason)
})

test("signs out with a request that no other site can send, and says when that failed", async () => {
  answer = () => new Response(null, { status: 204 })
  await signOut()
  const { method, url, headers } = seen.at(-1)!
  expect([method, url, headers.get("Content-Type")]).toEqual(["POST", "http://local/api/auth/logout", "application/json"])
  answer = () => new Response(null, { status: 403 })
  await expect(signOut()).rejects.toMatchObject({ status: 403 })
  answer = () => Promise.reject(new TypeError("refused"))
  await expect(signOut()).rejects.toMatchObject({ status: 0, code: "network" })
})

describe("an answer that arrives in events", () => {
  const { params, body, response: events } = EXAMPLES.askAssistant
  const input = { params: params!, body: body! }
  const all = async (options?: Options) => {
    const read: AssistantEvent[] = []
    for await (const event of eventsOf("askAssistant", input, options)) read.push(event)
    return read
  }
  // Pieces that end anywhere, also in the middle of a character.
  const pieces = (text: string, size: number, end?: Error) => {
    const bytes = new TextEncoder().encode(text)
    let at = 0
    const pull = (controller: ReadableStreamDefaultController<Uint8Array>) => {
      if (at < bytes.length) controller.enqueue(bytes.slice(at, (at += size)))
      else if (end) controller.error(end)
      else controller.close()
    }
    return () => new Response(new ReadableStream({ pull }), { headers: { "Content-Type": "text/event-stream" } })
  }
  const text = events.map(eventText).join("")

  test("`api` leaves it out, and `eventsOf` reads what the server sends", async () => {
    expect("askAssistant" in api).toBe(false)
    answer = request => server.fetch(new Request(request))
    expect(await all({ memberId: "alex" })).toEqual(events as AssistantEvent[])
    expect(seen.at(-1)!.headers.get(SIMULATED_MEMBER_HEADER)).toBe("alex")
    expect(await seen.at(-1)!.json()).toEqual(body!)
  })

  test("reads it whatever the pieces are, and skips what only keeps the connection open", async () => {
    const said: AssistantEvent = { type: "delta", text: "Größe: 50 MB → 文件\n\ndata: no" }
    for (const size of [1, 7, 100_000]) {
      answer = pieces(`: keep-alive\n\n${eventText(events[0]!)}: keep-alive\n\n${eventText(said)}${eventText(events.at(-1)!)}`, size)
      expect(await all()).toEqual([events[0], said, events.at(-1)] as AssistantEvent[])
    }
  })

  test("a refusal rejects before the first event, like that of every other operation", async () => {
    answer = () => Response.json({ error: { code: "not_implemented", message: "Feature pending", retryable: false } }, { status: 501 })
    await expect(all()).rejects.toMatchObject({ status: 501, code: "not_implemented", retryable: false })
    answer = () => Promise.reject(new TypeError("refused"))
    await expect(all()).rejects.toMatchObject({ status: 0, code: "network" })
  })

  test("a stream that is cut off or breaks the contract is no answer", async () => {
    answer = pieces(text.slice(0, -5), 50)
    await expect(all()).rejects.toMatchObject({ code: "network" })
    answer = pieces(text.slice(0, 200), 50, new TypeError("terminated"))
    await expect(all()).rejects.toMatchObject({ code: "network" })
    for (const broken of ['data: {"type":"delta"}\n\n', "data: <html>\n\n"]) {
      answer = pieces(broken, 50)
      await expect(all()).rejects.toMatchObject({ code: "contract" })
    }
  })

  test("a caller can leave at any time", async () => {
    const reason = new DOMException("left", "AbortError")
    answer = () => Promise.reject(reason)
    await expect(all({ signal: AbortSignal.abort(reason) })).rejects.toBe(reason)
    let isCancelled = false
    answer = () => new Response(new ReadableStream({ start: controller => controller.enqueue(new TextEncoder().encode(text.slice(0, 300))), cancel: () => void (isCancelled = true) }))
    for await (const { type } of eventsOf("askAssistant", input)) {
      expect(type).toBe("started")
      break
    }
    expect(isCancelled).toBe(true)
  })
})

test("keeps the first of two rows with one ID", () => {
  expect(uniqueBy(["a1", "b1", "a2", "c1"], row => row[0]!)).toEqual(["a1", "b1", "c1"])
})

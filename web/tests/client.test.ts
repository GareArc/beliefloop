import {
  AnswerKind,
  API_OPERATIONS,
  type ApiOperations,
  type AssistantEvent,
  BeliefKeyParam,
  eventText,
  SIMULATED_MEMBER_HEADER,
} from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest"

// The typed client against a stand-in that knows the shared contract and nothing of the backend. The real server answers
// the same client in tests/web-client at the root of the repository.

type Options = { signal?: AbortSignal; memberId?: string | null }
type Call = (input?: object, options?: Options) => Promise<unknown>
// The address of the page, which the client reads while it is loaded.
vi.stubGlobal("location", { origin: "http://local" })
const client = await import("@/api/client")
const { uniqueBy } = await import("@/api/hooks")
const { activateSignInSettingsUrl, authSetup, eventsOf, signOut, startSetupSignInUrl } = client
const api = client.api as unknown as Record<keyof ApiOperations, Call>

const NAMES = Object.keys(API_OPERATIONS) as (keyof ApiOperations)[]
const isStream = (name: keyof ApiOperations) => API_OPERATIONS[name].answers === AnswerKind.Events

// Finds the operation of a request, checks what was sent against the contract and answers with the example.
async function answerFromContract(request: Request): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url)
  const parts = pathname.split("/")
  const fits = (path: string) => {
    const pattern = path.split("/")
    return pattern.length === parts.length && pattern.every((part, index) => part.startsWith(":") || part === parts[index])
  }
  const found = NAMES.filter(name => API_OPERATIONS[name].method === request.method && fits(API_OPERATIONS[name].path))
  // A path without a parameter is more exact than one with it.
  const name = found.toSorted((a, b) => API_OPERATIONS[a].path.split(":").length - API_OPERATIONS[b].path.split(":").length)[0]
  if (!name) return Response.json({ error: { code: "not_found", message: "No such operation", retryable: false } }, { status: 404 })
  const { path, query, body, ...rest } = API_OPERATIONS[name]
  const params = Object.fromEntries(
    path.split("/").flatMap((part, index) => (part.startsWith(":") ? [[part.slice(1), decodeURIComponent(parts[index]!)]] : [])),
  )
  if ("params" in rest) rest.params.parse(params)
  query.parse(Object.fromEntries(searchParams))
  if (request.method !== "GET") {
    expect(request.headers.get("Content-Type")).toBe("application/json")
    body.parse(await request.json())
  }
  const { response } = EXAMPLES[name]
  if (!isStream(name)) return Response.json(response)
  return new Response((response as AssistantEvent[]).map(eventText).join(""), { headers: { "Content-Type": "text/event-stream" } })
}

const seen: Request[] = []
let answer: (request: Request) => Response | Promise<Response> = answerFromContract
beforeAll(() => {
  vi.stubGlobal("fetch", async (request: Request) => {
    // The stand-in reads the body, and a test may want to read it too.
    seen.push(request.clone() as Request)
    return answer(request)
  })
})
afterAll(() => {
  vi.unstubAllGlobals()
})

test.each(NAMES.filter(name => !isStream(name)))("%s: the client sends its example and reads the answer", async name => {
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
  answer = () => Response.json({ error: { code: "conflict", message: "It is resolved", retryable: false } }, { status: 409 })
  await expect(api.resolveTicket({ params: { ticketId: "ticket-1" }, body: { conclusion: "x" } })).rejects.toMatchObject({
    status: 409,
    code: "conflict",
    retryable: false,
    message: "It is resolved",
  })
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

describe("an answer that arrives in events", () => {
  const { params, body, response: events } = EXAMPLES.askAssistant
  const input = { params: params!, body: body! }
  const all = async (options?: Options) => {
    const read: AssistantEvent[] = []
    for await (const event of eventsOf("askAssistant", input, options)) read.push(event)
    return read
  }
  const text = events.map(eventText).join("")

  test("`api` leaves it out, and `eventsOf` reads what the server sends", async () => {
    expect("askAssistant" in api).toBe(false)
    answer = answerFromContract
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
    answer = () =>
      new Response(
        new ReadableStream({ start: controller => controller.enqueue(new TextEncoder().encode(text.slice(0, 300))), cancel: () => void (isCancelled = true) }),
      )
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

test("authSetup exchanges validate responses and format navigation URLs", async () => {
  expect(startSetupSignInUrl("/workspace-setup")).toBe("/api/auth/setup/google?returnTo=%2Fworkspace-setup")
  expect(activateSignInSettingsUrl("/settings/sign-in")).toBe("/api/auth/google/activation?returnTo=%2Fsettings%2Fsign-in")

  answer = () =>
    Response.json({
      authentication: "google",
      initialized: false,
      codeRedeemed: false,
      callbackUrl: "https://beliefloop.example.com/api/auth/google/callback",
      problems: [],
    })
  expect(await authSetup.getStatus()).toMatchObject({ initialized: false, codeRedeemed: false })

  answer = () =>
    Response.json({
      purpose: "bootstrap",
      expiresAt: "2026-12-20T10:25:00.000Z",
      signIn: null,
    })
  expect(await authSetup.redeemCode({ code: "abc" })).toMatchObject({ purpose: "bootstrap", signIn: null })
  expect(seen.at(-1)!.headers.get("Content-Type")).toBe("application/json")

  answer = () => Response.json({ error: { code: "forbidden", message: "Bad code", retryable: false } }, { status: 403 })
  await expect(authSetup.redeemCode({ code: "bad" })).rejects.toMatchObject({ status: 403, code: "forbidden" })

  answer = () => Response.json({ broken: true })
  await expect(authSetup.getStatus()).rejects.toMatchObject({ code: "contract" })
})

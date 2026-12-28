import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"
import { AnswerKind, API_OPERATIONS, ApiError, ApiErrorCode, type ApiOperations, type AssistantEvent, BeliefKeyParam, SIMULATED_MEMBER_HEADER } from "../../contracts/http"
import { EXAMPLES } from "../../contracts/http/examples"
import { createApi } from "../../backend/src/http/api"
import { fixtureHandlers } from "../../backend/src/http/fixtures"
import { exampleApi } from "../../backend/tests/identity"

// The typed client of web/ against the real HTTP layer and the fixtures of backend/. It needs both projects installed:
//   bun test tests/web-client
// What the client does on its own is tested in web/tests/client.test.ts.
// The web project has its own compiler settings, so its modules are loaded by name here and their types are not checked.
type Options = { signal?: AbortSignal; memberId?: string | null }
type Call = (input?: object, options?: Options) => Promise<unknown>
// The address of the page, which the client reads while it is loaded.
Object.assign(globalThis, { location: { origin: "http://local" } })
const { api, eventsOf } = (await import(`${import.meta.dir}/../../web/src/api/client.ts`)) as {
  api: Record<keyof ApiOperations, Call>
  eventsOf(name: keyof ApiOperations, input: object, options?: Options): AsyncGenerator<AssistantEvent>
}
Reflect.deleteProperty(globalThis, "location")

const conflict = async () => {
  throw new ApiError(ApiErrorCode.Conflict, "It is resolved")
}
const seen: Request[] = []
const server = createApi(API_OPERATIONS, { ...fixtureHandlers, resolveTicket: conflict }, { mode: "fixture", log: () => undefined, ...exampleApi() })
const fetching = spyOn(globalThis, "fetch")

beforeAll(() => {
  fetching.mockImplementation((async (request: Request) => {
    seen.push(request)
    return server.fetch(new Request(request))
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

test("maps what the server refuses to one error", async () => {
  await expect(api.resolveTicket({ params: { ticketId: "ticket-1" }, body: { conclusion: "x" } })).rejects.toMatchObject({ status: 409, code: "conflict", retryable: false, message: "It is resolved" })
  await expect(api.getSession({}, { memberId: "nobody" })).rejects.toMatchObject({ status: 400, code: "invalid_input" })
})

test("reads an answer in events as the server sends it", async () => {
  const { params, body, response: events } = EXAMPLES.askAssistant
  expect("askAssistant" in api).toBe(false)
  const read: AssistantEvent[] = []
  for await (const event of eventsOf("askAssistant", { params: params!, body: body! }, { memberId: "alex" })) read.push(event)
  expect(read).toEqual(events as AssistantEvent[])
  expect(seen.at(-1)!.headers.get(SIMULATED_MEMBER_HEADER)).toBe("alex")
  expect(await seen.at(-1)!.json()).toEqual(body!)
})

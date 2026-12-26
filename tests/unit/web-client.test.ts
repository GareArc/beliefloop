import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"
import { API_OPERATIONS, ApiError, ApiErrorCode, type ApiOperations, BeliefKeyParam, SIMULATED_MEMBER_HEADER } from "../../contracts/http"
import { EXAMPLES } from "../../contracts/http/examples"
import { createApi } from "../../src/http/api"
import { fixtureHandlers } from "../../src/http/fixtures"
import { exampleApi } from "../identity"

// The web project has its own compiler settings, so its modules are loaded by name here and their types are not checked.
type Call = (input?: object, options?: { signal?: AbortSignal; memberId?: string | null }) => Promise<unknown>
const { api } = (await import(`${import.meta.dir}/../../web/src/api/client.ts`)) as { api: Record<keyof ApiOperations, Call> }
const { uniqueBy } = (await import(`${import.meta.dir}/../../web/src/api/hooks.ts`)) as { uniqueBy<T>(items: T[], idOf: (item: T) => string): T[] }

const conflict = async () => {
  throw new ApiError(ApiErrorCode.Conflict, "It is resolved")
}
const seen: Request[] = []
const server = createApi(API_OPERATIONS, { ...fixtureHandlers, resolveTicket: conflict }, { log: () => undefined, mode: "fixture", ...exampleApi() })
let answer: (request: Request) => Response | Promise<Response> = request => server.fetch(request)
const fetching = spyOn(globalThis, "fetch")

beforeAll(() => {
  fetching.mockImplementation((async (url: string, init: ConstructorParameters<typeof Request>[1]) => {
    const request = new Request(`http://local${url}`, init)
    seen.push(request)
    return answer(request)
  }) as unknown as typeof fetch)
})
afterAll(() => fetching.mockRestore())

const names = (Object.keys(API_OPERATIONS) as (keyof ApiOperations)[]).filter(name => name !== "resolveTicket")
test.each(names)("%s: the client sends its example and reads the answer", async name => {
  const { params, response, ...rest } = EXAMPLES[name]
  // A caller passes an exact revision as a reference and not as text.
  const values = params && "beliefKey" in params ? { beliefKey: BeliefKeyParam.parse(params.beliefKey) } : params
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
  const reason = new DOMException("left", "AbortError")
  answer = () => Promise.reject(reason)
  await expect(api.getSession({}, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason)
})

test("keeps the first of two rows with one ID", () => {
  expect(uniqueBy(["a1", "b1", "a2", "c1"], row => row[0]!)).toEqual(["a1", "b1", "c1"])
})

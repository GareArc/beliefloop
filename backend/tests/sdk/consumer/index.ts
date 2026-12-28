// What somebody outside this repository writes. `package.test.ts` copies this file and `openapi/` to an empty folder,
// compiles both and runs this. Each `@ts-expect-error` fails there as soon as the types allow what it marks.
import { addComment, askAssistant, type AskAssistantData, type AssistantEvent, createClient, createConfig, getAnalyticsOverview, getTicket, listFindings, type NotShown, signOut, type TicketDetail, updateWorkspace } from "@beliefloop/api"

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false
const equal = <A, B>(_: Equal<A, B>) => undefined

const seen: string[] = []
const client = createClient(createConfig({
  baseUrl: "https://beliefs.example.com/base",
  headers: { Cookie: "beliefloop_session=session-1", "X-Trace": "1" },
  fetch: (async (request: Request) => {
    seen.push(`${request.method} ${request.url} ${request.headers.get("X-Trace")} ${request.headers.get("Cookie")} ${await request.text()}`)
    return Response.json({ error: { code: "conflict", message: "Changed", retryable: false } }, { status: 409 })
  }) as typeof fetch,
}))

const { data, error, response } = await getTicket({ client, path: { ticketId: "a/b" } })
equal<typeof data, TicketDetail | undefined>(true)
if (data) {
  equal<typeof data, TicketDetail>(true)
  const status: "open" | "resolved" = data.finding.status
  // Nullable, and not optional.
  equal<null extends typeof data.resolution ? true : false, true>(true)
  // @ts-expect-error a field that the contract does not have
  void [status, data.revision]
} else if (error) {
  equal<(typeof error)["error"]["retryable"], boolean>(true)
  // @ts-expect-error a code that the contract does not have
  void (error.error.code === "teapot")
}
equal<typeof response, Response | undefined>(true)

await listFindings({ client, query: { status: "open", limit: 20, unread: "true" } })
await addComment({ client, path: { ticketId: "1" }, body: { text: "Hello" } })
await updateWorkspace({ client, body: { expectedVersion: 1, name: "New" } })
await signOut({ client, body: {} })
void (async () => {
  const { data } = await getTicket({ client, path: { ticketId: "1" }, throwOnError: true })
  equal<typeof data, TicketDetail>(true)
  const { data: events } = await askAssistant({ client, path: { conversationId: "1" }, body: { text: "Is there a limit?" }, throwOnError: true })
  equal<typeof events, AsyncGenerator<AssistantEvent, void, undefined>>(true)
})().catch(() => undefined)

const wrong = () => [
  // @ts-expect-error the path is required
  getTicket({ client }),
  // @ts-expect-error a path parameter by another name
  getTicket({ client, path: { id: "1" } }),
  // @ts-expect-error a value that the enum does not have
  listFindings({ client, query: { status: "closed" } }),
  // @ts-expect-error a number, not text
  listFindings({ client, query: { limit: "20" } }),
  // @ts-expect-error the body lacks a required field
  addComment({ client, path: { ticketId: "1" }, body: {} }),
  // @ts-expect-error an unknown field
  addComment({ client, path: { ticketId: "1" }, body: { text: "Hello", by: "alex" } }),
  // @ts-expect-error a required query
  getAnalyticsOverview({ client }),
]
void wrong

// One of several shapes, told apart by `type`.
const textOf = (event: AssistantEvent) => {
  if (event.type === "delta") return event.text
  // @ts-expect-error only a delta has a text
  return event.text
}
void textOf
const question: AskAssistantData["body"] = { text: "Is there a limit?" }
const asked = await askAssistant({ client, path: { conversationId: "1" }, body: question })
if (asked.data) for await (const event of asked.data) equal<typeof event, AssistantEvent>(true)
const notShown: NotShown = ["private_reviews"]
void notShown

console.log(JSON.stringify({ seen: seen.filter((line, at) => seen.indexOf(line) === at), code: error?.error.code, status: response?.status, asked: asked.error?.error.code }))

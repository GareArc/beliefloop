import { client as defaultClient } from "./sdk/client.gen.js"
import type { Client } from "./sdk/client/index.js"
import { askAssistant as generated, type Options } from "./sdk/sdk.gen.js"
import type { AskAssistantData, AskAssistantErrors, AssistantEvent } from "./sdk/types.gen.js"

// Exactly one of these ends an answer.
const LAST_EVENTS: ReadonlySet<string> = new Set<AssistantEvent["type"]>(["completed", "interrupted", "failed"])

// The connection was lost before the answer ended. Read the conversation then, and do not ask again: a question costs money.
export class StreamInterruptedError extends Error {
  override name = "StreamInterruptedError"
}

type Asked = { request?: Request; response?: Response } & ({ data: AsyncGenerator<AssistantEvent, void, undefined>; error: undefined } | { data: undefined; error: AskAssistantErrors[keyof AskAssistantErrors] })

// Asks once and hands out each event as it arrives. A refusal is an `error`, like that of every other operation. The
// generated function repeats the request after a lost connection and drops the reason of a refusal. So this one keeps its
// address, headers and authentication, and sends them through the ordinary request of the client.
export async function askAssistant(options: Options<AskAssistantData>): Promise<Asked> {
  const client = options.client ?? defaultClient
  const post = (request: object) => client.post({ url: "", ...request, parseAs: "stream", responseStyle: "fields", throwOnError: false })
  const once = { ...client, sse: { ...client.sse, post } } as unknown as Client
  const { data, ...rest } = (await generated({ ...options, client: once })) as unknown as { data?: ReadableStream<Uint8Array>; error?: AskAssistantErrors[keyof AskAssistantErrors]; request?: Request; response?: Response }
  return (data ? { ...rest, data: eventsOf(data), error: undefined } : { ...rest, data: undefined }) as Asked
}

async function* eventsOf(body: ReadableStream<Uint8Array>): AsyncGenerator<AssistantEvent, void, undefined> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let waiting = ""
  let last = ""
  try {
    while (true) {
      const { done, value } = await reader.read()
      const events = (waiting + decoder.decode(value, { stream: !done })).split("\n\n")
      waiting = events.pop()!
      for (const text of events) {
        const data = text.split("\n").find(line => line.startsWith("data: "))
        // A comment that keeps the connection open.
        if (data === undefined) continue
        const event = JSON.parse(data.slice("data: ".length)) as AssistantEvent
        last = event.type
        yield event
      }
      if (done) break
    }
    if (!LAST_EVENTS.has(last)) throw new StreamInterruptedError("The answer was cut off")
  } finally {
    await reader.cancel().catch(() => {})
  }
}

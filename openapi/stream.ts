import { client as defaultClient } from "./sdk/client.gen.js"
import type { Client, RequestResult, ServerSentEventsResult, TDataShape } from "./sdk/client/index.js"
import type { Options } from "./sdk/sdk.gen.js"

type StreamEvent = { type: string }
type Events<Event> = AsyncGenerator<Event, void, undefined>
type Streamed<Event, Errors, ThrowOnError extends boolean> = Awaited<RequestResult<{ 200: Events<Event> }, Errors, ThrowOnError>>

// Exactly one of these ends every stream of the API.
export const LAST_EVENTS: ReadonlySet<string> = new Set(["completed", "interrupted", "failed"])

// The connection was lost before the last event. Read what was stored then, and do not send the request again: it can
// cost money.
export class StreamInterruptedError extends Error {
  override name = "StreamInterruptedError"
}

// Makes the generated function of an operation that answers with server-sent events send its request once and hand out
// each event as it arrives. A refusal is an `error`, or thrown with `throwOnError`, like that of every other operation.
// By itself the generated function repeats the request after a lost connection and drops the reason of a refusal. So this
// keeps its address, headers and authentication, and sends them through the ordinary request of the client.
export function streamed<Data extends TDataShape, Responses extends Record<number, StreamEvent>, Errors>(generated: (options: Options<Data, boolean>) => Promise<ServerSentEventsResult<Responses>>) {
  type Event = Responses[keyof Responses]
  return async <ThrowOnError extends boolean = false>(options: Options<Data, ThrowOnError>): Promise<Streamed<Event, Errors, ThrowOnError>> => {
    const client = options.client ?? defaultClient
    const methods = Object.keys(client.sse) as (keyof Client["sse"])[]
    const sse = Object.fromEntries(methods.map(method => [method, (request: object) => client[method]({ url: "", ...request, parseAs: "stream", responseStyle: "fields" })]))
    const { data, ...rest } = (await generated({ ...options, client: { ...client, sse } as unknown as Client })) as unknown as { data?: ReadableStream<Uint8Array> }
    return (data ? { ...rest, data: eventsOf(data), error: undefined } : { ...rest, data: undefined }) as Streamed<Event, Errors, ThrowOnError>
  }
}

function eventsOf<Event extends StreamEvent>(body: ReadableStream<Uint8Array>): Events<Event> {
  const reader = body.getReader()
  const close = () => reader.cancel().catch(() => {})
  let hasLeft = false
  async function* read(): Events<Event> {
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
          const event = JSON.parse(data.slice("data: ".length)) as Event
          last = event.type
          yield event
        }
        if (done) break
      }
      if (!hasLeft && !LAST_EVENTS.has(last)) throw new StreamInterruptedError("The answer was cut off")
    } finally {
      await close()
    }
  }
  const events = read()
  const leave = events.return.bind(events)
  // By itself, a generator closes nothing before the first event was asked for, and waits for the next one after that.
  events.return = async value => {
    hasLeft = true
    await close()
    return leave(value)
  }
  return events
}

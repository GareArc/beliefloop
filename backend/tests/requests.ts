import { API_OPERATIONS, type ApiOperations } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"

// The request of the example of an operation.
export function requestOf(name: keyof ApiOperations, base = "http://local"): Request {
  const { params = {}, query = {}, body } = EXAMPLES[name] as { params?: object; query?: Record<string, string>; body?: unknown }
  const { method, path } = API_OPERATIONS[name]
  const url = Object.entries(params).reduce((text, [key, value]) => text.replace(`:${key}`, encodeURIComponent(String(value))), path as string)
  const init = body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }
  return new Request(`${base}${url}?${new URLSearchParams(query)}`, { method, ...init })
}

// The events of a whole `text/event-stream`, without the comments.
export const eventsIn = (text: string): unknown[] =>
  text.split("\n\n").flatMap(event => {
    const [type, data] = ["event: ", "data: "].map(field => event.split("\n").find(line => line.startsWith(field))?.slice(field.length))
    if (data === undefined) return []
    const read = JSON.parse(data)
    if (read.type !== type) throw new Error(`The event ${type} holds ${data}`)
    return [read]
  })

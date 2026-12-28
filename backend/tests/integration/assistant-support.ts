import type { AssistantEvent, AssistantMessage, Conversation, ConversationSummary } from "@beliefloop/contracts/http"
import { SIMULATED_MEMBER_HEADER } from "@beliefloop/contracts/http"
import { compose } from "../../src/composition"
import { type Clock, systemClock } from "../../src/shared/clock"
import { FakeGitHub } from "../github"
import { SIMULATED_IDENTITY } from "../identity"
import { eventsIn } from "../requests"
import { SIMULATED_KEY } from "../simulated-services"
import { type Piece, type StreamEnd, streamed } from "../streaming-vendor"
import { encoderA } from "./memory-support"
import { memoryUrlOf } from "./support"
import { LOCAL_EMBEDDING, type ModelDefaults } from "../../src/infrastructure/models"

export const ASSISTANT_KEY = "SIMULATED_ASSISTANT_KEY"
export const USAGE = { prompt_tokens: 200, completion_tokens: 40, total_tokens: 240 }

type ToolUse = { name: string; input: object }
type Body = { stream?: boolean; tools?: { function: { name: string } }[]; messages: { role: string; content: string }[] }

// SIMULATED vendor of the assistant's model, on the real gateway. A test says which tools it calls and what it writes. It
// never reasons.
export function startAssistantVendor() {
  const vendor = {
    received: [] as Body[],
    // One entry for each round of research. Then it is ready.
    research: [] as ToolUse[][],
    // For the next answers. The last one stays.
    pieces: ["Yes."] as Piece[],
    end: { usage: USAGE } as StreamEnd,
    status: 200,
    answers: () => vendor.received.filter(({ stream }) => stream),
    // The records that the last answer was given.
    records: () => JSON.parse(vendor.answers().at(-1)!.messages.at(-1)!.content).records as Record<string, any>[],
    reset() {
      Object.assign(vendor, { received: [], research: [], pieces: ["Yes."], end: { usage: USAGE }, status: 200 })
    },
  }
  const server = Bun.serve({
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      // The list of its models.
      if (request.method === "GET") return Response.json({ data: [{ id: "deepseek-flash" }] })
      const body = (await request.json()) as Body
      vendor.received.push(body)
      if (vendor.status !== 200) return new Response("kestrel says no", { status: vendor.status })
      if (body.stream) return streamed(vendor.pieces, vendor.end)()
      const tools = vendor.research.shift()
      const message = tools ? { content: "", tool_calls: tools.map(({ name, input }, index) => ({ id: `c${index}`, type: "function", function: { name, arguments: JSON.stringify(input) } })) } : { content: '{"ready":true}' }
      return Response.json({ model: "served", choices: [{ message: { role: "assistant", ...message }, finish_reason: tools ? "tool_calls" : "stop" }], usage: USAGE })
    },
  })
  return Object.assign(vendor, { url: `http://127.0.0.1:${server.port}/v1`, stop: () => server.stop(true) })
}

// The assistant has a provider and a key of its own, beside those of the other roles.
const modelsOf = (vendorUrl: string): ModelDefaults => ({
  profiles: {
    simulated: { adapter: "deepseek", model: "deepseek-flash", baseUrl: vendorUrl, keyEnv: SIMULATED_KEY },
    helper: { adapter: "openai-compatible", provider: "helper", model: "helper-1", baseUrl: vendorUrl, keyEnv: ASSISTANT_KEY },
  },
  generation: "simulated",
  roles: { assistant: "helper" },
  embedding: LOCAL_EMBEDDING,
})

// One process as `serve` composes it, in real time and with nothing running in the background. The members of
// workspace.yaml are SIMULATED sign-ins: alex is an Admin, robin and sam are not.
export async function startAssistant(databaseUrl: string, vendorUrl: string, { clock = systemClock }: { clock?: Clock } = {}) {
  const log: [string, object?][] = []
  const app = await compose(
    { databaseUrl, memoryDatabaseUrl: memoryUrlOf(databaseUrl), host: "127.0.0.1", port: 0, settingsKey: Buffer.alloc(32, 7).toString("base64") },
    { identity: SIMULATED_IDENTITY, log: (event, data) => void log.push([event, data]), clock, github: new FakeGitHub([]), encoder: encoderA(), modelDefaults: modelsOf(vendorUrl), backgroundWork: "full" },
  )
  const request = (method: string, path: string, member: string, content: object = {}) =>
    app.api.request(path, { method, headers: { [SIMULATED_MEMBER_HEADER]: member, "Content-Type": "application/json" }, ...(method !== "GET" && { body: JSON.stringify(content) }) })
  const send = async (method: string, path: string, member = "robin", content: object = {}) => {
    const response = await request(method, path, member, content)
    return { status: response.status, body: (await response.json()) as any }
  }
  const BASE = "/api/me/assistant/conversations"
  const ask = (id: string, text: string, member = "robin") => request("POST", `${BASE}/${id}/messages`, member, { text })
  return {
    app,
    log,
    send,
    ask,
    base: BASE,
    async create(member = "robin", title: string | null = null) {
      return ((await send("POST", BASE, member, { title })).body as Conversation).conversation.id
    },
    list: async (member = "robin", query = "") => (await send("GET", `${BASE}${query}`, member)).body as { items: ConversationSummary[]; total: number },
    read: async (id: string, member = "robin") => (await send("GET", `${BASE}/${id}`, member)).body as Conversation,
    stop: (id: string, answerId: string, member = "robin") => send("POST", `${BASE}/${id}/messages/${answerId}/stop`, member),
    remove: (id: string, member = "robin") => send("DELETE", `${BASE}/${id}`, member),
    // Every event of one answer, read to its end.
    answer: async (id: string, text: string, member = "robin") => eventsIn(await (await ask(id, text, member)).text()) as AssistantEvent[],
  }
}
export type AssistantProcess = Awaited<ReturnType<typeof startAssistant>>

// Reads a stream event by event, so that a test can act between two of them.
export function readEvents(response: Response) {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let text = ""
  let taken = 0
  const more = async () => {
    const { done, value } = await reader.read()
    if (!done) text += decoder.decode(value, { stream: true })
    return !done
  }
  const seen = () => eventsIn(text.slice(0, text.lastIndexOf("\n\n") + 2)) as AssistantEvent[]
  return {
    async until(type: AssistantEvent["type"]) {
      for (;;) {
        const events = seen()
        const at = events.findIndex((event, index) => index >= taken && event.type === type)
        if (at >= 0) {
          taken = at + 1
          return events[at]!
        }
        if (!(await more())) throw new Error(`The stream ended without ${type}: ${text}`)
      }
    },
    async rest() {
      while (await more());
      return seen()
    },
    leave: () => reader.cancel(),
  }
}

export const typesOf = (events: AssistantEvent[]) => events.map(({ type }) => type)
export const answerIn = ({ messages }: Conversation) => messages.at(-1) as Exclude<AssistantMessage, { role: "member" }>
export async function eventually<T>(read: () => Promise<T>, holds: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 15_000
  for (;;) {
    const value = await read()
    if (holds(value)) return value
    if (Date.now() > deadline) throw new Error(`It never became so: ${JSON.stringify(value)}`)
    await Bun.sleep(25)
  }
}

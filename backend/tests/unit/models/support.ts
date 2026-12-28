import { afterAll } from "bun:test"
import { z } from "zod"
import { ActorKind, type ModelMessage, TraceEventName } from "@beliefloop/contracts"
import { createModels, type ModelDefaults } from "../../../src/infrastructure/models"
import { SimulatedTrace, simulatedExecution } from "../../doubles/execution"

export const SECRET = "sk-fake-9f3a-do-not-leak"
export const ENVIRONMENT = { STANDARD_KEY: SECRET, EXPERT_KEY: SECRET, EMBED_KEY: SECRET }

type Reply = (request: Request) => Response | Promise<Response>
type Received = { body: any; headers: Headers }

// SIMULATED vendor. A local HTTP server, so that the real SDK, adapters and gateway run against it.
export function fakeVendor() {
  const queue: Reply[] = []
  const received: Received[] = []
  let active = 0
  let peak = 0
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      received.push({ body: await request.clone().json(), headers: request.headers })
      peak = Math.max(peak, ++active)
      try {
        return (await queue.shift()?.(request)) ?? new Response("no reply left", { status: 418 })
      } finally {
        active -= 1
      }
    },
  })
  afterAll(() => server.stop(true))
  return {
    url: `http://127.0.0.1:${server.port}/v1`,
    received,
    peak: () => peak,
    reply: (...replies: Reply[]) => void queue.splice(0, queue.length, ...replies),
  }
}

export const OUTSIDE_RUN = { outsideRun: true } as const
export const USAGE = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
export const CHARGED = {
  inputTokens: 10,
  cachedInputTokens: null,
  outputTokens: 5,
  reasoningTokens: null,
  totalTokens: 15,
}

export function completion(message: object, finish_reason: string | null = "stop", usage?: object): Reply {
  return () =>
    Response.json({ model: "served", choices: [{ message: { role: "assistant", ...message }, finish_reason }], usage })
}
export const accepted = (usage: object | undefined = USAGE) => completion({ content: '{"answer":"yes"}' }, "stop", usage)
// A vendor that answers both kinds of request, for tests where either may arrive first.
export const either = (embedding: object): Reply => received =>
  received.url.endsWith("/embeddings") ? Response.json(embedding) : accepted()(received)
export const status = (code: number, body: unknown = {}, headers: Record<string, string> = {}): Reply =>
  () => Response.json(body, { status: code, headers })
export const slow = (ms: number, reply: Reply): Reply => async request => {
  await Bun.sleep(ms)
  return reply(request)
}

type Options = Pick<ModelDefaults, "roles" | "concurrentCalls"> & { extra?: Partial<ModelDefaults["profiles"][string]> }
export const defaultsAt = (baseUrl: string, { roles = {}, concurrentCalls = 4, extra }: Options = {}): ModelDefaults => ({
  profiles: {
    standard: { adapter: "deepseek", model: "deepseek-flash", baseUrl, keyEnv: "STANDARD_KEY" },
    expert: { adapter: "openai-compatible", provider: "acme", baseUrl, model: "expert-1", keyEnv: "EXPERT_KEY", ...extra },
  },
  generation: "standard",
  embedding: { adapter: "openai-compatible", provider: "acme", baseUrl, model: "embed-1", dimensions: 2, keyEnv: "EMBED_KEY" },
  roles,
  concurrentCalls,
})
export const models = (url: string, { environment = ENVIRONMENT, ...options }: Options & { environment?: Record<string, string | undefined> } = {}) => createModels(defaultsAt(url, options), environment)

export const request = {
  instructions: "Answer in JSON",
  messages: [{ role: "user", content: "Is it public?" }] as ModelMessage[],
  tools: [],
  output: z.object({ answer: z.string() }),
  maxOutputTokens: 100,
}
export const LOOKUP = {
  name: "lookup",
  description: "Looks something up",
  input_schema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
}

type ExecutionOptions = Partial<Omit<Parameters<typeof simulatedExecution>[0], "trace">> & { trace?: SimulatedTrace }
export function execution(options: ExecutionOptions = {}) {
  const trace = options.trace ?? new SimulatedTrace()
  const actor = { kind: ActorKind.Investigator, id: "investigator" }
  const context = simulatedExecution({ taskId: "task-1", actor, trace, ...options })
  const data = (name: string) => trace.eventsOf(context.runId).filter(event => event.name === name).map(event => event.data as any)
  return { trace, context, started: () => data(TraceEventName.CallStarted), ended: () => data(TraceEventName.CallEnded) }
}

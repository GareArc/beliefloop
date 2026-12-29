// SIMULATED providers of embeddings on localhost, and the composed server that uses them. Every model has its own length and its
// own directions, so a vector of one is recognizably wrong in the index of another. They show migration, not retrieval quality.
import { sql } from "drizzle-orm"
import { SIMULATED_MEMBER_HEADER } from "@beliefloop/contracts/http"
import { type Application, compose } from "../../src/composition"
import { LOCAL_EMBEDDING, type ModelDefaults } from "../../src/infrastructure/models"
import type { Database } from "../../src/infrastructure/postgres/database"
import { createProjectionStore } from "../../src/infrastructure/postgres/projection-store"
import type { Clock } from "../../src/shared/clock"
import type { Log } from "../../src/shared/log"
import { SimulatedEmbedding } from "../doubles/model"
import { FakeGitHub } from "../github"
import { SIMULATED_IDENTITY } from "../identity"
import { memoryUrlOf } from "./support"

// `small` is as long as the vectors of the model on this server. `twin` is as long as `medium` and not comparable with it.
export const EMBEDDINGS = { small: 384, medium: 1536, twin: 1536, large: 3072, huge: 4096 } as const
export type EmbeddingName = keyof typeof EMBEDDINGS

type Answer = (vectors: number[][]) => Response | object
export type EmbeddingRequest = { model: EmbeddingName; texts: string[]; key: string | null }

export function startEmbeddings() {
  const models = Object.fromEntries(Object.entries(EMBEDDINGS).map(([model, dimensions]) => [model, new SimulatedEmbedding({ model, dimensions })])) as Record<EmbeddingName, SimulatedEmbedding>
  const state = {
    seen: [] as EmbeddingRequest[],
    // Called with every request once it is counted. What it returns replaces the answer, and a promise holds it back.
    answer: null as null | ((request: EmbeddingRequest, count: number) => Answer | Response | null | Promise<Answer | Response | null>),
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const { model, input } = (await request.json()) as { model: EmbeddingName; input: string[] }
      const seen = { model, texts: input, key: request.headers.get("authorization") }
      state.seen.push(seen)
      const other = await state.answer?.(seen, state.seen.length)
      if (other instanceof Response) return other
      const { vectors } = await models[model].embed(input)
      const body = other ? other(vectors) : { data: vectors.map((embedding, index) => ({ index, embedding })) }
      if (body instanceof Response) return body
      return Response.json({ model, usage: { prompt_tokens: input.length, total_tokens: input.length }, ...body })
    },
  })
  return Object.assign(state, {
    url: `http://127.0.0.1:${server.port}/v1`,
    textsOf: (model: EmbeddingName) => state.seen.filter(request => request.model === model).flatMap(({ texts }) => texts),
    clear: () => Object.assign(state, { seen: [], answer: null }),
    stop: () => server.stop(true),
  })
}
export type EmbeddingServer = ReturnType<typeof startEmbeddings>

export const EMBEDDING_KEY = "sk-simulated-vectors"
const MODELS_PATH = "/api/settings/models"
export const SETTINGS_KEY = "simulated-settings-key-of-32-characters"

// The first model comes with the installation, so it needs no choice. `local` is the one that runs on this server.
export const embeddingDefaults = (url: string, model: EmbeddingName | "local" = "small"): ModelDefaults => ({
  profiles: { standard: { adapter: "deepseek", model: "deepseek-flash", baseUrl: "http://127.0.0.1:1", keyEnv: "NO_SUCH_KEY" } },
  generation: "standard",
  embedding: model === "local" ? LOCAL_EMBEDDING : { adapter: "openai-compatible", provider: "vectors", model, dimensions: EMBEDDINGS[model], baseUrl: url, keyEnv: "NO_SUCH_KEY" },
})

export type EmbeddingAppOptions = { clock?: Clock; log?: Log; endpoints?: string[]; model?: EmbeddingName | "local" }
// The composed server on `databaseUrl`, with nothing started. Each call is a process of its own as far as its memory goes.
export async function startWithEmbeddings(databaseUrl: string, url: string, { clock, log = () => {}, endpoints = [], model }: EmbeddingAppOptions = {}) {
  const app: Application = await compose(
    { databaseUrl, memoryDatabaseUrl: memoryUrlOf(databaseUrl), settingsKey: SETTINGS_KEY, modelEndpoints: [url, ...endpoints], host: "127.0.0.1", port: 0 },
    { identity: SIMULATED_IDENTITY, log, clock, github: new FakeGitHub([]), modelDefaults: embeddingDefaults(url, model), backgroundWork: "full" },
  )
  async function send(method: string, path: string, body?: object) {
    const response = await app.api.request(path, { method, headers: { [SIMULATED_MEMBER_HEADER]: "alex", "Content-Type": "application/json" }, ...(body && { body: JSON.stringify(body) }) })
    const answer = (await response.json()) as unknown
    if (response.status !== 200) throw new Error(`${path}: ${response.status} ${JSON.stringify(answer)}`)
    return answer
  }
  const change = async (body: object) => send("PATCH", MODELS_PATH, { expectedVersion: (await app.modelSettings.current()).current.version, ...body })
  return {
    app,
    send,
    change,
    choose: (name: EmbeddingName) => change({ embedding: { provider: "vectors", model: name, dimensions: EMBEDDINGS[name] } }),
    // Stores the key and starts paid work, as an Admin does it.
    async allow() {
      await change({ credentials: { vectors: { action: "replace", value: EMBEDDING_KEY } } })
      await send("POST", "/api/runtime/paid-calls/resume", {})
    },
    search: async (text: string) => (await app.memory.read.search({ text }, { outsideRun: true })).contributions[0]!,
    store: createProjectionStore(app.memoryStorage.database),
  }
}
export type EmbeddingApp = Awaited<ReturnType<typeof startWithEmbeddings>>

// Every row of the Core database but the settings, the pause and the record of who changed them, so that a test can show that
// nothing changed.
const ADMINISTRATION = /^(settings|audit|paid_call|sessions|accounts|sign_in|setup)/
export async function everythingIn({ db }: Database): Promise<Record<string, unknown[]>> {
  const tables = await db.execute<{ name: string }>(sql`select table_name as name from information_schema.tables where table_schema = 'public' order by 1`)
  const names = tables.map(({ name }) => name).filter(name => !ADMINISTRATION.test(name))
  const rows = names.map(async name => [name, (await db.execute(sql`select to_jsonb(t) as row from ${sql.identifier(name)} t order by 1`)).map(({ row }) => row)] as const)
  return Object.fromEntries(await Promise.all(rows))
}

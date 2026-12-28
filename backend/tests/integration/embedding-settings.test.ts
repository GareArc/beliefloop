// The embedding as an Admin chooses it, through the composed server. SIMULATED: the providers answer on localhost.
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { ProjectionStatus } from "@beliefloop/contracts"
import { type ModelSettings, SIMULATED_MEMBER_HEADER } from "@beliefloop/contracts/http"
import { type Application, compose, DEFAULT_SETTINGS } from "../../src/composition"
import { LOCAL_EMBEDDING, type ModelDefaults } from "../../src/infrastructure/models"
import { createProjectionStore } from "../../src/infrastructure/postgres/projection-store"
import { DEFAULT_PAGE_SIZE } from "../../src/modules/memory/sync"
import { ControlledClock } from "../clock"
import { SimulatedEmbedding } from "../doubles/model"
import { FakeGitHub } from "../github"
import { SIMULATED_IDENTITY } from "../identity"
import { observe } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"

const PATH = "/api/settings/models"
const [KEY, OTHER_KEY, DIMENSIONS] = ["sk-vectors", "sk-others", 16]
type Seen = { model: string; texts: string[]; key: string | null }

// One server of embeddings. `wrong` lets it answer with vectors of another length, and `refuses` names the one call that it refuses.
function startServer(name: string) {
  const state = { seen: [] as Seen[], wrong: false, refuses: 0, delay: null as Promise<void> | null }
  const words = new SimulatedEmbedding({ model: name, dimensions: DIMENSIONS })
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (!new URL(request.url).pathname.endsWith("/embeddings")) return new Response(null, { status: 404 })
      const { model, input } = (await request.json()) as { model: string; input: string[] }
      state.seen.push({ model, texts: input, key: request.headers.get("authorization") })
      await state.delay
      if (state.seen.length === state.refuses) return new Response(null, { status: 400 })
      const { vectors } = await words.embed(input)
      return Response.json({ model, data: vectors.map((embedding, index) => ({ index, embedding: state.wrong ? embedding.slice(1) : embedding })), usage: { prompt_tokens: input.length, total_tokens: input.length } })
    },
  })
  return Object.assign(state, { url: `http://127.0.0.1:${server.port}/v1`, stop: () => server.stop(true) })
}
const [first, second] = [startServer("first"), startServer("second")]
afterAll(() => Promise.all([first.stop(), second.stop()]))

// Nothing here loads the weights of the model on this server, so the first embedding is a remote one too.
const DEFAULTS: ModelDefaults = {
  profiles: { standard: { adapter: "deepseek", model: "deepseek-flash", baseUrl: "http://127.0.0.1:1", keyEnv: "NO_SUCH_KEY" } },
  generation: "standard",
  embedding: { adapter: "openai-compatible", provider: "vectors", model: "words-1", dimensions: DIMENSIONS, baseUrl: first.url, keyEnv: "NO_SUCH_KEY" },
}

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let open: Application[] = []
let clock: ControlledClock
beforeEach(async () => {
  for (const server of [first, second]) Object.assign(server, { seen: [], wrong: false, refuses: 0, delay: null })
  clock = new ControlledClock(Date.parse("2026-12-20T09:00:00.000Z"))
  open = []
  database = await createEmptyDatabase()
})
afterEach(async () => {
  await Promise.all(open.map(app => app.close()))
  await database.drop()
})

async function start(modelDefaults = DEFAULTS) {
  const app = await compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), settingsKey: "simulated-settings-key-of-32-characters", modelEndpoints: [second.url], host: "127.0.0.1", port: 0 },
    { identity: SIMULATED_IDENTITY, log: () => {}, clock, github: new FakeGitHub([]), modelDefaults, backgroundWork: "full" },
  )
  open.push(app)
  async function send(method: string, path: string, body?: object) {
    const response = await app.api.request(path, { method, headers: { [SIMULATED_MEMBER_HEADER]: "alex", "Content-Type": "application/json" }, ...(body && { body: JSON.stringify(body) }) })
    return { status: response.status, body: (await response.json()) as unknown }
  }
  async function ok<T>(method: string, path: string, body?: object): Promise<T> {
    const { status, body: answer } = await send(method, path, body)
    if (status !== 200) throw new Error(`${path}: ${status} ${JSON.stringify(answer)}`)
    return answer as T
  }
  return {
    app,
    read: () => ok<ModelSettings>("GET", PATH),
    update: (expectedVersion: number, body: object) => ok<ModelSettings>("PATCH", PATH, { expectedVersion, ...body }),
    async refused(expectedVersion: number, body: object) {
      const { status, body: answer } = await send("PATCH", PATH, { expectedVersion, ...body })
      expect(status).toBe(400)
      return (answer as { error: { message: string } }).error.message
    },
    send,
    resume: () => ok("POST", "/api/runtime/paid-calls/resume", {}),
    paused: async () => (await app.paidCalls.state()).isPaused,
    search: async (text: string) => (await app.memory.read.search({ text }, { outsideRun: true })).contributions[0]!,
    indexes: () => createProjectionStore(app.memoryStorage.database).indexes(),
  }
}
const key = (provider: string, value: string) => ({ credentials: { [provider]: { action: "replace", value } } })
const OTHERS = { providers: { others: { adapter: "openai-compatible", baseUrl: second.url } }, ...key("others", OTHER_KEY), embedding: { provider: "others", model: "words-2", dimensions: DIMENSIONS } }

// One Belief that the first model indexed.
async function indexed() {
  const process = await start()
  const { version } = await process.update(0, key("vectors", KEY))
  await process.resume()
  await observe(process.app.core, "one", { subject: "Exports", claim: "Exports carry an audit note" })
  await process.app.memory.sync.catchUp()
  expect((await process.read()).embedding).toMatchObject({ provider: "vectors", source: "built_in", isIndexed: true, problem: null })
  return { process, version }
}

test("another embedding is chosen in the settings, and the earlier index answers with its own model until the new one is ready", async () => {
  const { process, version } = await indexed()
  const changed = await process.update(version, OTHERS)
  expect(changed.embedding).toEqual({ provider: "others", model: "words-2", dimensions: DIMENSIONS, source: "assigned", builtIn: { provider: "vectors", model: "words-1" }, problem: null, isIndexed: false })
  // Paid work was agreed to already.
  expect(await process.paused()).toBe(false)

  const held = Promise.withResolvers<void>()
  second.delay = held.promise
  const building = process.app.memory.sync.catchUp()
  const during = await process.search("audit note")
  expect(during).toMatchObject({ status: ProjectionStatus.Ready, native_context: { channels: { semantic: { hits: [expect.anything()] } } } })
  expect(first.seen.at(-1)).toEqual({ model: "words-1", texts: [expect.stringContaining("audit note")], key: `Bearer ${KEY}` })
  held.resolve()
  expect(await building).toMatchObject({ activated: true, rebuilt: true })

  first.seen = []
  expect(await process.search("audit note")).toMatchObject({ status: ProjectionStatus.Ready, hits: [expect.anything()] })
  expect([first.seen, second.seen.at(-1)]).toEqual([[], { model: "words-2", texts: [expect.stringContaining("audit note")], key: `Bearer ${OTHER_KEY}` }])
  expect(await process.indexes()).toMatchObject([{ active: true, space: { model: "words-2", dimensions: DIMENSIONS } }])

  // It holds after a restart, and going back works the same way.
  const later = await start()
  expect((await later.read()).embedding).toMatchObject({ provider: "others", isIndexed: true })
  const back = await later.update(changed.version, { embedding: null })
  expect(back.embedding).toMatchObject({ provider: "vectors", source: "built_in", isIndexed: false })
  await later.app.memory.sync.catchUp()
  expect((await later.read()).embedding.isIndexed).toBe(true)
  // No key ever went to the other address.
  for (const { key } of first.seen) expect(key).toBe(`Bearer ${KEY}`)
  for (const { key } of second.seen) expect(key).toBe(`Bearer ${OTHER_KEY}`)
})

test("a change of the address builds a new index there, because nobody knows whether the same model answers", async () => {
  const { process, version } = await indexed()
  const moved = await process.update(version, { providers: { vectors: { baseUrl: second.url } }, ...key("vectors", OTHER_KEY) })
  expect(moved.embedding).toMatchObject({ provider: "vectors", isIndexed: false })
  first.seen = []
  // Until then only words are compared. The earlier address gets neither the new key nor a search.
  expect(await process.search("audit note")).toMatchObject({ status: ProjectionStatus.Partial, native_context: { channels: { semantic: null } } })
  await process.app.memory.sync.catchUp()
  expect((await process.read()).embedding.isIndexed).toBe(true)
  expect([first.seen, new Set(second.seen.map(({ key }) => key))]).toEqual([[], new Set([`Bearer ${OTHER_KEY}`])])
})

test("a choice that cannot work is refused, and changes nothing", async () => {
  const { process, version } = await indexed()
  const choose = (embedding: object) => process.refused(version, { ...OTHERS, embedding })
  expect(await choose({ provider: "nobody", model: "m", dimensions: 8 })).toContain('no provider "nobody"')
  expect(await choose({ provider: "deepseek", model: "m", dimensions: 8 })).toContain("no embedding model")
  expect(await choose({ provider: "others", model: "words-2" })).toContain("how many dimensions")
  expect(await choose({ provider: "transformers.js", model: "m", dimensions: 8 })).toContain("cannot run")
  expect(await process.refused(version, key("transformers.js", "sk"))).toContain("no key")
  expect(await process.refused(version, { profiles: { local: { provider: "transformers.js", model: LOCAL_EMBEDDING.model } } })).toContain("no model that writes text")
  expect((await process.read()).embedding).toMatchObject({ provider: "vectors", isIndexed: true })

  const { version: chosen } = await process.update(version, OTHERS)
  expect(await process.refused(chosen, { providers: { others: null } })).toContain("The search still uses")
  // With another choice in the same change it can go.
  expect((await process.update(chosen, { providers: { others: null }, embedding: null })).embedding.provider).toBe("vectors")
})

test("the model on this server needs nothing, and is told apart from a provider with an address", async () => {
  const process = await start({ ...DEFAULTS, embedding: LOCAL_EMBEDDING })
  const { embedding, providers, providerKinds } = await process.read()
  expect(embedding).toMatchObject({ provider: "transformers.js", model: LOCAL_EMBEDDING.model, dimensions: 384, problem: null, isIndexed: false })
  expect(providers.find(({ name }) => name === "transformers.js")).toMatchObject({ baseUrl: null, needsKey: false, canChangeBaseUrl: false, modelTypes: ["embedding"], embeddingModels: [{ model: LOCAL_EMBEDDING.model, dimensions: 384 }] })
  expect(providerKinds.map(({ adapter }) => adapter)).not.toContain("transformers")
  expect(await process.send("POST", `${PATH}/providers/transformers.js/test`, {})).toMatchObject({ status: 400 })
})

test("a first paid embedding waits until somebody starts paid work, also while no role has a model", async () => {
  const process = await start({ ...DEFAULTS, embedding: LOCAL_EMBEDDING })
  await process.update(0, OTHERS)
  expect(await process.paused()).toBe(true)
  await observe(process.app.core, "one", { subject: "Exports", claim: "Exports carry an audit note" })
  await expect(process.app.memory.sync.catchUp()).rejects.toMatchObject({ code: "paused" })
  expect(second.seen).toEqual([])
})

test("vectors of another length build no index, and are not paid for on every tick", async () => {
  const { process, version } = await indexed()
  second.wrong = true
  const { version: chosen } = await process.update(version, OTHERS)
  const { projections } = process.app
  const { projectionSyncMs } = DEFAULT_SETTINGS
  // Each tick settles before the next one, or the trigger would skip it.
  const tick = async (times = 1) => {
    for (; times > 0; times--) {
      clock.advance(projectionSyncMs)
      await Bun.sleep(20)
    }
  }
  projections.start()
  while (second.seen.length === 0) await tick()
  await tick(20)
  expect(second.seen).toHaveLength(1)
  // The earlier index still takes in what is new, with its own model.
  await observe(process.app.core, "two", { subject: "Imports", claim: "Imports carry a review stamp" })
  await tick(2)
  expect(await process.search("review stamp")).toMatchObject({ checkpoint: 2, status: ProjectionStatus.Ready, hits: [expect.anything(), expect.anything()] })
  expect(second.seen).toHaveLength(1)
  // Another change of the settings is tried at once.
  second.wrong = false
  await process.update(chosen, { concurrentCalls: 3 })
  while (!(await process.read()).embedding.isIndexed) await tick()
  await projections.stop()
})

test("a build that stopped half way goes on without asking for the same texts again", async () => {
  const { process, version } = await indexed()
  for (let index = 0; index < 70; index++) await observe(process.app.core, `more-${index}`, { subject: `Topic ${index}`, claim: `Claim number ${index}` })
  await process.update(version, OTHERS)
  // The third call begins the second page.
  second.refuses = 3
  await expect(process.app.memory.sync.catchUp()).rejects.toBeDefined()
  const kept = second.seen.slice(0, 2).flatMap(({ texts }) => texts)
  expect(kept).toHaveLength(DEFAULT_PAGE_SIZE)
  second.seen = []
  second.refuses = 0
  expect(await process.app.memory.sync.catchUp()).toMatchObject({ activated: true })
  const asked = second.seen.flatMap(({ texts }) => texts)
  expect(asked).toHaveLength(71 - DEFAULT_PAGE_SIZE)
  expect(asked.filter(text => kept.includes(text))).toEqual([])
})

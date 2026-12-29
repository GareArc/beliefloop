// Between the model on this server and one at a provider that charges. SIMULATED: the pipeline of the local model and the provider.
import { afterAll, afterEach, beforeEach, expect, mock, setDefaultTimeout, test } from "bun:test"
import { ProjectionStatus } from "@beliefloop/contracts"
import { LOCAL_EMBEDDING } from "../../src/infrastructure/models"
import { SimulatedEmbedding } from "../doubles/model"
import { EMBEDDING_KEY, type EmbeddingApp, EMBEDDINGS, startEmbeddings, startWithEmbeddings } from "./embedding-support"
import { observe } from "./memory-support"
import { createEmptyDatabase } from "./support"

setDefaultTimeout(30_000)

const words = new SimulatedEmbedding({ model: "on this server", dimensions: EMBEDDINGS.small })
let localTexts = 0
const pipeline = async () => {
  const extract = async (text: string) => {
    localTexts += 1
    const { vectors } = await words.embed([text])
    return { tolist: () => vectors }
  }
  return Object.assign(extract, { dispose: async () => {} })
}
mock.module("@huggingface/transformers", () => ({ env: {}, LogLevel: { NONE: 0 }, pipeline }))

const vectors = startEmbeddings()
afterAll(() => vectors.stop())
let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let open: EmbeddingApp[] = []
beforeEach(async () => {
  vectors.clear()
  localTexts = 0
  open = []
  database = await createEmptyDatabase()
})
afterEach(async () => {
  await Promise.all(open.map(({ app }) => app.close()))
  await database.drop()
})
async function start() {
  const process = await startWithEmbeddings(database.url, vectors.url, { model: "local" })
  open.push(process)
  return process
}
const see = ({ app }: EmbeddingApp, index: number) => observe(app.core, `n-${index}`, { subject: `Topic ${index}`, claim: `Claim number ${index}` })
const PAID = { providers: { paid: { adapter: "openai-compatible", baseUrl: vectors.url } }, credentials: { paid: { action: "replace", value: EMBEDDING_KEY } }, embedding: { provider: "paid", model: "large", dimensions: 3072 } }
const modelOf = async ({ store }: EmbeddingApp) => (await store.indexes()).map(({ space, active, checkpoint }) => [space.model, active, checkpoint])
const local = LOCAL_EMBEDDING.model

test("a paid model gets nothing before somebody allows it, while the one on this server goes on, and the way back needs no permission", async () => {
  const before = await start()
  for (const index of [0, 1, 2]) await see(before, index)
  await before.app.memory.sync.catchUp()
  expect(await modelOf(before)).toEqual([[local, true, 3]])

  await before.change(PAID)
  expect((await before.app.paidCalls.state()).isPaused).toBe(true)
  await see(before, 3)
  await expect(before.app.memory.sync.catchUp()).rejects.toMatchObject({ code: "paused" })
  // Also after a restart.
  const process = await start()
  await see(process, 4)
  await expect(process.app.memory.sync.catchUp()).rejects.toMatchObject({ code: "paused" })
  expect(vectors.seen).toEqual([])
  expect(await modelOf(process)).toEqual([[local, true, 5]])
  expect(await process.search("Claim number 4")).toMatchObject({ status: ProjectionStatus.Ready, checkpoint: 5 })

  await process.send("POST", "/api/runtime/paid-calls/resume", {})
  expect(await process.app.memory.sync.catchUp()).toMatchObject({ activated: true })
  expect(await modelOf(process)).toEqual([["large", true, 5]])
  expect(vectors.textsOf("large")).toHaveLength(5)

  await process.send("POST", "/api/runtime/paid-calls/pause", { reason: "Enough" })
  vectors.clear()
  localTexts = 0
  await process.change({ embedding: null })
  await see(process, 5)
  expect(await process.app.memory.sync.catchUp()).toMatchObject({ activated: true })
  expect(await modelOf(process)).toEqual([[local, true, 6]])
  expect([localTexts, vectors.seen.length]).toEqual([6, 0])
})

test("without its key the paid index answers by words and says so, and the model on this server replaces it", async () => {
  const process = await start()
  await process.change(PAID)
  await process.send("POST", "/api/runtime/paid-calls/resume", {})
  await see(process, 0)
  await process.app.memory.sync.catchUp()
  await process.change({ credentials: { paid: { action: "clear" } } })
  vectors.clear()
  await see(process, 1)
  await expect(process.app.memory.sync.catchUp()).rejects.toMatchObject({ code: "misconfigured" })
  expect(await process.search("Claim number 0")).toMatchObject({
    status: ProjectionStatus.Partial,
    checkpoint: 1,
    limitations: expect.arrayContaining([expect.stringContaining("No cosine channel"), expect.stringContaining("commits after 1")]),
  })
  // Who asks for meaning alone gets no words in its place.
  expect(await process.app.memory.read.invoke("memory.semantic_search", { text: "Claim number 0" }, { outsideRun: true })).toMatchObject({ status: ProjectionStatus.NotReady, hits: [] })
  expect(vectors.seen).toEqual([])
  await process.change({ embedding: null })
  expect(await process.app.memory.sync.catchUp()).toMatchObject({ activated: true })
  expect(await process.search("Claim number 1")).toMatchObject({ status: ProjectionStatus.Ready, checkpoint: 2 })
})

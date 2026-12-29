// Measures a change of the embedding model at several sizes and lengths of vectors: `bun run measure:embedding [size …]`.
//
// Everything is SIMULATED but PostgreSQL and the code of the server. The provider answers on localhost at once, with dense
// vectors that are made from the text, so the time is what the server and the database need and no real provider is faster.
// It creates databases of its own on the test server and drops them. It takes minutes, so CI does not run it.
import type { BeliefDraft } from "@beliefloop/contracts"
import { sql } from "drizzle-orm"
import type { EmbeddingProcess } from "../tests/integration/embedding-process"
import { EMBEDDINGS, type EmbeddingName, startEmbeddings, startWithEmbeddings } from "../tests/integration/embedding-support"
import { admit } from "../tests/integration/memory-support"
import { spawnApp } from "../tests/integration/spawn-app"
import { createEmptyDatabase } from "../tests/integration/support"
import { draft, prepared } from "../tests/contract/examples"

const SIZES = process.argv.slice(2).map(Number)
const MODELS = ["medium", "large", "huge", "small"] as const
const PER_COMMIT = 100
// TEST PRICE in US dollars for a million tokens. It is no price of any provider.
const TEST_PRICE = 0.1

function dense(model: string, text: string): number[] {
  let state = Bun.hash.crc32(`${model} ${text}`) || 1
  return Array.from({ length: EMBEDDINGS[model as EmbeddingName] }, () => {
    state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9
    return ((state >>> 0) / 2 ** 32) * 2 - 1
  })
}
const tokensOf = (texts: string[]) => texts.reduce((sum, text) => sum + Math.ceil(text.length / 4), 0)

const vendor = startEmbeddings()
const clear = () => {
  vendor.clear()
  vendor.answer = ({ model, texts }) => () => ({ data: texts.map((text, index) => ({ index, embedding: dense(model, text) })) })
}

async function measure(size: number) {
  const database = await createEmptyDatabase()
  clear()
  const server = await startWithEmbeddings(database.url, vendor.url)
  const { app } = server
  try {
    await server.allow()
    for (let start = 0; start < size; start += PER_COMMIT) {
      const capture = prepared(`S-${start}`, `The capture of ${start}\n`)
      const basis = { source_refs: [{ source_id: capture.source.id }], premise_refs: [], reason: "Read from the capture" }
      const drafts: BeliefDraft[] = Array.from({ length: Math.min(PER_COMMIT, size - start) }, (_, index) =>
        draft({ basis, subject: `Service ${start + index}`, aspect: "Behavior", claim: `Service ${start + index} retries a failed delivery ${index % 7} times and then reports it to its owner`, scope: `Region ${index % 5}` }))
      await admit(app.core, `op-${start}`, capture, drafts)
    }
    await app.memory.sync.catchUp()
    const storage = async () => {
      const [row] = await app.memoryStorage.database.db.execute<{ bytes: number }>(sql`select pg_total_relation_size('projection_documents')::float8 as bytes`)
      return row!.bytes
    }
    const run = (options: Pick<EmbeddingProcess, "model" | "earlier">) =>
      spawnApp({ SIMULATION: JSON.stringify({ databaseUrl: database.url, vendorUrl: vendor.url, ...options } satisfies EmbeddingProcess) }, ["tests/integration/embedding-process.ts"])

    let earlier: EmbeddingName = "small"
    for (const model of MODELS) {
      await app.memoryStorage.database.db.execute(sql`vacuum full projection_documents`)
      clear()
      const before = await storage()
      const searches: { ms: number; status: string; isWhole: boolean }[] = []
      let peak = before
      let isDone = false
      const startedAt = performance.now()
      const searching = (async () => {
        while (!isDone) {
          const from = performance.now()
          const found = await server.search("a delivery that failed")
          searches.push({ ms: performance.now() - from, status: found.status, isWhole: found.checkpoint === Math.ceil(size / PER_COMMIT) })
          peak = Math.max(peak, await storage())
          await Bun.sleep(50)
        }
      })()
      // The searches of this process ask with the model that serves, so only what the other one sends is the change.
      const { code, output } = await run({ model, earlier }).exit()
      const seconds = (performance.now() - startedAt) / 1000
      isDone = true
      await searching
      if (code !== 0) throw new Error(output)
      const { peakMemoryBytes, checkpoint } = JSON.parse(output) as { peakMemoryBytes: number; checkpoint: number }
      const texts = vendor.textsOf(model).filter(text => text.startsWith("Service"))
      const [indexed] = await app.memoryStorage.database.db.execute<{ count: number }>(sql`select count(*)::int as count from projection_documents`)
      await server.choose(model)
      const times = searches.map(({ ms }) => ms).sort((a, b) => a - b)
      const mb = (bytes: number) => Math.round(bytes / 1e6)
      console.log(JSON.stringify({
        beliefs: size, from: EMBEDDINGS[earlier], to: EMBEDDINGS[model], seconds: Number(seconds.toFixed(1)),
        requests: vendor.seen.filter(request => request.model === model && request.texts[0]!.startsWith("Service")).length,
        texts: texts.length, repeatedTexts: texts.length - new Set(texts).size, tokens: tokensOf(texts), costAtTestPrice: Number(((tokensOf(texts) / 1e6) * TEST_PRICE).toFixed(4)),
        peakMemoryMB: mb(peakMemoryBytes), storageMB: { before: mb(before), peak: mb(peak), after: mb(await storage()) },
        searches: { count: searches.length, ready: searches.filter(({ status, isWhole }) => status === "ready" && isWhole).length, medianMs: Math.round(times[times.length >> 1]!), slowestMs: Math.round(times.at(-1)!) },
        isComplete: indexed!.count === size && checkpoint === Math.ceil(size / PER_COMMIT),
      }))
      earlier = model
    }

    // A process that is killed after half of its requests, and the one after it.
    clear()
    const half = Math.ceil(size / 32 / 2)
    const reached = Promise.withResolvers<void>()
    const { answer } = vendor
    let asked = 0
    vendor.answer = (request, count) => {
      if (request.model === "medium" && ++asked === half) {
        reached.resolve()
        return new Promise(() => {})
      }
      return answer!(request, count)
    }
    const killed = run({ model: "medium", earlier })
    await reached.promise
    await killed.exit("SIGKILL")
    const paidBefore = new Set(vendor.textsOf("medium"))
    clear()
    const { code, output } = await run({ model: "medium", earlier }).exit()
    if (code !== 0) throw new Error(output)
    const paidAgain = vendor.textsOf("medium").filter(text => paidBefore.has(text)).length
    console.log(JSON.stringify({ beliefs: size, killedAfterRequests: half, textsPaidForAgain: paidAgain, textsOfTheNextRun: vendor.textsOf("medium").length }))
  } finally {
    await app.close()
    await database.drop()
  }
}

for (const size of SIZES.length > 0 ? SIZES : [50, 1_000, 10_000]) await measure(size)
vendor.stop()
process.exit(0)

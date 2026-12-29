// A process that dies with SIGKILL while it changes the embedding model, at every boundary. Another process then goes on.
// SIMULATED: the provider answers on localhost.
import { afterAll, afterEach, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { ProjectionStatus } from "@beliefloop/contracts"
import { Boundary, type EmbeddingProcess } from "./embedding-process"
import { type EmbeddingApp, EMBEDDINGS, everythingIn, startEmbeddings, startWithEmbeddings } from "./embedding-support"
import { observe } from "./memory-support"
import { spawnApp } from "./spawn-app"
import { administer, createEmptyDatabase } from "./support"

setDefaultTimeout(60_000)

// Nobody calls this. `bun test --changed` knows by imports alone that the process belongs to this test.
export const spawned = () => import("./embedding-process")

const vectors = startEmbeddings()
afterAll(() => vectors.stop())

const COUNT = 250
type Disposable = Awaited<ReturnType<typeof createEmptyDatabase>>
let database: Disposable
let first: EmbeddingApp
// An installation whose first model has indexed COUNT Beliefs. Each test gets a copy of both databases.
let prepared: Disposable
beforeAll(async () => {
  prepared = await createEmptyDatabase()
  first = await startWithEmbeddings(prepared.url, vectors.url)
  await first.allow()
  await fill(0, COUNT)
  await first.app.memory.sync.catchUp()
  await first.app.close()
})
afterAll(() => prepared.drop())
beforeEach(async () => {
  const name = `test_${crypto.randomUUID().replaceAll("-", "")}`
  const [original, url] = [new URL(prepared.url).pathname.slice(1), new URL(prepared.url)]
  url.pathname = `/${name}`
  for (const part of ["", "_memory"]) await administer(`create database ${name}${part} template ${original}${part}`)
  database = {
    url: url.href,
    async drop() {
      for (const part of ["", "_memory"]) await administer(`drop database if exists ${name}${part} with (force)`)
    },
  }
  first = await startWithEmbeddings(database.url, vectors.url)
  vectors.clear()
})
afterEach(async () => {
  await first.app.close()
  await database.drop()
})
const fill = async (from: number, to: number) => {
  for (let index = from; index < to; index++) await observe(first.app.core, `n-${index}`, { subject: `Topic ${index}`, claim: `Claim number ${index}` })
}
const run = (options: Partial<EmbeddingProcess> = {}) =>
  spawnApp({ SIMULATION: JSON.stringify({ databaseUrl: database.url, vendorUrl: vectors.url, model: "medium", earlier: "small", ...options } satisfies EmbeddingProcess) }, ["tests/integration/embedding-process.ts"])

async function documents() {
  const { app } = first
  const rows = await app.memoryStorage.database.db.execute<{ id: string; length: number; active: boolean }>("select belief_id as id, cardinality(embedding) as length, active from projection_documents join projection_indexes on projection_indexes.id = index_id")
  const { beliefs } = await app.core.snapshot()
  return { rows: rows.map(row => ({ ...row })), ids: beliefs.map(({ id }) => id).sort() }
}

// What holds at any moment: one index is active, it has every Belief up to its checkpoint, and all its vectors are of its model.
async function checkServing() {
  const indexes = await first.store.indexes()
  const [active, ...others] = indexes.filter(index => index.active)
  expect(others).toEqual([])
  const { rows, ids } = await documents()
  const serving = rows.filter(row => row.active)
  expect(serving.map(({ id }) => id).filter(id => !ids.includes(id))).toEqual([])
  expect(serving.length).toBe(active!.checkpoint!)
  expect(new Set(serving.map(({ length }) => length))).toEqual(new Set([EMBEDDINGS[active!.space.model as "small"]]))
  return active!
}

const LATE = 5
// [where it dies, the model that serves after that, how many texts of the snapshot are paid for again]
const CASES: [Boundary, "small" | "medium", number][] = [
  [Boundary.Snapshot, "small", 0],
  [Boundary.Embedded, "small", COUNT],
  [Boundary.PartOfLoad, "small", COUNT],
  [Boundary.Loaded, "small", 0],
  [Boundary.Applying, "small", 0],
  [Boundary.Applied, "small", 0],
  [Boundary.Activating, "small", 0],
  [Boundary.Activated, "medium", 0],
]
for (const [boundary, serving, repeated] of CASES) {
  test(`a process that dies once ${boundary} leaves a complete index at work, and the next one finishes`, async () => {
    const before = await everythingIn(first.app.database)
    // New Beliefs arrive while the snapshot is embedded, so there is something to replay.
    let isLate = false
    vectors.answer = async ({ model }) => {
      if (model === "medium" && !isLate) {
        isLate = true
        await fill(COUNT, COUNT + LATE)
      }
      return null
    }
    const { code, output } = await run({ diesAt: boundary }).exit()
    expect([code, output]).toEqual([137, ""])
    expect((await checkServing()).space.model).toBe(serving)
    const wasCommitted = isLate

    vectors.clear()
    const next = await run().exit()
    expect([next.code, next.output]).toEqual([0, expect.stringContaining(`"checkpoint":${COUNT + (wasCommitted ? LATE : 0)}`)])
    expect((await checkServing()).space.model).toBe("medium")
    const { rows, ids } = await documents()
    // Nothing is left of what the dead process began.
    expect(rows.map(({ id }) => id).sort()).toEqual(ids)
    const again = vectors.textsOf("medium").filter(text => Number(text.match(/Topic (\d+)/)![1]) < COUNT).length
    expect(again).toBe(boundary === Boundary.Snapshot ? COUNT : repeated)

    vectors.clear()
    expect((await run().exit()).output).toContain('"applied":0,"rebuilt":false')
    expect(vectors.seen).toEqual([])
    if (!wasCommitted) expect(await everythingIn(first.app.database)).toEqual(before)
  })
}

test("what processes leave behind that die while they store an index does not pile up", async () => {
  for (let round = 0; round < 3; round++) expect((await run({ diesAt: Boundary.PartOfLoad }).exit()).code).toBe(137)
  expect((await first.store.indexes()).map(({ checkpoint, active }) => [checkpoint, active]).sort()).toEqual([[null, false], [COUNT, true]])
  await checkServing()
})

test("a process that is killed while a request is on its way repeats what it had not stored, and the earlier index goes on", async () => {
  const [held, released] = [Promise.withResolvers<void>(), Promise.withResolvers<null>()]
  vectors.answer = (_, count) => {
    if (count < 5) return null
    held.resolve()
    return released.promise
  }
  const killed = run()
  await held.promise
  expect((await killed.exit("SIGKILL")).code).toBe(137)
  released.resolve(null)
  expect((await checkServing()).space.model).toBe("small")
  await fill(COUNT, COUNT + 1)
  await first.app.memory.sync.catchUp()
  expect(await first.search(`Claim number ${COUNT}`)).toMatchObject({ status: ProjectionStatus.Ready, checkpoint: COUNT + 1 })

  // Four answers of 32 texts were there and only in the memory of the dead process.
  expect(new Set(vectors.textsOf("medium").slice(0, 128)).size).toBe(128)
  vectors.clear()
  expect((await run().exit()).code).toBe(0)
  expect(vectors.textsOf("medium")).toHaveLength(COUNT + 1)
  await checkServing()
})

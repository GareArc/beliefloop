import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { type EmbeddingModel, OperationError, OperationErrorCode, ProjectionStatus } from "@beliefloop/contracts"
import type { Database } from "../../src/infrastructure/postgres/database"
import { spaceId } from "../../src/modules/memory"
import { contentsOf } from "./canonical"
import { arrangeMemory, commitUntil, ControlledEncoder, encoderA, encoderB, observe } from "./memory-support"

setDefaultTimeout(60_000)

const OUTSIDE = { outsideRun: true } as const
let arranged: Awaited<ReturnType<typeof arrangeMemory>> | undefined
afterEach(async () => {
  await arranged?.drop()
  arranged = undefined
})

type Row = { index_id: string; belief_id: string; text: string; embedding: number[] }

// Every stored vector must equal what the encoder of its generation's space gives for its text.
async function checkNoMixedVectors({ db }: Database) {
  const rows = await db.execute<Row & { model: string }>(sql`
    select d.index_id, d.belief_id, d.text, d.embedding, i.space->>'model' as model
    from projection_documents d join projection_indexes i on i.id = d.index_id`)
  const encoders: Record<string, EmbeddingModel> = { "word-hash-a": encoderA(), "word-hash-b": encoderB() }
  for (const row of rows) {
    const encoder = encoders[row.model]!
    const [expected] = (await encoder.embed([row.text], OUTSIDE)).vectors
    const stored = (Array.isArray(row.embedding) ? row.embedding : JSON.parse(`[${String(row.embedding).slice(1, -1)}]`)).map(Number)
    expect(stored.map((value: number, index: number) => Math.abs(value - expected![index]!) < 1e-6).every(Boolean)).toBe(true)
  }
  return rows
}

test("a same-dimension encoder change builds a separate generation and switches encoder and index together", async () => {
  arranged = await arrangeMemory()
  const { core, compose, store, database } = arranged
  // `database` is the Core database. The vectors live in the Memory database.
  for (const name of ["alpha", "beta", "gamma"]) await observe(core, name, { subject: `Service ${name}`, claim: `The ${name} service retries twice` })
  await arranged.memory.sync.catchUp()
  const [old] = await store.indexes()
  expect(old).toMatchObject({ active: true, checkpoint: 3, space: encoderA().space })

  // The configured profile changes to another model with the same dimension. The old generation keeps serving its text
  // and references, but its vectors are never compared with the new encoder.
  const encoder = new ControlledEncoder(encoderB())
  const switched = compose({ encoder })
  expect(await switched.hybrid.projection.progress()).toEqual({ projection: "memory.hybrid", checkpoint: 3, status: ProjectionStatus.Partial })
  const during = await switched.read.search({ text: "The beta service retries twice" }, OUTSIDE)
  expect(during.hits.length).toBeGreaterThan(0)
  expect(during.contributions[0]).toMatchObject({ checkpoint: 3, status: ProjectionStatus.Partial })
  expect((during.contributions[0]!.native_context as { channels: { semantic: unknown } }).channels.semantic).toBeNull()
  expect(during.contributions[0]!.limitations[0]).toStartWith("No cosine channel: the index holds vectors of word-hash-a")

  // Build while commits keep arriving. Readers see the old generation until the new one has caught up.
  encoder.hold()
  const building = switched.sync.catchUp()
  await Bun.sleep(50)
  await observe(core, "delta", { subject: "Service delta", claim: "The delta service retries twice" })
  const canonical = await contentsOf(database)
  expect(await switched.hybrid.projection.progress()).toMatchObject({ checkpoint: 3, status: ProjectionStatus.Partial })
  encoder.open()
  const report = await building
  expect(report).toMatchObject({ checkpoint: 4, rebuilt: true, activated: true })
  expect(report.index.startsWith(await spaceId(encoderB().space))).toBe(true)

  const indexes = await store.indexes()
  expect(indexes).toEqual([{ id: report.index, space: encoderB().space, checkpoint: 4, active: true }])
  const rows = await checkNoMixedVectors(arranged.memoryDatabase.database)
  expect(rows).toHaveLength(4)
  expect(await switched.hybrid.projection.progress()).toEqual({ projection: "memory.hybrid", checkpoint: 4, status: ProjectionStatus.Ready })
  const after = await switched.read.search({ text: "The delta service retries twice" }, OUTSIDE)
  expect((after.contributions[0]!.native_context as { space: { model: string } }).space.model).toBe("word-hash-b")
  expect(await contentsOf(database)).toEqual(canonical)

  // A process still configured with the old encoder cannot compare against the new vectors either.
  const stale = compose({ encoder: encoderA() })
  expect(await stale.hybrid.projection.progress()).toMatchObject({ checkpoint: 4, status: ProjectionStatus.Partial })
})

test("with the earlier encoder permitted, the old pair serves fully until the new generation takes over", async () => {
  arranged = await arrangeMemory()
  const { core, compose } = arranged
  await observe(core, "alpha", { subject: "Service alpha", claim: "The alpha service retries twice" })
  await arranged.memory.sync.catchUp()
  const memory = compose({ encoder: encoderB(), priorEncoders: [encoderA()] })
  const before = await memory.read.search({ text: "alpha retries" }, OUTSIDE)
  expect(before.contributions[0]).toMatchObject({ checkpoint: 1, status: ProjectionStatus.Ready })
  expect(before.contributions[0]!.limitations[0]).toStartWith("Serving the earlier vector space word-hash-a")
  expect((before.contributions[0]!.native_context as { space: { model: string } }).space.model).toBe("word-hash-a")
  await memory.sync.catchUp()
  const after = await memory.read.search({ text: "alpha retries" }, OUTSIDE)
  expect((after.contributions[0]!.native_context as { space: { model: string } }).space.model).toBe("word-hash-b")
})

test("an earlier model takes in new Beliefs until the new index is there, and one with useless answers is asked only once", async () => {
  arranged = await arrangeMemory()
  const { core, compose } = arranged
  await observe(core, "alpha", { subject: "Service alpha", claim: "The alpha service retries twice" })
  await arranged.memory.sync.catchUp()
  await observe(core, "beta", { subject: "Service beta", claim: "The beta service retries twice" })
  const down = { ...encoderB(), embed: async () => Promise.reject(new OperationError(OperationErrorCode.Unavailable, "SIMULATED outage")) }

  let asked = 0
  const spoiled = { ...encoderA(), embed: async () => (asked++, Promise.reject(new OperationError(OperationErrorCode.MalformedOutput, "SIMULATED answer"))) }
  const useless = compose({ encoder: down, priorEncoders: [spoiled] })
  for (let round = 0; round < 3; round += 1) await useless.sync.follow()
  expect(asked).toBe(1)
  expect(await useless.hybrid.projection.progress()).toMatchObject({ checkpoint: 1 })

  const memory = compose({ encoder: down, priorEncoders: [encoderA()] })
  await expect(memory.sync.catchUp()).rejects.toMatchObject({ code: OperationErrorCode.Unavailable })
  expect(await memory.hybrid.projection.progress()).toMatchObject({ checkpoint: 2, status: ProjectionStatus.Ready })
})

test("a vector of another dimension is rejected and leaves the generation unchanged", async () => {
  arranged = await arrangeMemory()
  const { core, store, compose } = arranged
  await arranged.memory.sync.catchUp()
  await commitUntil(core, 2)
  const [index] = await store.indexes()
  const wrong = { ref: { belief_id: "B-x" }, state: "active" as const, text: "x", premises: [], sources: [], vector: [1, 0, 0] }
  const failure = await store.apply(index!.id, 0, 1, { created: [wrong], retired: [] }).catch(error => error)
  expect(failure.code).toBe(OperationErrorCode.InvalidInput)
  expect((await store.indexes())[0]!.checkpoint).toBe(0)
  // A search vector of another dimension is never compared either.
  const small = compose({ encoder: encoderA() })
  await small.sync.catchUp()
  const view = await store.view({
    indexId: index!.id,
    text: "x",
    vector: [1, 0, 0],
    limit: 5,
    includeRetired: false,
    seedsFor: () => [],
  }).catch(error => error)
  expect(view.code).toBe(OperationErrorCode.InvalidInput)
})

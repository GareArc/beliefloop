// The Memory projection is derived: whatever happens to it or on the way to it, Core alone brings back the same answers.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { type BeliefRef, beliefKey, OperationError, OperationErrorCode, ProjectionStatus } from "@beliefloop/contracts"
import { openDatabase } from "../../src/infrastructure/postgres/database"
import { createProjectionStore } from "../../src/infrastructure/postgres/projection-store"
import { createMemory, type ProjectionStore, type StoredIndex } from "../../src/modules/memory"
import { contentsOf } from "./canonical"
import { createFinding } from "./interaction-support"
import { arrangeMemory, ControlledEncoder, encoderA, encoderB, observe } from "./memory-support"
import { Cut, startProxy } from "./proxy"
import { createMemoryDatabase } from "./support"

setDefaultTimeout(30_000)

const OUTSIDE = { outsideRun: true } as const
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function arrange(options?: Parameters<typeof arrangeMemory>[0]) {
  const arranged = await arrangeMemory(options)
  cleanups.push(() => arranged.drop())
  return arranged
}
const documentsOf = async (store: ProjectionStore) => (await store.graph())!.beliefs.map(({ ref, ...document }) => ({ id: ref.belief_id, ...document })).sort((a, b) => (a.id < b.id ? -1 : 1))

test("an index rebuilt from Core gives the same answers as one that grew commit by commit", async () => {
  const grown = await arrange({ pageSize: 3 })
  const { core } = grown
  const finding = await createFinding(grown.database)
  await grown.memory.sync.catchUp()
  const [older, newer] = [await observe(core, "older", { subject: "Exports", claim: "Exports carry an audit note" }), await observe(core, "newer", { subject: "Exports", claim: "Exports carry a signed audit note" })]
  await grown.memory.sync.catchUp()
  await finding.retire(older, newer)
  await finding.retire(finding.beliefs.importing)
  for (let index = 0; index < 8; index++) await observe(core, `more-${index}`, { subject: `Topic ${index}`, claim: `Claim number ${index}` })
  await grown.memory.sync.catchUp()
  const canonical = await contentsOf(grown.database)

  const other = await createMemoryDatabase()
  cleanups.push(() => other.drop())
  const store = createProjectionStore(other.database)
  const rebuilt = createMemory({ canonical: core, store, encoder: encoderA() })
  expect(await rebuilt.sync.catchUp()).toMatchObject({ rebuilt: true, activated: true, applied: 0 })
  await Promise.all([rebuilt.clusters.refresh(), grown.memory.clusters.refresh()])

  const documents = await documentsOf(store)
  expect(documents).toEqual(await documentsOf(grown.store))
  expect(documents.map(({ id, state }) => [id, state])).toEqual((await core.snapshot()).beliefs.map(({ id, state }) => [id, state]).sort() as never)
  const { limit } = finding.beliefs
  const answers = async ({ read }: typeof rebuilt) => {
    const withoutIndex = (value: unknown) => JSON.parse(JSON.stringify(value).replaceAll(/vs-[0-9a-f]{16}-[0-9a-f]{8}/g, "index"))
    return withoutIndex([
      await read.waitFor((await core.snapshot()).watermark, 0),
      ...(await Promise.all(["attachment limit web editor", "audit note", "Claim number 4"].flatMap(text => [false, true].map(include_retired => read.search({ text, include_retired }, OUTSIDE))))),
      ...(await Promise.all(["memory.neighbors", "memory.cluster"].map(name => read.invoke(name, { ref: limit }, OUTSIDE)))),
    ])
  }
  expect(await answers(rebuilt)).toEqual(await answers(grown.memory))
  expect(await contentsOf(grown.database)).toEqual(canonical)
})

// A Memory database that outlived the Core database it was built from, such as after a restore of Core from a backup. This Core
// reaches the checkpoint of the index again before the first sync, for instance because paid calls were paused.
test("an index of another history is replaced, also once the restored Core has as many commits", async () => {
  const { core: lostCore, memory: before, store } = await arrange()
  for (let index = 0; index < 6; index++) await observe(lostCore, `lost-${index}`, { subject: "Lost", claim: `Lost claim ${index}` })
  await before.sync.catchUp()

  const restored = await arrange()
  const kept: BeliefRef[] = []
  for (let index = 0; index < 8; index++) kept.push(await observe(restored.core, `kept-${index}`, { subject: "Kept", claim: `Kept claim ${index}` }))
  const memory = createMemory({ canonical: restored.core, store, encoder: encoderA() })
  // Until then nobody takes it for a complete answer.
  expect(await memory.hybrid.projection.progress()).toMatchObject({ status: ProjectionStatus.NotReady })
  expect(await memory.read.search({ text: "Lost claim 3" }, OUTSIDE)).toMatchObject({ hits: [], contributions: [{ status: ProjectionStatus.NotReady }, {}] })
  expect(await memory.sync.catchUp()).toMatchObject({ rebuilt: true, activated: true, checkpoint: 8 })
  expect((await documentsOf(store)).map(({ id }) => id)).toEqual(kept.map(({ belief_id }) => belief_id).sort())
})

test("a cleanup deletes no index that was finished after it looked", async () => {
  const { core, store } = await arrange()
  for (let index = 0; index < 3; index++) await observe(core, `n-${index}`, { claim: `Claim number ${index}` })
  // What the cleanup of a new process sees while another one stores its index, which is finished before the cleanup deletes.
  let seen: StoredIndex[] = []
  const load: ProjectionStore["load"] = async (index, ...rest) => ((seen = [{ ...index, checkpoint: null, active: false }]), store.load(index, ...rest))
  const other = createMemory({ canonical: core, store: { ...store, load }, encoder: encoderB() })
  expect(await other.sync.catchUp()).toMatchObject({ activated: true })
  let left: StoredIndex[] = []
  const late: ProjectionStore = { ...store, indexes: async () => seen, load: async (...input) => ((left = await store.indexes()), store.load(...input)) }
  await createMemory({ canonical: core, store: late, encoder: encoderA() }).sync.catchUp()
  expect(left).toMatchObject([{ id: seen[0]!.id, active: true, checkpoint: 3 }])
})

test("an index whose last answer was lost is used, and is not built again", async () => {
  const { core, store } = await arrange()
  await observe(core, "one", { claim: "Claim one" })
  const encoder = encoderA()
  const memory = createMemory({
    canonical: core,
    store: {
      ...store,
      async load(...input) {
        await store.load(...input)
        throw new OperationError(OperationErrorCode.Unavailable, "The connection was lost")
      },
    },
    encoder,
  })
  await expect(memory.sync.catchUp()).rejects.toMatchObject({ code: OperationErrorCode.Unavailable })
  expect(await memory.sync.catchUp()).toMatchObject({ rebuilt: false, activated: true, checkpoint: 1 })
})

test("a process keeps no vectors of a step that another one stored", async () => {
  const { core, memory, store } = await arrange()
  await memory.sync.catchUp()
  const same = { subject: "Same", claim: "The same claim", scope: "Everywhere" }
  await observe(core, "one", same)
  const encoder = encoderA()
  const texts: string[] = []
  let isFirst = true
  const slow = createMemory({
    canonical: core,
    store,
    encoder: {
      space: encoder.space,
      async embed(asked) {
        texts.push(...asked)
        if (isFirst) await memory.sync.catchUp()
        isFirst = false
        return encoder.embed(asked)
      },
    },
  })
  expect(await slow.sync.catchUp()).toMatchObject({ applied: 0, checkpoint: 1 })
  // Only a vector that is still kept would spare the model this text.
  await observe(core, "two", same)
  expect(await slow.sync.catchUp()).toMatchObject({ applied: 1, checkpoint: 2 })
  expect(texts).toHaveLength(2)
})

test("a connection that breaks around the write of a step neither skips a commit nor applies it twice", async () => {
  const { core, store, memoryDatabase } = await arrange()
  const proxy = await startProxy(memoryDatabase.url)
  const remote = openDatabase(proxy.url)
  cleanups.push(async () => (await remote.close(), proxy.stop()))
  const memory = createMemory({ canonical: core, store: createProjectionStore(remote), encoder: encoderA() })
  await observe(core, "one", { claim: "Claim one" })
  await memory.sync.catchUp()
  let expected = 1
  for (const [cut, message, checkpoint] of [
    [Cut.Request, /insert into "projection_documents"/, 0],
    [Cut.Request, /COMMIT/i, 0],
    // The step is stored, and only the answer is lost.
    [Cut.Answer, /COMMIT/i, 1],
  ] as const) {
    await observe(core, `next-${expected}`, { claim: `Claim after ${expected}` })
    proxy.break(cut, message)
    await expect(memory.sync.catchUp()).rejects.toMatchObject({ code: OperationErrorCode.Unavailable })
    proxy.repair()
    expect((await store.indexes()).map(index => index.checkpoint)).toEqual([expected + checkpoint])
    expected += 1
    expect(await memory.sync.catchUp()).toMatchObject({ checkpoint: expected, rebuilt: false })
    expect(await documentsOf(store)).toHaveLength(expected)
  }
})

test("a wait for a commit ends with the index of the new model as with the earlier one, over the switch between them", async () => {
  const slow = new ControlledEncoder(encoderB())
  const { core, compose, memory: earlier } = await arrange()
  await observe(core, "one", { claim: "Claim one" })
  await earlier.sync.catchUp()
  const memory = compose({ encoder: slow, priorEncoders: [encoderA()] })
  slow.hold()
  const building = memory.sync.catchUp()
  await observe(core, "two", { claim: "Claim two" })
  // The earlier index is ready and behind, so the wait goes on.
  expect(await memory.read.waitFor(2, 0)).toContainEqual({ projection: "memory.hybrid", checkpoint: 1, status: ProjectionStatus.Ready })
  const waiting = memory.read.waitFor(2, 20_000)
  slow.open()
  expect(await waiting).toContainEqual({ projection: "memory.hybrid", checkpoint: 2, status: ProjectionStatus.Ready })
  expect(await building).toMatchObject({ activated: true, checkpoint: 2 })
})

test("one Belief that no model takes holds up what follows it, says so, and is indexed as soon as a model does", async () => {
  const picky = new ControlledEncoder(encoderA())
  const { core, compose, store } = await arrange({ encoder: picky })
  const { read, sync } = compose()
  const refs = [await observe(core, "one", { claim: "Claim one" })]
  await sync.catchUp()
  for (const name of ["two", "three", "four"]) refs.push(await observe(core, name, { claim: `Claim ${name}` }))
  picky.failOn = /Claim three/
  for (let round = 0; round < 3; round++) await expect(sync.catchUp()).rejects.toBeDefined()
  expect(picky.texts.filter(text => text.includes("Claim two"))).toHaveLength(1)
  const { contributions } = await read.search({ text: "Claim four" }, OUTSIDE)
  expect(contributions[0]).toMatchObject({ checkpoint: 2, limitations: expect.arrayContaining(["The Belief Space has commits after 2 that this index does not cover yet."]) })
  // Exact reads do not depend on the index.
  expect(await core.get(refs[3]!)).toMatchObject({ status: "ok" })
  const memory = compose({ encoder: encoderB() })
  expect(await memory.sync.catchUp()).toMatchObject({ activated: true, checkpoint: 4 })
  expect((await documentsOf(store)).map(({ id }) => id)).toEqual(refs.map(ref => beliefKey(ref)).sort())
})

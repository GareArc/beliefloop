import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import {
  ActorKind,
  beliefKey,
  type BeliefRef,
  type CommitFeed,
  type EmbeddingModel,
  MutationType,
  OperationErrorCode,
  ProjectionStatus,
  ReadStatus,
} from "@beliefloop/contracts"
import type { Database } from "../../src/infrastructure/postgres/database"
import { createMemory } from "../../src/modules/memory"
import { draft } from "../contract/examples"
import { contentsOf } from "./canonical"
import { arrangeMemory, commit, commitUntil, ControlledEncoder, encoderA, observe } from "./memory-support"

setDefaultTimeout(30_000)

const OUTSIDE = { outsideRun: true } as const
let arranged: Awaited<ReturnType<typeof arrangeMemory>> | undefined
afterEach(async () => {
  await arranged?.drop()
  arranged = undefined
})

const keys = (refs: BeliefRef[]) => refs.map(beliefKey)

test("an empty Space syncs to a ready index at 0, and later commits become searchable", async () => {
  arranged = await arrangeMemory()
  const { core, memory } = arranged
  expect(await memory.read.waitFor(0, 0)).toEqual([
    { projection: "memory.hybrid", checkpoint: 0, status: ProjectionStatus.NotReady },
    { projection: "memory.cluster", checkpoint: 0, status: ProjectionStatus.NotReady },
  ])
  expect(await memory.sync.catchUp()).toMatchObject({ checkpoint: 0, applied: 0, rebuilt: true, activated: true })

  const community = await observe(core, "community", { subject: "Community publishing", claim: "createPublication defaults visibility to public" })
  const workspace = await observe(core, "workspace", { subject: "Workspaces", claim: "Any member can create a workspace" })
  expect(await memory.sync.catchUp()).toMatchObject({ checkpoint: 2, applied: 2, rebuilt: false, activated: false })

  const { hits, contributions } = await memory.read.search({ text: "createPublication visibility" }, OUTSIDE)
  expect(hits[0]).toEqual(community)
  expect(keys(hits)).toContain(beliefKey(workspace))
  const [hybrid, cluster] = contributions
  expect(hybrid).toMatchObject({ projection: "memory.hybrid", checkpoint: 2, status: ProjectionStatus.Ready })
  expect(cluster).toMatchObject({ projection: "memory.cluster", status: ProjectionStatus.NotReady, hits: [] })
  const native = hybrid!.native_context as { channels: { lexical: { hits: { ref: string }[] } } }
  expect(native.channels.lexical.hits.map(hit => hit.ref)).toEqual([beliefKey(community)])
})

test("a failed embedding stops the checkpoint before that commit, and a restart continues without skipping it", async () => {
  const encoder = new ControlledEncoder(encoderA())
  arranged = await arrangeMemory({ encoder })
  const { core, compose, store } = arranged
  await arranged.memory.sync.catchUp()
  for (const name of ["one", "two", "three", "four"]) await observe(core, name, { subject: `Subject ${name}`, claim: `Claim ${name}` })

  encoder.failOn = /Claim three/
  const failure = await arranged.memory.sync.catchUp().catch(error => error)
  expect(failure.code).toBe(OperationErrorCode.Unavailable)
  const [index] = await store.indexes()
  expect(index!.checkpoint).toBe(2)
  expect((await arranged.memory.read.search({ text: "Claim three" }, OUTSIDE)).contributions[0]!.limitations).toContain(
    "The Belief Space has commits after 2 that this index does not cover yet.",
  )

  // A new process with a healthy encoder picks up at the checkpoint.
  encoder.failOn = null
  encoder.texts = []
  const restarted = compose({ encoder })
  expect(await restarted.sync.catchUp()).toMatchObject({ checkpoint: 4, applied: 2 })
  expect(encoder.texts.map(text => text.split("\n")[2])).toEqual(["Claim three", "Claim four"])
  const graph = await store.graph()
  expect(graph!.beliefs.map(belief => belief.text.split("\n")[0]).sort()).toEqual([
    "Subject four",
    "Subject one",
    "Subject three",
    "Subject two",
  ])
})

test("duplicate, repeated and overlapping delivery apply each commit once and never move past a gap", async () => {
  arranged = await arrangeMemory()
  const { core, store } = arranged
  await commitUntil(core, 5)
  // A feed that repeats every entry and replays the page before the cursor.
  const repeating: CommitFeed = {
    snapshot: () => core.snapshot(),
    async read({ after, limit }) {
      const page = await core.read({ after: Math.max(0, after - 2), limit: limit + 2 })
      return page.flatMap(entry => [entry, entry])
    },
  }
  const memory = createMemory({ canonical: { ...core, ...repeating, get: core.get, readSource: core.readSource }, store, encoder: encoderA(), pageSize: 2 })
  // The snapshot is taken first, so start from an empty generation to replay everything.
  await store.load({ id: "replayed", space: encoderA().space }, 0, [])
  await store.activate("replayed")
  expect(await memory.sync.catchUp()).toMatchObject({ index: "replayed", checkpoint: 5, applied: 5 })
  expect((await store.graph())!.beliefs).toHaveLength(5)

  // A feed with a hole stops before it.
  const holed: CommitFeed = {
    snapshot: () => core.snapshot(),
    read: async ({ after, limit }) => (await core.read({ after, limit })).filter(({ commit }) => commit.watermark !== 7),
  }
  await commitUntil(core, 8)
  const behind = createMemory({ canonical: { ...core, ...holed, get: core.get, readSource: core.readSource }, store, encoder: encoderA() })
  const failure = await behind.sync.catchUp().catch(error => error)
  expect(failure.message).toBe("The Commit Log did not deliver commit 7")
  expect((await store.indexes())[0]!.checkpoint).toBe(6)
})

test("two processes syncing one generation at the same time both end at the same complete state", async () => {
  arranged = await arrangeMemory({ pageSize: 3 })
  const { core, compose, store } = arranged
  await arranged.memory.sync.catchUp()
  await commitUntil(core, 20)
  const [first, second] = await Promise.all([compose().sync.catchUp(), compose().sync.catchUp()])
  expect(first.checkpoint).toBe(20)
  expect(second.checkpoint).toBe(20)
  expect(first.applied + second.applied).toBe(20)
  expect((await store.graph())!.beliefs).toHaveLength(20)
})

// Every column of every document of the active generation but the name of the generation.
const documentsOf = async ({ db }: Database) =>
  [...(await db.execute<{ row: Record<string, unknown> }>(sql`
    select to_jsonb(d) - 'index_id' as row from projection_documents d join projection_indexes i on i.id = d.index_id
    where i.active order by d.belief_id collate "C"`))].map(({ row }) => row)

test("a retired Belief leaves default search, stays readable, and is dropped before the index knows of it", async () => {
  arranged = await arrangeMemory()
  const { core, memory } = arranged
  const old = await observe(core, "legacy", { subject: "Legacy export", claim: "Exports run nightly at two" })
  await memory.sync.catchUp()
  await commit(core, "retire-legacy", ActorKind.Dream, [{ type: MutationType.Retire, target: old, reason: "Superseded by the hourly export" }])

  // The index still finds it as active. What counts is the canonical record.
  const stale = await memory.read.search({ text: "Exports run nightly" }, OUTSIDE)
  expect(stale.hits).toEqual([])
  expect(stale.contributions[0]!.hits).toEqual([old])
  expect(stale.contributions[0]!.limitations).toContain(`Dropped ${beliefKey(old)}: it is retired.`)

  await memory.sync.catchUp()
  const synced = await memory.read.search({ text: "Exports run nightly" }, OUTSIDE)
  expect([synced.hits, synced.contributions[0]!.hits]).toEqual([[], []])
  expect((await memory.read.search({ text: "Exports run nightly", include_retired: true }, OUTSIDE)).hits).toEqual([old])
  expect(await memory.read.get(old)).toMatchObject({ status: ReadStatus.Ok, value: { claim: "Exports run nightly at two", state: "retired" } })
})

test("a retirement changes the state of its document and nothing else, and asks for no embedding", async () => {
  let calls = 0
  const encoder = encoderA()
  const counting: EmbeddingModel = { space: encoder.space, embed: texts => ((calls += 1), encoder.embed(texts)) }
  arranged = await arrangeMemory({ encoder: counting })
  const { core, memory, memoryDatabase } = arranged
  const kept = await observe(core, "kept", { subject: "Hourly export", claim: "Exports run every hour" })
  const old = await observe(core, "legacy", { subject: "Legacy export", claim: "Exports run nightly at two" })
  await memory.sync.catchUp()
  const before = await documentsOf(memoryDatabase.database)
  expect(before.map(({ state }) => state)).toEqual(["active", "active"])

  calls = 0
  await commit(core, "retire-legacy", ActorKind.Dream, [{ type: MutationType.Retire, target: old, reason: "It runs hourly", replacement: { ref: kept } }])
  expect(await memory.sync.catchUp()).toMatchObject({ checkpoint: 3, applied: 1 })
  expect(calls).toBe(0)
  expect(await documentsOf(memoryDatabase.database)).toEqual(before.map(row => (row.belief_id === old.belief_id ? { ...row, state: "retired" } : row)))
})

test("a page that creates a Belief and retires it leaves one retired document", async () => {
  arranged = await arrangeMemory()
  const { core, memory, memoryDatabase } = arranged
  await memory.sync.catchUp()
  const short = await observe(core, "short", { claim: "Exports run nightly at two" })
  await commit(core, "retire-short", ActorKind.Dream, [{ type: MutationType.Retire, target: short, reason: "Superseded" }])
  expect(await memory.sync.catchUp()).toMatchObject({ checkpoint: 2, applied: 2, rebuilt: false })
  expect(await documentsOf(memoryDatabase.database)).toMatchObject([{ belief_id: short.belief_id, state: "retired", text: expect.stringContaining("Exports run nightly at two") }])
})

test("a rebuild holds exactly the documents of an incremental sync, also after retirements", async () => {
  arranged = await arrangeMemory({ pageSize: 2 })
  const { core, memory, store, database, memoryDatabase } = arranged
  await memory.sync.catchUp()
  const premise = await observe(core, "premise", { subject: "Archive retention", claim: "Archives are kept for 30 days" })
  const conclude = (claim: string) => ({
    type: MutationType.Create,
    draft: draft({ subject: "Nightly export", claim, kind: "inferred", confidence: "low", basis: { source_refs: [], premise_refs: [premise], reason: "Fixture inference" } }),
  })
  const { changes } = await commit(core, "inferred", ActorKind.Investigator, [conclude("The nightly export relies on archive retention")])
  await commitUntil(core, 4)
  const short = await observe(core, "short", { subject: "Short", claim: "Retired in the page that created it" })
  await commit(core, "retire-short", ActorKind.Dream, [{ type: MutationType.Retire, target: short, reason: "Superseded" }])
  await memory.sync.catchUp()
  // Together with what replaces it, and in a later sync than its creation.
  await commit(core, "replace", ActorKind.Dream, [
    conclude("The nightly export outlives archive retention"),
    { type: MutationType.Retire, target: changes[0]!.belief, reason: "The archive was shortened", replacement: { mutationIndex: 0 } },
  ])
  await commit(core, "retire-premise", ActorKind.Dream, [{ type: MutationType.Retire, target: premise, reason: "The rule was dropped" }])
  for (let step = 0; step < 3; step++) await memory.sync.catchUp()
  const [incremental] = await store.indexes()
  const documents = await documentsOf(memoryDatabase.database)
  expect(documents).toHaveLength(6)
  expect(documents.filter(({ state }) => state === "retired")).toHaveLength(3)
  const canonicalBefore = await contentsOf(database)

  const report = await memory.sync.rebuild()
  expect(report).toMatchObject({ checkpoint: 8, rebuilt: true, activated: true })
  expect(report.index).not.toBe(incremental!.id)
  expect(await documentsOf(memoryDatabase.database)).toEqual(documents)
  expect(await store.indexes()).toHaveLength(1)
  expect(await contentsOf(database)).toEqual(canonicalBefore)
})

test("a creation that is delivered again does not revive a retired document", async () => {
  arranged = await arrangeMemory()
  const { core, memory, memoryDatabase } = arranged
  const old = await observe(core, "legacy", { claim: "Exports run nightly at two" })
  await observe(core, "kept", { claim: "Exports run every hour" })
  await commit(core, "retire-legacy", ActorKind.Dream, [{ type: MutationType.Retire, target: old, reason: "Superseded" }])
  await memory.sync.catchUp()
  const documents = await documentsOf(memoryDatabase.database)
  expect(documents.map(({ state }) => state).sort()).toEqual(["active", "retired"])

  // First only the commit that created the Belief, then every commit from the start.
  const rewind = () => memoryDatabase.database.db.execute(sql`update projection_indexes set checkpoint = 0`)
  await rewind()
  const first: CommitFeed = { snapshot: () => core.snapshot(), read: async options => (await core.read(options)).filter(({ commit }) => commit.watermark === 1) }
  const partial = createMemory({ canonical: { ...core, ...first }, store: arranged.store, encoder: encoderA() })
  expect(await partial.sync.catchUp()).toMatchObject({ checkpoint: 1, applied: 1, rebuilt: false })
  expect(await documentsOf(memoryDatabase.database)).toEqual(documents)
  await rewind()
  expect(await memory.sync.catchUp()).toMatchObject({ checkpoint: 3, applied: 3, rebuilt: false })
  expect(await documentsOf(memoryDatabase.database)).toEqual(documents)
})

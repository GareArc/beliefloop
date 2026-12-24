import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import {
  ActorKind,
  beliefKey,
  type CommitFeed,
  MutationType,
  OperationErrorCode,
  ProjectionStatus,
  ReadStatus,
} from "../../contracts"
import { createMemory } from "../../src/modules/memory"
import { contentsOf } from "./canonical"
import { arrangeMemory, commit, commitUntil, ControlledEncoder, encoderA, observe } from "./memory-support"

setDefaultTimeout(30_000)

const OUTSIDE = { outsideRun: true } as const
let arranged: Awaited<ReturnType<typeof arrangeMemory>> | undefined
afterEach(async () => {
  await arranged?.drop()
  arranged = undefined
})

const keys = (refs: { belief_id: string; revision: number }[]) => refs.map(beliefKey)

test("an empty Space syncs to a ready index at 0, and later commits become searchable heads", async () => {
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

test("retired heads leave default search, explicit history stays readable, and a stale hit is not passed off as current", async () => {
  arranged = await arrangeMemory()
  const { core, memory } = arranged
  const old = await observe(core, "legacy", { subject: "Legacy export", claim: "Exports run nightly at two" })
  await memory.sync.catchUp()
  const retired = await commit(core, "retire-legacy", ActorKind.Dream, [
    { type: MutationType.Retire, target: old, reason: "Superseded by the hourly export" },
  ])
  const head = retired.changes[0]!.after

  // Before the index sees the retirement, the old revision is still a hit there, but the interface drops it.
  const stale = await memory.read.search({ text: "Exports run nightly" }, OUTSIDE)
  expect(stale.hits).toEqual([])
  expect(stale.contributions[0]!.hits).toEqual([old])
  expect(stale.contributions[0]!.limitations).toContain(`Dropped ${beliefKey(old)}: its current head ${beliefKey(head)} is retired.`)

  await memory.sync.catchUp()
  expect((await memory.read.search({ text: "Exports run nightly" }, OUTSIDE)).hits).toEqual([])
  const historical = await memory.read.search({ text: "Exports run nightly", include_retired: true }, OUTSIDE)
  expect(historical.hits).toEqual([head])
  const original = await memory.read.get(old)
  expect(original).toMatchObject({ status: ReadStatus.Ok, value: { belief: { state: "active" }, head } })
})

test("a rebuild from snapshot plus replay holds the same heads, revisions and basis references as incremental sync", async () => {
  arranged = await arrangeMemory()
  const { core, memory, store, database } = arranged
  await memory.sync.catchUp()
  const premise = await observe(core, "premise", { subject: "Archive retention", claim: "Archives are kept for 30 days" })
  await commit(core, "inferred", ActorKind.Investigator, [
    {
      type: MutationType.Create,
      draft: {
        subject: "Nightly export",
        aspect: "Dependency",
        claim: "The nightly export relies on archive retention",
        scope: "Fixture only",
        kind: "inferred",
        state: "active",
        confidence: "low",
        basis: { source_refs: [], premise_refs: [premise], reason: "Fixture inference" },
      },
    },
  ])
  await commitUntil(core, 6)
  for (let step = 0; step < 3; step++) await memory.sync.catchUp()
  const incremental = (await store.graph())!
  const canonicalBefore = await contentsOf(database)

  const report = await memory.sync.rebuild()
  expect(report).toMatchObject({ checkpoint: 6, rebuilt: true, activated: true })
  const rebuilt = (await store.graph())!
  expect(rebuilt.index.id).not.toBe(incremental.index.id)
  const sorted = (beliefs: typeof rebuilt.beliefs) => [...beliefs].sort((a, b) => a.ref.belief_id.localeCompare(b.ref.belief_id))
  expect(sorted(rebuilt.beliefs)).toEqual(sorted(incremental.beliefs))
  expect(await store.indexes()).toHaveLength(1)
  expect(await contentsOf(database)).toEqual(canonicalBefore)
})

import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import {
  ActorKind,
  beliefKey,
  MutationType,
  OperationError,
  OperationErrorCode,
  ProjectionStatus,
  referencesIn,
  type RunAllowance,
  SearchResult,
  TraceEventName,
} from "@beliefloop/contracts"
import { createCognitiveInterface, createHybridProjection, createMemory, type ProjectionStore } from "../../src/modules/memory"
import { draft, prepared } from "../contract/examples"
import { createTraceRecorder, traceReads } from "../../src/modules/trace"
import { createMemoryTraceStore } from "../contract/memory-trace-store"
import { admit, arrangeMemory, commit, commitUntil, ControlledEncoder, encoderA, LaggingProjection, observe } from "./memory-support"

setDefaultTimeout(60_000)

const OUTSIDE = { outsideRun: true } as const
let arranged: Awaited<ReturnType<typeof arrangeMemory>> | undefined
afterEach(async () => {
  await arranged?.drop()
  arranged = undefined
})

const timed = async <T>(work: Promise<T>) => {
  const started = performance.now()
  const value = await work
  return { value, ms: performance.now() - started }
}

test("required 100 with core at 102 and clusters at 90: no wait, core results served, cluster progress disclosed", async () => {
  arranged = await arrangeMemory()
  const { core, memory } = arranged
  await commitUntil(core, 90)
  await memory.sync.catchUp()
  expect(await memory.clusters.refresh()).toEqual({ projection: "memory.cluster", checkpoint: 90, status: "ready" })
  await commitUntil(core, 102)
  expect(await memory.sync.catchUp()).toMatchObject({ checkpoint: 102 })

  const { value: seen, ms } = await timed(memory.read.waitFor(100, 5_000))
  expect(ms).toBeLessThan(1_000)
  expect(seen).toEqual([
    { projection: "memory.hybrid", checkpoint: 102, status: ProjectionStatus.Ready },
    { projection: "memory.cluster", checkpoint: 90, status: ProjectionStatus.Ready },
  ])

  const result = SearchResult.parse(await memory.read.search({ text: "Filler claim number 101" }, OUTSIDE))
  const [hybrid, cluster] = result.contributions
  expect(result.hits.length).toBeGreaterThan(0)
  expect(hybrid).toMatchObject({ checkpoint: 102, status: ProjectionStatus.Ready })
  expect(cluster).toMatchObject({ projection: "memory.cluster", checkpoint: 90, hits: [] })
  expect(cluster!.limitations).toContain("memory.cluster is at commit 90, behind the searched index at 102.")
  // The Belief of commit 101 came after the cluster checkpoint, so it has no label: missing coverage stays visible.
  const labels = (cluster!.native_context as { labels: { ref: string }[] }).labels.map(label => label.ref)
  expect(labels).not.toContain(beliefKey(result.hits[0]!))
})

test("required 100 with core at 99: one bounded wait, then a read at 99 that says what it lacks", async () => {
  arranged = await arrangeMemory()
  const { core, memory } = arranged
  await commitUntil(core, 99)
  await memory.sync.catchUp()
  await commitUntil(core, 100)

  const { value: seen, ms } = await timed(memory.read.waitFor(100, 300))
  expect(ms).toBeGreaterThanOrEqual(290)
  expect(ms).toBeLessThan(2_000)
  expect(seen[0]).toEqual({ projection: "memory.hybrid", checkpoint: 99, status: ProjectionStatus.Ready })

  // A read never waits or refuses because of lag. It serves 99 and states the gap.
  const { value: result, ms: readMs } = await timed(memory.read.search({ text: "Filler claim number 100" }, OUTSIDE))
  expect(readMs).toBeLessThan(2_000)
  expect(result.contributions[0]).toMatchObject({ checkpoint: 99, status: ProjectionStatus.Ready })
  expect(result.contributions[0]!.limitations).toContain(
    "The Belief Space has commits after 99 that this index does not cover yet.",
  )
  expect(result.hits.length).toBeGreaterThan(0)
})

test("an index that cannot be built stays unavailable: no hits, no other scan, and the wait reports it", async () => {
  const encoder = new ControlledEncoder(encoderA())
  arranged = await arrangeMemory({ encoder })
  const { core, memory } = arranged
  await observe(core, "present", { subject: "Present", claim: "This claim matches the query exactly" })
  encoder.failOn = /./
  expect((await memory.sync.catchUp().catch(error => error)).code).toBe(OperationErrorCode.Unavailable)

  const { value: seen, ms } = await timed(memory.read.waitFor(1, 200))
  expect(ms).toBeGreaterThanOrEqual(190)
  expect(seen[0]).toEqual({ projection: "memory.hybrid", checkpoint: 0, status: ProjectionStatus.NotReady })
  const result = await memory.read.search({ text: "This claim matches the query exactly" }, OUTSIDE)
  expect(result.hits).toEqual([])
  expect(result.contributions[0]).toMatchObject({ status: ProjectionStatus.NotReady, coverage: "Nothing", hits: [] })
})

test("an outage of one projection makes only that answer unavailable, and nothing replaces it", async () => {
  arranged = await arrangeMemory()
  const { core, memory, store } = arranged
  const present = await observe(core, "present", { subject: "Present", claim: "Exports run nightly" })
  await memory.sync.catchUp()

  const lagging = new LaggingProjection(core)
  lagging.unavailable = true
  const combined = createCognitiveInterface({ canonical: core, projections: [memory.hybrid.projection, lagging] })
  const result = await combined.search({ text: "Exports run nightly" }, OUTSIDE)
  expect(result.hits).toEqual([present])
  expect(result.contributions.map(({ projection, status, hits }) => ({ projection, status, hits: hits.length }))).toEqual([
    { projection: "memory.hybrid", status: ProjectionStatus.Ready, hits: 1 },
    { projection: "simulated.lagging", status: ProjectionStatus.NotReady, hits: 0 },
  ])
  // The wait never counts an unavailable projection as caught up.
  const seen = await combined.waitFor(1, 100)
  expect(seen.map(({ status }) => status)).toEqual([ProjectionStatus.Ready, ProjectionStatus.NotReady])

  // A database outage of the hybrid index itself.
  const down = (): never => {
    throw new OperationError(OperationErrorCode.Unavailable, "The database did not answer in time")
  }
  const broken: ProjectionStore = { ...store, indexes: async () => down(), view: async () => down() }
  const outage = createHybridProjection({ store: broken, encoder: encoderA(), feed: core })
  const unavailable = createCognitiveInterface({ canonical: core, projections: [outage.projection] })
  const failed = await unavailable.search({ text: "Exports run nightly" }, OUTSIDE)
  expect(failed.hits).toEqual([])
  expect(failed.contributions[0]).toMatchObject({ projection: "memory.hybrid", status: ProjectionStatus.NotReady, hits: [] })
  expect(failed.contributions[0]!.limitations).toEqual(["It could not answer (unavailable)."])
  expect(await unavailable.waitFor(1, 50)).toEqual([{ projection: "memory.hybrid", checkpoint: 0, status: ProjectionStatus.NotReady }])
})

test("progress that moves between two reads of one run stays recorded as each read saw it", async () => {
  arranged = await arrangeMemory()
  const { core, memory } = arranged
  await commitUntil(core, 3)
  await memory.sync.catchUp()
  await memory.clusters.refresh()

  const store = createMemoryTraceStore()
  const run = { runId: "run-1", taskId: "task-1", actor: { kind: ActorKind.Investigator, id: "investigator" } }
  const allowance: RunAllowance = { remaining: () => ({ tokens: 0, modelCalls: 0 }), startCall: () => false, recordUsage() {} }
  const scope = { trace: createTraceRecorder({ store }, run), signal: new AbortController().signal, allowance }
  const traced = traceReads(memory.read, scope)

  const first = await traced.search({ text: "Filler claim number 3" })
  await commitUntil(core, 6)
  await memory.sync.catchUp()
  const second = await traced.search({ text: "Filler claim number 6" })
  // Moving on again changes nothing that was recorded.
  await commitUntil(core, 8)
  await memory.sync.catchUp()
  await memory.clusters.refresh()

  const events = (await store.findRun("run-1"))!.events
  const outputs = events
    .filter(event => event.name === TraceEventName.CallEnded)
    .map(event => SearchResult.parse((event.data as { output: unknown }).output))
  const progress = outputs.map(output => output.contributions.map(({ projection, checkpoint }) => `${projection}@${checkpoint}`))
  expect(progress).toEqual([
    ["memory.hybrid@3", "memory.cluster@3"],
    ["memory.hybrid@6", "memory.cluster@3"],
  ])
  expect(outputs[0]).toEqual(SearchResult.parse(first.result))
  expect(outputs[1]).toEqual(SearchResult.parse(second.result))
  expect(outputs[1]!.contributions[1]!.limitations).toContain("memory.cluster is at commit 3, behind the searched index at 6.")
  // Trace keeps search hits as candidates, never as read Beliefs.
  const references = events.filter(event => event.name === TraceEventName.CallEnded).map(referencesIn)
  expect(references.map(found => [found!.candidates.length > 0, found!.beliefs.length])).toEqual([
    [true, 0],
    [true, 0],
  ])
})

test("search and neighbors report the snapshot read after a concurrent sync", async () => {
  arranged = await arrangeMemory()
  const { core, memory, store } = arranged
  const ref = await observe(core, "initial", { claim: "Exports run nightly" })
  await memory.sync.catchUp()
  const added = await observe(core, "later", { claim: "Reports run weekly" })
  // Advance the same generation between selecting it and opening each read transaction.
  const advancing: ProjectionStore = {
    ...store,
    async view(query) {
      await memory.sync.catchUp()
      return store.view(query)
    },
    async neighbors(id, from, limits) {
      await memory.sync.catchUp()
      return store.neighbors(id, from, limits)
    },
  }
  const hybrid = createHybridProjection({ store: advancing, encoder: encoderA(), feed: core })
  const read = createCognitiveInterface({ canonical: core, projections: [hybrid.projection] })
  const result = await read.search({ text: "Reports run weekly" }, OUTSIDE)
  expect(result.hits).toContainEqual(added)
  expect(result.contributions[0]).toMatchObject({ checkpoint: 2, coverage: expect.stringContaining("through 2,") })
  expect(result.contributions[0]!.limitations.join(" ")).not.toContain("commits after")
  await observe(core, "third", { claim: "Imports run daily" })
  const neighbors = await hybrid.neighbors({ ref })
  expect(neighbors).toMatchObject({ checkpoint: 3, coverage: expect.stringContaining("through 3,") })
  expect(neighbors.limitations.join(" ")).not.toContain("commits after")
})

test(
  "while clusters lag a correction, labels and expansion stay with the Beliefs they know, and a failed refresh blocks no search",
  async () => {
    arranged = await arrangeMemory()
    const { core, memory, store } = arranged
    const capture = prepared("S-shared", "Exports run nightly.\nReports run weekly.\n")
    const basis = { source_refs: [{ source_id: "S-shared" }], premise_refs: [], reason: "Read from the capture" }
    const { changes } = await admit(core, "op-shared", capture, [
      draft({ subject: "Exports", claim: "Exports run nightly", basis }),
      draft({ subject: "Reports", claim: "Reports run weekly", basis }),
    ])
    const [exports, reports] = [changes[0]!.belief, changes[1]!.belief]
    const inferred = (claim: string) =>
      draft({ kind: "inferred", subject: "Exports", claim, basis: { source_refs: [], premise_refs: [exports], reason: "Follows from the export" } })
    const created = await commit(core, "infer", ActorKind.Dream, [{ type: MutationType.Create, draft: inferred("Exports finish before reports") }])
    const old = created.changes[0]!.belief
    await memory.sync.catchUp()
    expect(await memory.clusters.refresh()).toMatchObject({ checkpoint: 2, status: ProjectionStatus.Ready })
    const siblings = [exports, reports]

    const corrected = await commit(core, "correct", ActorKind.Dream, [
      { type: MutationType.Create, draft: inferred("Exports run hourly before reports") },
      { type: MutationType.Retire, target: old, reason: "They run hourly", replacement: { mutationIndex: 0 } },
    ])
    const next = corrected.changes[0]!.belief
    await memory.sync.catchUp()
    // A retired Belief keeps its references, and one that the index does not hold has none.
    expect(await memory.read.invoke("memory.neighbors", { ref: old }, OUTSIDE)).toMatchObject({ checkpoint: 3, hits: [exports] })
    const unknown = await memory.read.invoke("memory.neighbors", { ref: { belief_id: "B-nowhere" } }, OUTSIDE)
    expect(unknown).toMatchObject({ checkpoint: 3, hits: [] })
    expect(unknown.limitations).toContain("B-nowhere was not indexed at commit 3.")
    expect(await memory.read.invoke("memory.neighbors", { ref: next }, OUTSIDE)).toMatchObject({ checkpoint: 3, hits: [exports] })
    // The clusters stay at commit 2 and know only the old Belief.
    const lagging = await memory.read.search({ text: "Exports run hourly before reports" }, OUTSIDE)
    expect(lagging.hits).toContainEqual(next)
    const cluster = lagging.contributions.find(({ projection }) => projection === "memory.cluster")!
    expect(cluster.limitations).toContain("memory.cluster is at commit 2, behind the searched index at 3.")
    expect((cluster.native_context as { labels: { ref: string }[] }).labels.map(label => label.ref)).not.toContain(beliefKey(next))
    expect(await memory.read.invoke("memory.cluster", { ref: next }, OUTSIDE)).toMatchObject({
      checkpoint: 2,
      hits: [],
      native_context: { cluster: null },
    })
    const fromOld = await memory.read.invoke("memory.cluster", { ref: old }, OUTSIDE)
    expect(fromOld.hits).toEqual(expect.arrayContaining(siblings))
    expect(fromOld.hits).toHaveLength(2)

    // Cluster membership that cannot be computed blocks no search: the index answers at 3 and the clusters say why not.
    const failing = (): never => {
      throw new OperationError(OperationErrorCode.Unavailable, "The database did not answer in time")
    }
    const unclustered = createMemory({ canonical: core, store: { ...store, graph: failing }, encoder: encoderA() })
    expect((await unclustered.clusters.refresh().catch(error => error)).code).toBe(OperationErrorCode.Unavailable)
    const searched = await unclustered.read.search({ text: "Exports run hourly" }, OUTSIDE)
    expect(searched.hits).toContainEqual(next)
    expect(searched.contributions.map(({ projection, checkpoint, status }) => [projection, checkpoint, status])).toEqual([
      ["memory.hybrid", 3, ProjectionStatus.Ready],
      ["memory.cluster", 0, ProjectionStatus.NotReady],
    ])

    expect(await memory.clusters.refresh()).toMatchObject({ checkpoint: 3 })
    expect((await memory.read.invoke("memory.cluster", { ref: next }, OUTSIDE)).hits).toEqual(expect.arrayContaining(siblings))
    expect(await memory.read.invoke("memory.cluster", { ref: old }, OUTSIDE)).toMatchObject({ hits: [], native_context: { cluster: null } })
  },
)

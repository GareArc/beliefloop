import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import {
  ActorKind,
  type Belief,
  beliefKey,
  BeliefState,
  type CommitFeedEntry,
  type MutationBatch,
  MutationStatus,
  MutationType,
  type PreparedSource,
  ReadStatus,
  referencesIn,
  type Source,
  type TraceResolution,
} from "../../contracts"
import { createCanonicalStores } from "../../src/infrastructure/postgres/canonical-stores"
import { type Database, openDatabase } from "../../src/infrastructure/postgres/database"
import { createProjectionStore } from "../../src/infrastructure/postgres/projection-store"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { createCognitiveCore } from "../../src/modules/cognitive-core"
import { createMemory } from "../../src/modules/memory"
import { createTraceReader, explain } from "../../src/modules/trace"
import { contentHash } from "../doubles/cognitive-core"
import { RecordingReviewDesk } from "../doubles/interaction"
import { SimulatedEmbedding } from "../doubles/model"
import { fakeVendor } from "../unit/models/support"
import { arrange } from "./dispatch-support"
import { createLegacyDatabases, type LegacyStore, readLegacyStore, refOfKey } from "./legacy"

setDefaultTimeout(20_000)
const vendor = fakeVendor()

let legacy: Awaited<ReturnType<typeof createLegacyDatabases>>
let store: LegacyStore
let database: Database
let memoryDatabase: Database

beforeAll(async () => {
  store = await readLegacyStore()
  legacy = await createLegacyDatabases()
  await legacy.upgrade()
  database = openDatabase(legacy.url)
  memoryDatabase = openDatabase(legacy.memoryUrl)
})
afterAll(async () => {
  await Promise.all([database.close(), memoryDatabase.close()])
  await legacy.drop()
})

// How this version reads what the old one returned: Open and Held are Active, and nothing else is different.
const today = (belief: Belief): Belief => ({ ...belief, state: belief.state === BeliefState.Retired ? belief.state : BeliefState.Active })
const todayAll = (feed: CommitFeedEntry[]) => feed.map(entry => ({ ...entry, revisions: entry.revisions.map(today) }))
const todayOf = (batch: MutationBatch): MutationBatch => ({
  ...batch,
  mutations: batch.mutations.map(mutation =>
    mutation.type === MutationType.Create ? { ...mutation, draft: { ...mutation.draft, state: BeliefState.Active } } : mutation,
  ),
})

const coreOf = (from: Database) => createCognitiveCore(createCanonicalStores(from))
const encoder = () => new SimulatedEmbedding({ model: "word-hash-legacy", dimensions: 8 })
const memoryOf = () => createMemory({ canonical: coreOf(database), store: createProjectionStore(memoryDatabase), encoder: encoder() })

// The Reviews that the old desk published, which were never stored in a database.
async function publishedReviews() {
  const desk = new RecordingReviewDesk()
  const reader = readerOf(desk)
  const core = coreOf(database)
  for (const { operationId } of store.read.reviews) {
    const [recorded, commit] = await Promise.all([reader.findJudgment(operationId), core.findCommit(operationId)])
    if (recorded.status !== ReadStatus.Ok || commit.status !== ReadStatus.Ok) throw new Error(`${operationId} is lost`)
    await desk.publish({ judgment: recorded.value.trace, record: recorded.value.record, commit: commit.value })
  }
  return desk
}
const readerOf = (reviews: RecordingReviewDesk) =>
  createTraceReader({ store: createPostgresTraceStore(database), facts: createCanonicalStores(database), reviews })

const keysOf = ({ events, beliefs, sources, commits, reviews, unavailable }: TraceResolution) => ({
  events: events.map(({ runId, sequence }) => `${runId} ${sequence}`).sort(),
  beliefs: beliefs.map(({ id, revision }) => `${id}@${revision}`).sort(),
  sources: sources.map(({ id }) => id).sort(),
  commits: commits.map(({ operation_id }) => operation_id).sort(),
  reviews: reviews.map(({ id }) => id).sort(),
  unavailable,
})

test("every old revision, commit and head reads as before", async () => {
  const core = coreOf(database)
  expect(await core.read({ after: 0, limit: 100 })).toEqual(todayAll(store.read.feed))
  const { watermark, heads } = store.read.snapshot
  expect(await core.snapshot()).toEqual({ watermark, heads: heads.map(today) })
  const revisions = store.read.feed.flatMap(entry => entry.revisions)
  for (const revision of revisions) {
    const head = heads.find(({ id }) => id === revision.id)!
    expect(await core.get({ belief_id: revision.id, revision: revision.revision })).toEqual({
      status: ReadStatus.Ok,
      value: { belief: today(revision), head: { belief_id: head.id, revision: head.revision } },
    })
  }
})

test("an old citation still names the same Source bytes", async () => {
  const read = await coreOf(database).readSource({ source_id: "S-export-service", locator: "L2" })
  if (read.status !== ReadStatus.Ok) throw new Error(read.status)
  expect(new TextDecoder().decode(read.value.bytes)).toBe("Report mails may be 10 MB. Größere werden geteilt.")
  const whole = await coreOf(database).readSource({ source_id: "S-export-service" })
  if (whole.status !== ReadStatus.Ok) throw new Error(whole.status)
  expect(contentHash(whole.value.bytes)).toBe(whole.value.source.content_hash)
})

test("every recorded read still says what it returned", async () => {
  const traces = createPostgresTraceStore(database)
  for (const [key, returned] of Object.entries(store.read.returned)) {
    const [runId, sequence] = key.split(" ") as [string, string]
    const run = await traces.findRun(runId)
    expect(referencesIn(run!.events[Number(sequence)]!)).toEqual(returned)
  }
})

test("every old Belief and Review resolves to the same history, through old revisions and a retired premise", async () => {
  const desk = await publishedReviews()
  const reader = readerOf(desk)
  for (const [key, before] of Object.entries(store.read.resolved)) {
    if (!key.includes("@")) {
      expect(keysOf(await reader.resolve({ reviewId: key }))).toEqual(before)
      continue
    }
    const { cited, fragments, cut, searched, missing, ...keys } = before
    const ref = refOfKey(key)
    const resolution = await reader.resolve({ belief: ref })
    expect(keysOf(resolution)).toEqual(keys)
    const explained = explain(ref, resolution)!
    expect(Object.values(explained.cited).flat().map(({ id, revision }) => `${id}@${revision}`).sort()).toEqual(cited!)
    expect(explained.sources.map(source => source.ref) as unknown[]).toEqual(fragments!)
    expect(explained.unknowns.cut as unknown[]).toEqual(cut!)
    expect(explained.unknowns.searched).toHaveLength(searched!)
    expect(explained.unknowns.missing as unknown[]).toEqual(missing!)
  }
  const republished = await Promise.all(store.read.reviews.map(({ id }) => desk.get(id)))
  expect(republished).toEqual(store.read.reviews.map(value => ({ status: ReadStatus.Ok, value })))
})

test("a redelivered admission gets its original commit, and a changed one is refused", async () => {
  const core = coreOf(database)
  const original = store.read.feed[0]!.commit
  const source = await core.readSource({ source_id: "S-export-service" })
  if (source.status !== ReadStatus.Ok) throw new Error(source.status)
  const capture: PreparedSource = { source: source.value.source as Source, bytes: source.value.bytes }
  const batch = todayOf({ ...store.read.admission, sources: [capture] })
  const context = { actor: { kind: ActorKind.Provider, id: "provider" } }
  expect(await core.commit(batch, context)).toEqual({ status: MutationStatus.Committed, commit: original })
  const [first, ...others] = batch.mutations
  if (first?.type !== "create") throw new Error("Expected a create")
  const changed = { ...batch, mutations: [{ ...first, draft: { ...first.draft, claim: "Exports are kept for 31 days" } }, ...others] }
  expect(await core.commit(changed, context)).toMatchObject({ status: MutationStatus.IdempotencyMismatch })
})

test("a Memory database from before the upgrade keeps serving, and a rebuild finds the same heads", async () => {
  const memory = memoryOf()
  const scope = {} as Parameters<typeof memory.read.search>[1]
  const search = async () => (await memory.read.search({ text: "report mails size limit", include_retired: true, limit: 50 }, scope)).hits.map(beliefKey)
  const heads = store.read.snapshot.heads.map(({ id, revision }) => `${id}@${revision}`)
  const before = await search()
  expect(before.toSorted()).toEqual(heads.toSorted())
  await memory.sync.catchUp({})
  await memory.sync.rebuild({})
  expect(await search()).toEqual(before)
  const current = await memory.read.search({ text: "report mails size limit", limit: 50 }, scope)
  expect(current.hits.map(beliefKey)).not.toContain("B-mails@2")
})

// Both tasks need nothing but what was recorded. A model call would fail, because no reply is prepared.
test("a task that was interrupted before the upgrade finishes its recorded decision once, without a model call", async () => {
  const interrupted = await createLegacyDatabases()
  await interrupted.upgrade()
  const arranged = await arrange({ vendorUrl: vendor.url, databaseUrl: interrupted.url })
  try {
    const before = await arranged.commits()
    expect(await arranged.runtime.drain()).toMatchObject({ completed: 2, failed: 0, pending: 0 })
    expect(vendor.received).toHaveLength(0)
    const after = await arranged.commits()
    expect(after.slice(0, before.length)).toEqual(before)
    const [created, ...others] = after.slice(before.length)
    expect(others).toHaveLength(0)
    expect(created!.commit).toMatchObject({ operation_id: "uncommitted-1", actor: { kind: ActorKind.Investigator } })
    expect(created!.revisions.map(({ claim, state }) => [claim, state])).toEqual([
      ["Uncommitted silently", BeliefState.Active],
      ["Uncommitted with a question", BeliefState.Active],
    ])
    for (const [operationId, target] of [["unpublished-1", before.at(-1)!], ["uncommitted-1", created!]] as const) {
      const reviews = await arranged.desk.findByOperation(operationId)
      if (reviews.status !== ReadStatus.Ok) throw new Error(reviews.status)
      expect(reviews.value.map(review => review.target)).toEqual([target.commit.changes[1]!.after])
    }
  } finally {
    await arranged.end()
    await interrupted.drop()
  }
})

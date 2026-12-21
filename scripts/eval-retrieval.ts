// Retrieval evaluation with the configured embedding profile (by default the local CPU model of models.yaml), on a
// scratch database of its own. It admits hand-written Beliefs of the publishing-defaults captures through Lifecycle,
// syncs M3, runs the cases of evals/retrieval/fixture.ts and prints what search returned: ranks, exact references,
// channels, cited fragments, limitations and misses. It also switches from a simulated encoder of the same dimension to
// the configured one and reports the cutover. Needs `docker compose up -d --wait db`. `--keep` keeps the database.
import { SQL } from "bun"
import {
  ActorKind,
  type Belief,
  beliefKey,
  type BeliefRef,
  type CommitFeedEntry,
  type Mutation,
  MutationStatus,
  MutationType,
  type PreparedSource,
  ReadStatus,
  type SearchResult,
} from "../contracts"
import { CASES, OBSERVATIONS, type Observation, REPLY, RETIRED, type RetrievalCase } from "../evals/retrieval/fixture"
import { loadInputs } from "../evals/scenario"
import { compose } from "../src/composition"
import { createProjectionStore } from "../src/infrastructure/postgres/projection-store"
import { createMemory } from "../src/modules/memory"
import { SimulatedEmbedding } from "../tests/doubles/model"

const ADMIN_URL =
  process.env.TEST_DATABASE_URL ?? `postgres://beliefloop:beliefloop@127.0.0.1:${process.env.DB_PORT ?? 54320}/beliefloop`
const keep = process.argv.includes("--keep")
const OUTSIDE = { outsideRun: true } as const
const TOP = 5

const name = `eval_retrieval_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`
const admin = new SQL(ADMIN_URL, { max: 1 })
await admin.unsafe(`create database ${name}`)
const url = new URL(ADMIN_URL)
url.pathname = `/${name}`
// The Memory database is created by the application on start.
const memoryUrl = new URL(url)
memoryUrl.pathname = `/${name}_memory`

const ms = (start: number) => Math.round(performance.now() - start)
const out = (event: string, fields: object) => console.log(JSON.stringify({ event, ...fields }))

const app = await compose(
  { databaseUrl: url.href, memoryDatabaseUrl: memoryUrl.href, host: "127.0.0.1", port: 0 },
  { log: () => {} },
)
try {
  const { core, memory } = app
  const { captures, replies } = await loadInputs("publishing-defaults")
  const byId = new Map(captures.map(capture => [capture.source.id, capture]))
  const sourceOfBelief = new Map<string, string>()
  const provider = { actor: { kind: ActorKind.Provider, id: "retrieval-eval" } }

  async function submit(operationId: string, kind: ActorKind, mutations: Mutation[], sources: PreparedSource[] = []) {
    const context = { actor: { kind, id: `retrieval-eval-${kind}` } }
    const actor = kind === ActorKind.Provider ? provider : context
    const result = await core.commit({ operation_id: operationId, ...actor, causes: [], sources, mutations }, actor)
    if (result.status !== MutationStatus.Committed) throw new Error(`${operationId}: ${JSON.stringify(result)}`)
    return result.commit
  }

  async function admit(sourceId: string, capture: PreparedSource, drafts: Observation[], kind: "observed" | "asserted") {
    const mutations = drafts.map(({ locator, reason, ...fields }): Mutation => ({
      type: MutationType.Create,
      draft: {
        ...fields,
        kind,
        basis: { source_refs: [{ source_id: capture.source.id, ...(locator && { locator }) }], premise_refs: [], reason },
      },
    }))
    const commit = await submit(`admit-${sourceId}`, ActorKind.Provider, mutations, [capture])
    for (const change of commit.changes) sourceOfBelief.set(change.after.belief_id, sourceId)
    return commit
  }

  // Phase 0: an index built with a simulated encoder of the same dimension, then the configured one takes over.
  const store = createProjectionStore(app.memoryStorage.database)
  const simulated = new SimulatedEmbedding({ model: "word-hash-before-cutover", dimensions: app.models.embedding.space.dimensions })
  const before = createMemory({ canonical: core, store, encoder: simulated })
  for (const [sourceId, drafts] of Object.entries(OBSERVATIONS)) await admit(sourceId, byId.get(sourceId)!, drafts, "observed")
  const s07 = [...sourceOfBelief].find(([, source]) => source === RETIRED.capture)![0]
  await submit("retire-S-07", ActorKind.Dream, [
    { type: MutationType.Retire, target: { belief_id: s07, revision: 1 }, reason: RETIRED.reason },
  ])
  await before.sync.catchUp()
  const partial = await memory.hybrid.projection.progress()
  const partialRead = await memory.read.search({ text: "createPublication" }, OUTSIDE)
  let started = performance.now()
  const cutover = await memory.sync.catchUp()
  out("cutover", {
    space: app.models.embedding.space,
    beforeSpace: simulated.space,
    progressDuringTransition: partial,
    readDuringTransition: { status: partialRead.contributions[0]!.status, limitations: partialRead.contributions[0]!.limitations, hits: partialRead.hits.length },
    report: cutover,
    progressAfter: await memory.hybrid.projection.progress(),
    indexes: (await store.indexes()).map(({ id, space, checkpoint, active }) => ({ id, model: space.model, checkpoint, active })),
    buildMsIncludingModelLoad: ms(started),
  })
  await memory.clusters.refresh()

  async function seedText(sourceId: string) {
    const [beliefId] = [...sourceOfBelief].find(([, source]) => source === sourceId)!
    const read = await memory.read.get({ belief_id: beliefId, revision: 1 })
    if (read.status !== ReadStatus.Ok) throw new Error("missing seed")
    const { subject, aspect, claim, scope } = read.value.belief
    return { text: `${subject}. ${aspect}. ${claim} ${scope}`, seed: beliefId }
  }

  async function describeHit(ref: BeliefRef, rank: number, result: SearchResult) {
    const read = await memory.read.get(ref)
    const belief = read.status === ReadStatus.Ok ? read.value.belief : null
    const [cited] = belief?.basis.source_refs ?? []
    const fragment = cited ? await memory.read.readSource(cited, { maxBytes: 300 }) : null
    const fused = (result.contributions[0]?.native_context as { fused?: { ref: string; ranks: object }[] } | undefined)?.fused
    return {
      rank,
      ref: beliefKey(ref),
      capture: sourceOfBelief.get(ref.belief_id) ?? "unknown",
      kind: belief?.kind,
      state: belief?.state,
      claim: belief?.claim,
      channels: fused?.find(entry => entry.ref === beliefKey(ref))?.ranks,
      cited: cited && { ...cited, text: fragment?.status === ReadStatus.Ok ? new TextDecoder().decode(fragment.value.bytes) : null },
    }
  }

  async function run(testCase: RetrievalCase) {
    const query = "seed" in testCase.query ? await seedText(testCase.query.seed) : { text: testCase.query.text, seed: null }
    started = performance.now()
    const result = await memory.read.search({ text: query.text, include_retired: testCase.includeRetired ?? false }, OUTSIDE)
    const searchMs = ms(started)
    const hits = await Promise.all(result.hits.map((ref, index) => describeHit(ref, index + 1, result)))
    const others = hits.filter(hit => hit.ref.split("@")[0] !== query.seed)
    const rankOf = (capture: string) => others.findIndex(hit => hit.capture === capture) + 1 || null
    const relevant = Object.fromEntries(testCase.relevant.map(capture => [capture, rankOf(capture)]))
    const missed = testCase.relevant.filter(capture => !rankOf(capture))
    const unrelatedInTop = others.slice(0, TOP).filter(hit => testCase.unrelated.includes(hit.capture)).map(hit => hit.capture)
    out("case", {
      name: testCase.name,
      exercises: testCase.exercises,
      query: query.text,
      seedExcluded: query.seed,
      searchMs,
      relevantRankExcludingSeed: relevant,
      recallAt5: testCase.relevant.filter(capture => (rankOf(capture) ?? Infinity) <= TOP).length / testCase.relevant.length,
      missed,
      unrelatedInTop5: unrelatedInTop,
      contributions: result.contributions.map(({ projection, checkpoint, status, limitations }) => ({ projection, checkpoint, status, limitations })),
      hits,
    })
  }

  for (const testCase of CASES.filter(({ phase }) => phase === "initial")) await run(testCase)

  // Phase 2: the reply arrives as a Teach with its two scoped assertions.
  const text = replies[REPLY.id]!
  const bytes = new TextEncoder().encode(text)
  const reply: PreparedSource = {
    source: {
      id: `R-${REPLY.id}`,
      media_type: "text/plain",
      content_hash: `sha256:${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}`,
      captured_at: "2026-01-15T10:00:00.000Z",
      origin: { location: `publishing-defaults/replies.json#${REPLY.id}` },
      coverage: "The complete reply.",
    },
    bytes,
  }
  await admit(REPLY.id, reply, REPLY.assertions, "asserted")
  started = performance.now()
  out("sync", { report: await memory.sync.catchUp(), ms: ms(started) })
  for (const testCase of CASES.filter(({ phase }) => phase === "after-feedback")) await run(testCase)

  const feed: CommitFeedEntry[] = await core.read({ after: 0, limit: 100 })
  out("space", { commits: feed.length, beliefs: feed.flatMap(entry => entry.revisions).map((belief: Belief) => beliefKey({ belief_id: belief.id, revision: belief.revision })).length })
} finally {
  await app.close()
  if (!keep) {
    await admin.unsafe(`drop database if exists ${name} with (force)`)
    await admin.unsafe(`drop database if exists ${name}_memory with (force)`)
  } else {
    out("kept", { database: url.href.replace(/:[^:@/]+@/, ":***@"), memory: memoryUrl.href.replace(/:[^:@/]+@/, ":***@") })
  }
  await admin.close()
}
process.exit(0)

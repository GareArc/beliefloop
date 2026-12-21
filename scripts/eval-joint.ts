// Joint evaluation of Ingestion (M2), the cognitive core (M1) and Memory (M3) on one frozen corpus. It records what
// happened and judges nothing: scripts/score-joint.ts compares the records with labels a person wrote. Steps, limits and
// how to read the output are in evals/joint/README.md.
//
//   bun run eval:joint freeze|feedback --out <dir>            REAL MODEL, needs the key of the generation profile
//   bun run eval:joint replay --corpus <corpus.json> --out <dir> [--without <fixture,...>] [--seed <fixture>]
//   bun run eval:joint query|clusters|combinations|rebuild --out <dir>
//   bun run eval:joint drop --out <dir>                       drops the databases of <dir>
import { mkdir } from "node:fs/promises"
import { parseArgs } from "node:util"
import {
  ActorKind,
  type AdmissionResult,
  AdmissionStatus,
  type Belief,
  beliefKey,
  type BeliefDraft,
  BeliefRef,
  type CapabilityDescriptor,
  type EmbeddingModel,
  type HumanSignal,
  type JsonValue,
  MutationStatus,
  MutationType,
  OperationError,
  OperationErrorCode,
  type PreparedSource,
  ProjectionStatus,
  ReadStatus,
} from "../contracts"
import { loadInputs } from "../evals/scenario"
import { type Application, compose } from "../src/composition"
import { createProjectionStore } from "../src/infrastructure/postgres/projection-store"
import { createCognitiveInterface, createMemory, MEMORY_CAPABILITIES } from "../src/modules/memory"
import { contentsOf } from "../tests/integration/canonical"
import { administer, createEmptyDatabase, memoryUrlOf } from "../tests/integration/support"
import { wireIngestion } from "./ingestion"

const OUTSIDE = { outsideRun: true } as const
const SCENARIO = "publishing-defaults"
const ORDER = ["S-03", "S-01", "S-02", "S-07", "S-05", "S-06", "S-08", "S-04"]
const TEACH = "enterprise-restricted"
const DEFAULT_SEED = "S-04"
const LIMITS = [5, 10, 20]
const SEMANTIC = "memory.semantic_search"
const LEXICAL = "memory.lexical_search"

type Evidence = { fixture: string; locator: string | null; cited: string }
type Head = Pick<BeliefDraft, "kind" | "state" | "confidence" | "subject" | "aspect" | "claim" | "scope"> & {
  ref: string
  fixture: string
  reason: string
  evidence: Evidence[]
}
type Capture = { fixture: string; source: PreparedSource["source"]; text: string }
type Corpus = { note: string; captures: Capture[]; heads: Head[]; canonicalWatermark: number; projection: unknown; deliveries: unknown[] }
// `refs` maps the reference a head has in the corpus file to the one it has in this database. A replay gives new IDs.
// `seed` is the fixture whose Beliefs are the seeds, and `without` names the fixtures that the replay left out.
type Run = { databaseUrl: string; corpus: string; seed: string; without: string[]; refs: Record<string, string> }

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, corpus: { type: "string" }, without: { type: "string" }, seed: { type: "string" } },
})
if (!values.out) throw new Error("--out <dir> is required")
const out = values.out
await mkdir(out, { recursive: true })

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
const save = (name: string, value: unknown) => Bun.write(`${out}/${name}.json`, `${JSON.stringify(value, null, 2)}\n`)
const load = async <T>(path: string) => (await Bun.file(path).json()) as T
const round = (ms: number) => Math.round(ms * 10) / 10
const refOf = (key: string) => {
  const [belief_id, revision] = key.split("@")
  return BeliefRef.parse({ belief_id, revision: Number(revision) })
}
const configOf = (databaseUrl: string) => ({ databaseUrl, memoryDatabaseUrl: memoryUrlOf(databaseUrl), host: "127.0.0.1", port: 0 })
const log = (event: string) => {
  if (event.endsWith("_failed") || event.endsWith("unavailable")) console.error(event)
}

async function timed<T>(work: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const started = performance.now()
  const value = await work()
  return { value, ms: round(performance.now() - started) }
}

function requireKey(app: Application) {
  if (app.models.missingSecrets.length === 0) return
  console.error(`PENDING: no live call was made. Set ${app.models.missingSecrets.join(", ")} and run this step again.`)
  process.exit(2)
}

// The Belief and the exact bytes that each of its citations names, read back through the Cognitive Interface.
async function readBack(app: Application, ref: BeliefRef): Promise<{ belief: Belief; cited: { source_id: string; locator: string | null; cited: string }[] }> {
  const read = await app.memory.read.get(ref)
  if (read.status !== ReadStatus.Ok) throw new Error(`${beliefKey(ref)} has no canonical revision`)
  const cited = await Promise.all(
    read.value.belief.basis.source_refs.map(async source => {
      const fragment = await app.memory.read.readSource(source)
      if (fragment.status !== ReadStatus.Ok) throw new Error(`${beliefKey(ref)} cites bytes that cannot be read`)
      return { source_id: source.source_id, locator: source.locator ?? null, cited: decode(fragment.value.bytes) }
    }),
  )
  return { belief: read.value.belief, cited }
}

// Admits the fixed inputs once through the real Providers and model.
async function freeze() {
  const { url } = await createEmptyDatabase()
  const app = await compose(configOf(url), { log })
  try {
    requireKey(app)
    const { ingestion, usageOf, callsOf } = wireIngestion(app, log)
    const inputs = await loadInputs(SCENARIO)
    const admitted: { fixture: string; ref: BeliefRef }[] = []
    const deliveries: unknown[] = []
    const record = async (fixture: string, taskId: string, deliver: () => Promise<AdmissionResult>) => {
      const { value: result, ms } = await timed(deliver)
      if (result.status !== AdmissionStatus.Admitted) throw new Error(`${fixture} was not admitted: ${result.status}`)
      for (const { after } of result.commit.changes) admitted.push({ fixture, ref: after })
      deliveries.push({ fixture, status: result.status, beliefs: result.commit.changes.length, ms, calls: await callsOf(taskId), usage: await usageOf(taskId) })
      console.error(`${fixture}: ${result.commit.changes.length} Beliefs in ${Math.round(ms / 1000)} s`)
    }
    for (const id of ORDER) {
      const { source, bytes } = inputs.captures.find(capture => capture.source.id === id)!
      const { location, version } = source.origin
      if (source.media_type === "text/x-diff") {
        const [repository, number] = location.split("/pull/")
        const signal = { repository: repository!, number: Number(number), headRevision: version!, coverage: source.coverage, diff: decode(bytes) }
        await record(id, await ingestion.pullRequest.taskIdOf(signal), () => ingestion.pullRequest.deliver(signal))
      } else {
        const signal = { location, version, mediaType: source.media_type, coverage: source.coverage, content: decode(bytes) }
        await record(id, await ingestion.text.taskIdOf(signal), () => ingestion.text.deliver(signal))
      }
    }
    const author = { kind: ActorKind.Human, id: "product-owner" }
    const teach: HumanSignal = { submissionId: `joint-${TEACH}`, author, turns: [{ speaker: author, text: inputs.replies[TEACH]! }] }
    await record("human", await ingestion.human.taskIdOf(teach), () => ingestion.human.deliver(teach))

    const captures = new Map<string, Capture>()
    const heads: Head[] = []
    for (const { fixture, ref } of admitted) {
      const { belief, cited } = await readBack(app, ref)
      for (const { source_id } of belief.basis.source_refs) {
        if (captures.has(source_id)) continue
        const whole = await app.memory.read.readSource({ source_id })
        if (whole.status !== ReadStatus.Ok) throw new Error(`${source_id} cannot be read`)
        captures.set(source_id, { fixture, source: whole.value.source, text: decode(whole.value.bytes) })
      }
      const { kind, state, confidence, subject, aspect, claim, scope, basis } = belief
      const evidence = cited.map(({ source_id, ...rest }) => ({ fixture: captures.get(source_id)!.fixture, ...rest }))
      heads.push({ ref: beliefKey(ref), fixture, kind, state: state as Head["state"], confidence, subject, aspect, claim, scope, reason: basis.reason, evidence })
    }
    const projection = await index(app)
    const corpus: Corpus = {
      note: "Generated once by the real Providers from the synthetic publishing-defaults inputs. Do not regenerate it between comparisons.",
      captures: [...captures.values()],
      heads,
      canonicalWatermark: (await app.core.snapshot()).watermark,
      projection,
      deliveries,
    }
    await save("corpus", corpus)
    await save("run", { databaseUrl: url, corpus: `${out}/corpus.json`, seed: DEFAULT_SEED, without: [], refs: Object.fromEntries(heads.map(({ ref }) => [ref, ref])) } satisfies Run)
  } finally {
    await app.close()
  }
}

// Commits a preserved corpus again through Lifecycle, byte for byte, without a model. This compares retrieval
// implementations on the same Beliefs. It is a replay and never evidence of live extraction.
async function replay() {
  if (!values.corpus) throw new Error("--corpus <corpus.json> is required")
  const whole = await load<Corpus>(values.corpus)
  const without = values.without?.split(",") ?? []
  const seed = values.seed ?? DEFAULT_SEED
  const absent = without.filter(fixture => !whole.captures.some(capture => capture.fixture === fixture))
  if (absent.length > 0) throw new Error(`The corpus has no ${absent.join(", ")}`)
  const corpus = reduce(whole, without)
  if (!corpus.heads.some(head => head.fixture === seed)) throw new Error(`No Belief of ${seed} is left to seed from`)
  const { url } = await createEmptyDatabase()
  const app = await compose(configOf(url), { log })
  try {
    const actor = { kind: ActorKind.Provider, id: "corpus-replay" }
    const refs: Record<string, string> = {}
    for (const { fixture, source, text } of corpus.captures) {
      const own = corpus.heads.filter(head => head.fixture === fixture)
      const mutations = own.map(({ kind, state, confidence, subject, aspect, claim, scope, reason, evidence }) => {
        const source_refs = evidence.map(({ locator }) => ({ source_id: source.id, ...(locator && { locator }) }))
        return { type: MutationType.Create, draft: { kind, state, confidence, subject, aspect, claim, scope, basis: { source_refs, premise_refs: [], reason } } }
      })
      const sources = [{ source, bytes: new TextEncoder().encode(text) }]
      const result = await app.core.commit({ operation_id: `replay-${fixture}`, actor, causes: [], sources, mutations }, { actor })
      if (result.status !== MutationStatus.Committed) throw new Error(`${fixture}: ${JSON.stringify(result)}`)
      own.forEach((head, position) => (refs[head.ref] = beliefKey(result.commit.changes[position]!.after)))
    }
    console.error(JSON.stringify(await index(app)))
    await save("run", { databaseUrl: url, corpus: values.corpus, seed, without, refs } satisfies Run)
  } finally {
    await app.close()
  }
}

const reduce = (corpus: Corpus, without: string[]): Corpus => ({
  ...corpus,
  captures: corpus.captures.filter(({ fixture }) => !without.includes(fixture)),
  heads: corpus.heads.filter(({ fixture }) => !without.includes(fixture)),
})

async function index(app: Application) {
  const { value: report, ms } = await timed(() => app.memory.sync.catchUp())
  const canonical = (await app.core.snapshot()).watermark
  const progress = await app.memory.read.waitFor(canonical, 5_000)
  return { report, ms, progress, space: (await createProjectionStore(app.memoryStorage.database).indexes()).find(({ active }) => active)?.space }
}

async function open() {
  const run = await load<Run>(`${out}/run.json`)
  const corpus = reduce(await load<Corpus>(run.corpus), run.without)
  const app = await compose(configOf(run.databaseUrl), { log })
  const canonical = (await app.core.snapshot()).watermark
  if (canonical !== corpus.captures.length) throw new Error("The frozen corpus has changed")
  const labelOf = new Map(Object.entries(run.refs).map(([label, stored]) => [stored, label]))
  const seeds = corpus.heads.filter(head => head.fixture === run.seed)
  // Results name Beliefs as the corpus file does.
  const named = (refs: BeliefRef[]) => refs.map(ref => labelOf.get(beliefKey(ref)) ?? `unknown:${beliefKey(ref)}`)
  return { run, corpus, app, seeds, named, stored: (head: Head) => refOf(run.refs[head.ref]!), canonical }
}
type Opened = Awaited<ReturnType<typeof open>>

const QUERIES: Record<string, (head: Head) => string> = {
  A: head => head.claim,
  B: head => [head.subject, head.aspect, head.claim, head.scope].join("\n"),
  C: head => [head.subject, head.aspect, head.claim].join("\n"),
}

type Reading = { hits: BeliefRef[]; status: string; checkpoint: number }
const METHODS: Record<string, (app: Application, input: { text: string; limit?: number }) => Promise<Reading>> = {
  fusion: async (app, input) => {
    const { hits, contributions } = await app.memory.read.search(input, OUTSIDE)
    return { hits, status: contributions[0]!.status, checkpoint: contributions[0]!.checkpoint }
  },
  semantic: (app, input) => app.memory.read.invoke(SEMANTIC, input, OUTSIDE),
  lexical: (app, input) => app.memory.read.invoke(LEXICAL, input, OUTSIDE),
}

// Every limit is its own call, because the candidate pool of search depends on it. `limit + 1` lets the scorer drop
// the seed and still compare the same number of candidates for every method.
async function runQueries({ app, seeds, named }: Opened, limits: (number | null)[]) {
  await app.memory.read.search({ text: "warm the query encoder" }, OUTSIDE)
  const calls: { seed: string; query: string; method: string; limit: number | null; ms: number; status: string; checkpoint: number; hits: string[] }[] = []
  for (const seed of seeds) {
    for (const [query, textOf] of Object.entries(QUERIES)) {
      for (const [method, ask] of Object.entries(METHODS)) {
        for (const limit of limits) {
          const { value, ms } = await timed(() => ask(app, { text: textOf(seed), ...(limit !== null && { limit }) }))
          calls.push({ seed: seed.ref, query, method, limit, ms, status: value.status, checkpoint: value.checkpoint, hits: named(value.hits) })
        }
      }
    }
  }
  return calls
}

async function query() {
  const opened = await open()
  try {
    const calls = await runQueries(opened, [...LIMITS, null, ...LIMITS.map(limit => limit + 1)])
    // Every distinct hit resolves to its exact revision and to the bytes that it cites.
    const hits = new Set(calls.flatMap(call => call.hits))
    const byLabel = new Map(opened.corpus.heads.map(head => [head.ref, head]))
    for (const label of hits) {
      const head = byLabel.get(label)
      if (!head) throw new Error(`${label} is not in the corpus`)
      const { belief, cited } = await readBack(opened.app, opened.stored(head))
      if (belief.claim !== head.claim || JSON.stringify(cited.map(c => c.cited)) !== JSON.stringify(head.evidence.map(e => e.cited))) {
        throw new Error(`${label} does not read back as it was frozen`)
      }
    }
    await save("queries", { resolved: hits.size, calls })
    console.error(`${calls.length} calls, ${hits.size} distinct hits read back`)
  } finally {
    await opened.app.close()
  }
}

async function clusters() {
  const opened = await open()
  const { app, corpus, seeds, stored, named } = opened
  try {
    const { value: progress, ms: refreshMs } = await timed(() => app.memory.clusters.refresh())
    const expand = async (capability: string, head: Head, revision: number) => {
      const input = { ref: { ...stored(head), revision }, limit: 20 }
      const { value, ms } = await timed(() => app.memory.read.invoke(capability, input, OUTSIDE))
      return { seed: head.ref, ms, status: value.status, checkpoint: value.checkpoint, limitations: value.limitations, hits: named(value.hits), native: value.native_context }
    }
    const result: Record<string, unknown> = { refreshMs, progress }
    for (const capability of ["memory.cluster", "memory.neighbors"]) {
      // One after another, so that the time of one call holds no other.
      const expansions = []
      for (const head of seeds) expansions.push(await expand(capability, head, 1))
      result[capability] = expansions
      // A revision that the index does not hold must not borrow the relationships of the one it holds.
      result[`${capability} at an unindexed revision`] = await expand(capability, seeds[0]!, 2)
    }
    const membership: Record<string, string[]> = {}
    for (const head of corpus.heads) {
      const { native } = await expand("memory.cluster", head, 1)
      const cluster = String((native as { cluster?: unknown }).cluster)
      membership[cluster] = [...(membership[cluster] ?? []), head.ref]
    }
    await save("clusters", { ...result, membership })
  } finally {
    await app.close()
  }
}

// A caller that knows no capability by name. It fills in what the published schema requires.
function inputFor({ input_schema }: CapabilityDescriptor, text: string, ref: BeliefRef): JsonValue {
  const required = (input_schema as { required?: string[] }).required ?? []
  const known: Record<string, JsonValue> = { text, ref }
  const missing = required.filter(name => !(name in known))
  if (missing.length > 0) throw new Error(`This caller cannot fill in ${missing.join(", ")}`)
  return Object.fromEntries(required.map(name => [name, known[name]!]))
}

// The same generic caller against different sets of capabilities. A test of the boundary, not of an Investigator.
async function combinations() {
  const opened = await open()
  const { app, seeds, stored, named } = opened
  const store = createProjectionStore(app.memoryStorage.database)
  const encoder = app.models.embedding
  const broken: EmbeddingModel = {
    space: encoder.space,
    embed: () => Promise.reject(new OperationError(OperationErrorCode.Unavailable, "Simulated outage of the embedding model")),
  }
  const seed = seeds.find(head => head.claim.includes("restricted")) ?? seeds[0]!
  try {
    const memoryOf = (capabilities: readonly string[], using = encoder) => createMemory({ canonical: app.core, store, encoder: using, capabilities })
    const cases: [string, ReturnType<typeof memoryOf>][] = [
      ["stable operations only", memoryOf([])],
      ["with semantic search", memoryOf([SEMANTIC])],
      ["with lexical search", memoryOf([LEXICAL])],
      ["with neighbors and clusters", memoryOf(["memory.neighbors", "memory.cluster"])],
      ["all capabilities", memoryOf(MEMORY_CAPABILITIES)],
      ["all capabilities, embedding model down", memoryOf(MEMORY_CAPABILITIES, broken)],
    ]
    const results = []
    for (const [name, memory] of cases) {
      if (name !== "stable operations only") await memory.clusters.refresh()
      results.push({ case: name, ...(await exercise(memory.read)) })
    }
    const recent = {
      descriptor: {
        name: "example.recent_heads",
        description: "TEST DOUBLE. The newest Belief heads first, whatever they say. Candidates only, not evidence.",
        input_schema: { type: "object", properties: { limit: { type: "integer", minimum: 1 } } },
      },
      invoke: async () => ({
        projection: "example.recent",
        checkpoint: opened.canonical,
        status: ProjectionStatus.Ready,
        coverage: "All heads",
        limitations: ["Test double."],
        hits: [stored(opened.corpus.heads.at(-1)!)],
      }),
    }
    const substitute = createCognitiveInterface({ canonical: app.core, projections: [app.memory.hybrid.projection], capabilities: [recent] })
    results.push({ case: "a substitute capability of another projection (test double)", ...(await exercise(substitute)) })
    await save("combinations", results)
  } finally {
    await app.close()
  }

  async function exercise(read: ReturnType<typeof createCognitiveInterface>) {
    const search = await read.search({ text: seed.claim }, OUTSIDE)
    const discovered = await read.listCapabilities()
    const invoked = []
    for (const descriptor of discovered) {
      const { status, limitations, hits } = await read.invoke(descriptor.name, inputFor(descriptor, seed.claim, stored(seed)), OUTSIDE)
      invoked.push({ name: descriptor.name, status, hits: named(hits), limitations })
    }
    const absent = await read.invoke("example.absent", {}, OUTSIDE).catch(error => (error as OperationError).code)
    const { status, limitations } = search.contributions[0]!
    return { search: { status, limitations, hits: named(search.hits) }, invoked, absent }
  }
}

// Drops only the Memory database and builds it again from Core.
async function rebuild() {
  const opened = await open()
  const { app, run } = opened
  const heads = async (from: Application) =>
    (await createProjectionStore(from.memoryStorage.database).graph())!.beliefs.map(({ ref }) => beliefKey(ref)).sort()
  const digest = async (from: Application) => new Bun.CryptoHasher("sha256").update(JSON.stringify(await contentsOf(from.database))).digest("hex")
  let before
  try {
    before = { core: await digest(app), indexed: await heads(app), checkpoint: (await app.memory.read.waitFor(0, 0))[0], calls: await runQueries(opened, [10]) }
  } finally {
    await app.close()
  }
  await administer(`drop database ${new URL(memoryUrlOf(run.databaseUrl)).pathname.slice(1)} with (force)`)
  const again = await open()
  try {
    const empty = (await again.app.memory.read.waitFor(0, 0))[0]
    const { value: report, ms } = await timed(() => again.app.memory.sync.catchUp())
    const calls = await runQueries(again, [10])
    const changed = calls.flatMap((call, position) => {
      const old = before.calls[position]!
      return JSON.stringify(old.hits) === JSON.stringify(call.hits) ? [] : [{ seed: call.seed, query: call.query, method: call.method, before: old.hits, after: call.hits }]
    })
    const result = {
      coreUnchanged: before.core === (await digest(again.app)),
      coreDigest: before.core,
      before: before.checkpoint,
      afterDrop: empty,
      rebuild: { ...report, ms },
      indexedRefs: before.indexed.length,
      indexedRefsEqual: JSON.stringify(before.indexed) === JSON.stringify(await heads(again.app)),
      queriesCompared: calls.length,
      changed,
    }
    await save("rebuild", result)
    console.error(JSON.stringify({ ...result, changed: changed.length }))
  } finally {
    await again.app.close()
  }
}

// What a person says about a Review, submitted as M6 will submit it. M6 does not exist: the Review ID is a fixture.
async function feedback() {
  const { url, drop: dropDatabases } = await createEmptyDatabase()
  const app = await compose(configOf(url), { log })
  try {
    requireKey(app)
    const { ingestion, usageOf, callsOf } = wireIngestion(app, log)
    const { captures, replies } = await loadInputs(SCENARIO)
    const { source, bytes } = captures.find(capture => capture.source.id === "S-02")!
    const observed = await ingestion.text.deliver({
      location: source.origin.location,
      version: source.origin.version,
      mediaType: source.media_type,
      coverage: source.coverage,
      content: decode(bytes),
    })
    if (observed.status !== AdmissionStatus.Admitted) throw new Error("S-02 was not admitted")
    const target = observed.commit.changes.at(-1)!.after
    const investigator = { kind: ActorKind.Agent, id: "investigator" }
    const person = (id: string) => ({ kind: ActorKind.Human, id })
    const question = {
      speaker: investigator,
      text: "In the Enterprise edition, createPublication publishes as restricted when the request names no visibility. Is restricted the intended default for Enterprise publishing?",
    }
    const confirmed: HumanSignal = {
      submissionId: "joint-confirmed",
      author: person("carol"),
      reviewId: "fixture-review-1",
      target,
      turns: [
        question,
        { speaker: person("alice"), text: "Enterprise should be restricted." },
        { speaker: person("bob"), text: "Enterprise should be public. Maybe scheduled publishing should be public as well." },
        {
          speaker: person("carol"),
          text: "Final decision: Enterprise publishing defaults to restricted. Bulk import inherits the source document's visibility.",
        },
      ],
    }
    const uncertain: HumanSignal = {
      submissionId: "joint-uncertain",
      author: person("bob"),
      reviewId: "fixture-review-2",
      target,
      turns: [question, { speaker: person("bob"), text: "I am not sure. Let me check with the platform team." }],
    }
    const yes: HumanSignal = {
      submissionId: "joint-yes",
      author: person("carol"),
      reviewId: "fixture-review-3",
      target,
      turns: [question, { speaker: person("carol"), text: "Yes." }],
    }
    const teach: HumanSignal = {
      submissionId: "joint-teach",
      author: person("carol"),
      turns: [{ speaker: person("carol"), text: replies[TEACH]! }],
    }
    const changed: HumanSignal = { ...confirmed, turns: [...confirmed.turns.slice(0, -1), { speaker: person("carol"), text: "Final decision: Enterprise publishing defaults to public." }] }
    const cases: [string, HumanSignal][] = [
      ["A confirmed answer after a disagreement", confirmed],
      ["C identical retry", confirmed],
      ["C changed replay after admission", changed],
      ["B uncertain reply", uncertain],
      ["B uncertain reply again", uncertain],
      ["D standalone Teach", teach],
      ["E short confirmation of a question", yes],
    ]
    const results = []
    for (const [name, signal] of cases) {
      const taskId = await ingestion.human.taskIdOf(signal)
      const before = await contentsOf(app.database)
      const callsBefore = (await callsOf(taskId)).length
      const { value: result, ms } = await timed(() => ingestion.human.deliver(signal))
      const after = await contentsOf(app.database)
      const beliefs =
        result.status === AdmissionStatus.Admitted ? await Promise.all(result.commit.changes.map(async ({ after: ref }) => describe(ref))) : []
      const { commit: _, ...outcome } = result as AdmissionResult & { commit?: unknown }
      results.push({
        case: name,
        signal,
        ...outcome,
        ms,
        beliefs,
        cognitionUnchanged: Bun.deepEquals(before, after),
        modelCalls: (await callsOf(taskId)).length - callsBefore,
        usage: await usageOf(taskId),
      })
      console.error(`${name}: ${result.status}, ${beliefs.length} Beliefs`)
    }
    await save("feedback", { target: beliefKey(target), results })
  } finally {
    await app.close()
    await dropDatabases()
  }

  async function describe(ref: BeliefRef) {
    const { belief, cited } = await readBack(app, ref)
    const whole = await app.memory.read.readSource({ source_id: belief.basis.source_refs[0]!.source_id })
    const { kind, state, confidence, claim, scope, basis } = belief
    return {
      kind,
      state,
      confidence,
      claim,
      scope,
      reason: basis.reason,
      cited: cited.map(({ locator, cited: text }) => ({ locator, text })),
      source: whole.status === ReadStatus.Ok ? decode(whole.value.bytes) : null,
    }
  }
}

async function drop() {
  const { databaseUrl } = await load<Run>(`${out}/run.json`)
  for (const url of [databaseUrl, memoryUrlOf(databaseUrl)]) await administer(`drop database if exists ${new URL(url).pathname.slice(1)} with (force)`)
}

const STEPS: Record<string, () => Promise<void>> = { freeze, replay, query, clusters, combinations, rebuild, feedback, drop }
const step = STEPS[positionals[0] ?? ""]
if (!step) throw new Error(`The step must be one of ${Object.keys(STEPS).join(", ")}`)
await step()

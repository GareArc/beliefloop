import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import {
  ActorKind,
  beliefKey,
  type CallScope,
  CapabilityDescriptor,
  type EmbeddingModel,
  type JsonValue,
  MutationType,
  OperationErrorCode,
  ProjectionReadResult,
  ProjectionStatus,
  type SearchResult,
} from "../../contracts"
import { createCognitiveInterface, MEMORY_CAPABILITIES } from "../../src/modules/memory"
import { arrangeMemory, commit, ControlledEncoder, encoderA, encoderB, observe } from "./memory-support"
import { draft } from "../contract/examples"
import { administer } from "./support"

setDefaultTimeout(30_000)

// The semantic and lexical channels of the hybrid projection as optional, self-describing capabilities beside search.
const OUTSIDE = { outsideRun: true } as const
const SEMANTIC = "memory.semantic_search"
const LEXICAL = "memory.lexical_search"
let arranged: Awaited<ReturnType<typeof arrangeMemory>> | undefined
afterEach(async () => {
  await arranged?.drop()
  arranged = undefined
})

type Scored = { ref: string; rank: number; score: number }
type ChannelContext = { index: string; channel: string; measure: string; hits: Scored[] }
const contextOf = (result: ProjectionReadResult) => result.native_context as ChannelContext

// Records the scope each embedding call was charged to.
class ScopedEncoder extends ControlledEncoder {
  scopes: CallScope[] = []
  override async embed(texts: string[], scope: CallScope) {
    this.scopes.push(scope)
    return super.embed(texts, scope)
  }
}

async function arrangeSpace(options: Parameters<typeof arrangeMemory>[0] = {}) {
  arranged = await arrangeMemory(options)
  const { core, memory } = arranged
  const publish = await observe(core, "publish", { subject: "Community publishing", claim: "createPublication defaults visibility to public" })
  const workspace = await observe(core, "workspace", { subject: "Workspaces", claim: "Any member can create a workspace" })
  const legacy = await observe(core, "legacy", { subject: "Legacy export", claim: "Exports run nightly at two" })
  const retired = await commit(core, "retire-legacy", ActorKind.Dream, [{ type: MutationType.Retire, target: legacy, reason: "Superseded" }])
  await memory.sync.catchUp()
  return { ...arranged, publish, workspace, legacy, retiredHead: retired.changes[0]!.after }
}

test("discovery lists each optional capability with a schema and a description an unfamiliar agent can act on", async () => {
  const { memory } = await arrangeSpace()
  const listed = await memory.read.listCapabilities()
  expect(listed.map(({ name }) => name)).toEqual([...MEMORY_CAPABILITIES])
  for (const descriptor of listed) CapabilityDescriptor.parse(descriptor)
  for (const name of [SEMANTIC, LEXICAL]) {
    const { input_schema, description } = listed.find(descriptor => descriptor.name === name)!
    expect(input_schema).toMatchObject({
      type: "object",
      required: ["text"],
      additionalProperties: false,
      properties: { text: expect.any(Object), scope: expect.any(Object), limit: { maximum: 50 }, include_retired: { type: "boolean" } },
    })
    // When to use it, what comes back, what the scores mean, limits and availability.
    for (const phrase of ["Use it for", "best first", "not evidence", "include_retired", "not_ready", "checkpoint", "limit"]) {
      expect(description).toContain(phrase)
    }
  }
  expect(listed.find(({ name }) => name === LEXICAL)!.description).toContain("does not embed")
  expect(listed.find(({ name }) => name === SEMANTIC)!.description).toContain("embedding call")
})

test("each channel answers on its own: ranked exact revisions, scores, checkpoint and coverage from one snapshot", async () => {
  const encoder = new ScopedEncoder(encoderA())
  const { memory, publish, workspace } = await arrangeSpace({ encoder })
  encoder.texts = []

  const lexical = await memory.read.invoke(LEXICAL, { text: "createPublication" }, OUTSIDE)
  expect(lexical).toMatchObject({ projection: "memory.hybrid", checkpoint: 4, status: ProjectionStatus.Ready })
  expect(lexical.hits[0]).toEqual(publish)
  expect(lexical.coverage).toBe("Heads of every Belief committed through 4, retired ones excluded")
  expect(lexical.limitations).toEqual(["Candidates only: lexical, cosine and reference proximity are not evidence. Read exact revisions."])
  expect(contextOf(lexical)).toMatchObject({ channel: LEXICAL, measure: "pg_trgm word_similarity" })
  const lexicalScores = contextOf(lexical).hits
  expect(lexicalScores.map(({ ref, rank }) => [ref, rank])).toEqual(lexical.hits.map((ref, index) => [beliefKey(ref), index + 1]))
  expect(lexicalScores[0]).toMatchObject({ ref: beliefKey(publish), score: 1 })
  expect(lexicalScores.every(({ score }, index) => score >= 0.3 && score <= (lexicalScores[index - 1]?.score ?? 1))).toBe(true)
  // Lexical search never embeds.
  expect(encoder.texts).toEqual([])

  const scope = { outsideRun: true, signal: new AbortController().signal } as const
  const semantic = await memory.read.invoke(SEMANTIC, { text: "Any member can create a workspace", limit: 2 }, scope)
  expect(semantic).toMatchObject({ checkpoint: 4, status: ProjectionStatus.Ready })
  expect(semantic.hits).toHaveLength(2)
  expect(semantic.hits[0]).toEqual(workspace)
  const scores = contextOf(semantic).hits
  expect(scores.map(({ rank }) => rank)).toEqual([1, 2])
  expect(scores[0]!.score).toBeGreaterThanOrEqual(scores[1]!.score)
  expect(contextOf(semantic).measure).toStartWith("cosine similarity, word-hash-a")
  // The query was embedded once, in the caller's scope.
  expect(encoder.texts).toEqual(["Any member can create a workspace"])
  expect(encoder.scopes.at(-1)).toBe(scope)
})

test("the retirement policy is that of search: retired heads only on request, and a stale revision is never passed off", async () => {
  const { memory, core, retiredHead, publish } = await arrangeSpace()
  for (const name of [SEMANTIC, LEXICAL]) {
    expect((await memory.read.invoke(name, { text: "Exports run nightly at two" }, OUTSIDE)).hits).not.toContainEqual(retiredHead)
    const retired = await memory.read.invoke(name, { text: "Exports run nightly at two", include_retired: true }, OUTSIDE)
    expect(retired.hits).toContainEqual(retiredHead)
    expect(retired.coverage).toContain("retired ones included")
  }
  // A revision the index still holds after Core moved on is checked against M1 and named.
  const inferred = (claim: string) =>
    draft({ kind: "inferred", subject: "Imports", claim, basis: { source_refs: [], premise_refs: [publish], reason: "Follows" } })
  const created = await commit(core, "infer", ActorKind.Dream, [{ type: MutationType.Create, draft: inferred("Imported pages inherit createPublication defaults") }])
  const old = created.changes[0]!.after
  await memory.sync.catchUp()
  const retired = await commit(core, "retire", ActorKind.Dream, [{ type: MutationType.Retire, target: old, reason: "The default changed" }])
  const head = beliefKey(retired.changes[0]!.after)
  const text = "Imported pages inherit createPublication"
  const current = await memory.read.invoke(LEXICAL, { text }, OUTSIDE)
  expect(current.hits).not.toContainEqual(old)
  expect(current.limitations).toContain(`Dropped ${beliefKey(old)}: its current head ${head} is retired.`)
  const stale = await memory.read.invoke(LEXICAL, { text, include_retired: true }, OUTSIDE)
  expect(stale.hits[0]).toEqual(old)
  expect(stale.limitations).toContain(`${beliefKey(old)} is not the current head (${head}).`)
  expect(stale.limitations).toContain("The Belief Space has commits after 5 that this index does not cover yet.")
})

test("invalid input is the caller's and rejects; an absent capability is unsupported", async () => {
  const { memory } = await arrangeSpace({ capabilities: [] })
  expect(await memory.read.listCapabilities()).toEqual([])
  for (const name of [SEMANTIC, LEXICAL, "memory.neighbors", "memory.cluster"]) {
    expect((await memory.read.invoke(name, { text: "x" }, OUTSIDE).catch(error => error)).code).toBe(OperationErrorCode.UnsupportedCapability)
  }
  const full = arranged!.compose({ capabilities: [...MEMORY_CAPABILITIES] })
  const inputs: JsonValue[] = [{}, { text: " " }, { text: "x", limit: 51 }, { text: "x", limit: 0 }, { text: "x", extra: true }, "x"]
  for (const input of inputs) {
    for (const name of [SEMANTIC, LEXICAL]) {
      expect((await full.read.invoke(name, input, OUTSIDE).catch(error => error)).code).toBe(OperationErrorCode.InvalidInput)
    }
  }
})

test("any combination of capabilities can be offered, a substitute describes itself, and search is the same in every one", async () => {
  const { compose, core } = await arrangeSpace()
  const combinations = [[], [SEMANTIC], [LEXICAL], ["memory.neighbors", "memory.cluster"], [...MEMORY_CAPABILITIES]]
  const searches: SearchResult[] = []
  for (const capabilities of combinations) {
    const memory = compose({ capabilities })
    expect((await memory.read.listCapabilities()).map(({ name }) => name)).toEqual(capabilities)
    searches.push(await memory.read.search({ text: "create publication visibility" }, OUTSIDE))
  }
  expect(searches.every(search => Bun.deepEquals(search, searches[0]))).toBe(true)
  expect(searches[0]!.hits.length).toBeGreaterThan(0)
  expect(() => compose({ capabilities: ["memory.everything"] })).toThrow("M3 offers no capability memory.everything")

  // A capability of another projection, a test double, listed and invoked through the same interface.
  const substitute = {
    descriptor: { name: "test.recent", description: "Most recent heads first. Candidates only.", input_schema: { type: "object" } },
    invoke: async (): Promise<ProjectionReadResult> => ({
      projection: "test.recent",
      checkpoint: 4,
      status: ProjectionStatus.Ready,
      coverage: "Simulated",
      limitations: [],
      hits: [{ belief_id: "B-fabricated", revision: 1 }],
    }),
  }
  const read = createCognitiveInterface({ canonical: core, projections: [], capabilities: [substitute] })
  expect(await read.listCapabilities()).toEqual([substitute.descriptor])
  const invoked = await read.invoke("test.recent", {}, OUTSIDE)
  expect(invoked.hits).toEqual([])
  expect(invoked.limitations).toEqual(["Rejected B-fabricated@1: no canonical revision exists."])
})

test("without a usable index each channel says not_ready, returns nothing and scans nothing else", async () => {
  arranged = await arrangeMemory()
  const { core, compose, memoryDatabase } = arranged
  await observe(core, "only", { claim: "Exports run nightly" })
  // No generation yet.
  for (const name of [SEMANTIC, LEXICAL]) {
    expect(await arranged.memory.read.invoke(name, { text: "Exports" }, OUTSIDE)).toEqual({
      projection: "memory.hybrid",
      checkpoint: 0,
      status: ProjectionStatus.NotReady,
      coverage: "Nothing",
      limitations: ["No active index generation."],
      hits: [],
    })
  }
  await arranged.memory.sync.catchUp()

  // The query cannot be embedded: semantic is unavailable, lexical still answers in full.
  const failing = new ControlledEncoder(encoderA())
  failing.failOn = /./
  const down = compose({ encoder: failing })
  expect(await down.read.invoke(SEMANTIC, { text: "Exports" }, OUTSIDE)).toMatchObject({
    checkpoint: 1,
    status: ProjectionStatus.NotReady,
    coverage: "Nothing",
    limitations: ["No cosine channel: the query could not be embedded (unavailable)."],
    hits: [],
  })
  expect(await down.read.invoke(LEXICAL, { text: "Exports" }, OUTSIDE)).toMatchObject({ status: ProjectionStatus.Ready, hits: [expect.any(Object)] })

  // The index holds another vector space: no cosine comparison across spaces.
  const other = compose({ encoder: encoderB() })
  const refused = await other.read.invoke(SEMANTIC, { text: "Exports" }, OUTSIDE)
  expect(refused).toMatchObject({ status: ProjectionStatus.NotReady, hits: [] })
  expect(refused.limitations[0]).toStartWith("No cosine channel: the index holds vectors of word-hash-a")
  expect(await other.read.invoke(LEXICAL, { text: "Exports" }, OUTSIDE)).toMatchObject({ status: ProjectionStatus.Ready, checkpoint: 1 })

  // A cancelled call is the caller's.
  const stopped = new AbortController()
  stopped.abort()
  const cancelling: EmbeddingModel = {
    space: encoderA().space,
    embed: async (_, scope) => {
      scope.signal?.throwIfAborted()
      throw new Error("unreachable")
    },
  }
  const cancelled = await compose({ encoder: cancelling }).read.invoke(SEMANTIC, { text: "Exports" }, { outsideRun: true, signal: stopped.signal }).catch(error => error)
  expect(cancelled).toBeInstanceOf(Error)

  // The Memory database is gone: unavailable, nothing in its place.
  await administer(`drop database ${new URL(memoryDatabase.url).pathname.slice(1)} with (force)`)
  for (const name of [SEMANTIC, LEXICAL]) {
    const result = await arranged.memory.read.invoke(name, { text: "Exports" }, OUTSIDE)
    expect(result).toMatchObject({ status: ProjectionStatus.NotReady, coverage: "Nothing", hits: [] })
  }
})

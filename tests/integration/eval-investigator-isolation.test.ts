import { afterAll, beforeAll, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { type Investigator, type JudgmentOutput, type SeedResult, TraceEventName } from "../../contracts"
import { CorpusIndex, type Isolation, loadCorpus } from "../../evals/investigator/evaluation"
import { configOf, investigateUnits, type UnitsOptions } from "../../scripts/eval-investigator-units"
import { commitCorpus, type Corpus, currentDraft, currentQuestion, indexCorpus, reduceCorpus, refOf } from "../../scripts/joint-corpus"
import { type Application, compose, DEFAULT_SETTINGS } from "../../src/composition"
import { traceReads } from "../../src/modules/trace"
import { encoderA } from "./memory-support"
import { administer, createEmptyDatabase } from "./support"

const SEEDS = ["C-4#4", "C-2#3", "C-3#2"]
const WROTE = "SIMULATED inference about"

const corpus = await loadCorpus(1)
let base: Awaited<ReturnType<typeof createEmptyDatabase>>
let index: CorpusIndex
let before: number

beforeAll(async () => {
  base = await createEmptyDatabase()
  const app = await compose(configOf(base.url), { log: () => {}, encoder: encoderA() })
  try {
    const others = corpus.captures.map(({ fixture }) => fixture).filter(fixture => !["C-2", "C-3", "C-4"].includes(fixture))
    index = new CorpusIndex(corpus, await commitCorpus(app, reduceCorpus(corpus as Corpus, others)))
    await indexCorpus(app)
    before = (await app.core.snapshot()).watermark
  } finally {
    await app.close()
  }
}, 60_000)
afterAll(() => base?.drop())

// SIMULATED. It writes an inferred Belief and a Review for every Seed, and decides by what the Belief Space holds at that
// moment, so anything that an earlier unit left behind changes its answer.
const writer = (app: Application): Investigator => ({
  async investigate(unit, context) {
    // What the running application does in the background after every commit.
    await app.memory.sync.catchUp()
    const traced = traceReads(app.memory.read, context)
    const { watermark } = await app.core.snapshot()
    const results = []
    for (const ref of unit.seeds) {
      const seed = await traced.get(ref)
      const found = await app.memory.read.search({ text: `${WROTE} arrival cards`, limit: 50 }, context)
      const known = await Promise.all(found.hits.map(async hit => {
        const read = await app.memory.read.get(hit)
        return read.status === "ok" ? read.value.belief.claim : read.status
      }))
      const seen = { watermark, earlier: known.filter(claim => claim.startsWith(WROTE)).toSorted(), found: known.filter(claim => !claim.startsWith(WROTE)).toSorted() }
      const reason = JSON.stringify(seen)
      const basis = { source_refs: [], premise_refs: [ref], reason }
      const { subject, aspect, scope } = index.head(index.nameOf(ref))
      const outputs: JudgmentOutput[] = [
        { type: "inferred", draft: currentDraft({ kind: "inferred", state: "held", confidence: "low", subject, aspect, claim: `${WROTE} ${index.nameOf(ref)}`, scope, basis }), reads: [seed.trace] },
        currentQuestion({ type: "review", intent: { target: { ref }, question: `SIMULATED question after ${seen.earlier.length} inferences`, reason, delivery: "board" }, basis, reads: [seed.trace] }),
      ]
      results.push({ seed: ref, status: "covered", outputs } satisfies SeedResult)
    }
    return (await context.trace.recordJudgment(unit, { results })).record
  },
})

// What each Seed saw and decided, by the name of the Seed, whatever the order was.
async function resultsOf(order: string[], isolation: Isolation, options: Partial<UnitsOptions> = {}) {
  const { units, moved } = await investigateUnits({
    what: "isolation", databaseUrl: base.url, isolation, settings: DEFAULT_SETTINGS, encoder: encoderA(), log: () => {},
    units: order.map(name => [{ name, ref: refOf(index.stored(name)) }]),
    investigatorFor: async app => writer(app),
    heads: SEEDS.map(name => refOf(index.stored(name))),
    ...options,
  })
  expect(moved).toEqual([])
  return Object.fromEntries(
    units.map(({ seeds, error, events }) => {
      expect(error).toBeNull()
      const { results } = events.find(({ name }) => name === TraceEventName.JudgmentRecorded)!.data as { results: SeedResult[] }
      const outputs = results.flatMap(result => (result.status === "covered" ? result.outputs : []))
      const inference = outputs.find(output => output.type === "inferred")!
      return [seeds.join(), { saw: JSON.parse(inference.draft.basis.reason), claim: inference.draft.claim, questions: outputs.flatMap(output => (output.type === "review" ? [output.intent.question] : [])) }]
    }),
  )
}

test("solo Seeds see the same prepared state and give the same result in either order", async () => {
  const forward = await resultsOf(SEEDS, "unit")
  expect(await resultsOf(SEEDS.toReversed(), "unit")).toEqual(forward)
  for (const seed of SEEDS) {
    expect(forward[seed]!.saw).toMatchObject({ watermark: before, earlier: [] })
    expect(forward[seed]!.saw.found.length).toBeGreaterThan(0)
    expect(forward[seed]!.questions).toEqual(["SIMULATED question after 0 inferences"])
  }
}, 60_000)

test("the same Seeds on one shared copy see each other's writes, so their results depend on the order", async () => {
  const forward = await resultsOf(SEEDS, "run")
  const backward = await resultsOf(SEEDS.toReversed(), "run")
  expect(SEEDS.map(seed => forward[seed]!.saw.earlier.length)).toEqual([0, 1, 2])
  expect(SEEDS.map(seed => backward[seed]!.saw.earlier.length)).toEqual([2, 1, 0])
  expect(backward).not.toEqual(forward)
}, 60_000)

test("a unit that breaks leaves no database behind and does not change the prepared one", async () => {
  const urls: string[] = []
  const broken = resultsOf(SEEDS.slice(0, 1), "unit", { investigatorFor: async app => {
    const [row] = await app.database.db.execute(sql`select current_database() as name`)
    urls.push(String(row!.name))
    throw new Error("SIMULATED defect")
  } })
  await expect(broken).rejects.toThrow("SIMULATED defect")
  // A database of that name can be created again only if it is gone.
  for (const name of new Set(urls)) for (const own of [name, `${name}_memory`]) {
    await administer(`create database ${own}`)
    await administer(`drop database ${own}`)
  }
  expect(urls.length).toBeGreaterThan(0)
  expect((await resultsOf(SEEDS.slice(0, 1), "unit"))[SEEDS[0]!]!.saw).toMatchObject({ watermark: before, earlier: [] })
}, 60_000)

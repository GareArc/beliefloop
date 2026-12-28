// How far search alone reaches along the stated paths of evals/investigator/v3 while the collection grows. No model is asked
// but the local embedding model, so it costs nothing. SYNTHETIC FILLER: it shows rank and time, not the quality of a judgment.
//
//   docker compose up -d --wait db
//   bun scripts/probe-retrieval-scale.ts --out <file> [--sizes 0,500,2000]
//
// Two queries per case: the Seed in its own words, as the first search of the Investigator does it, and the first intermediate
// in its own words. The second is an ORACLE: the label names the intermediate, which no run knows. It bounds what one more
// deterministic hop could reach, and is no result of a method.
import { parseArgs } from "node:util"
import { ActorKind, BeliefKind, Confidence, MutationStatus, MutationType, type PreparedSource } from "@beliefloop/contracts"
import { CorpusIndex, loadCorpus, loadLabels, loadScenarios } from "../evals/investigator/evaluation"
import { compose } from "../src/composition"
import { createEmptyDatabase } from "../tests/integration/support"
import { checkout } from "./checkout"
import { configOf } from "./eval-investigator-units"
import { commitCorpus, type Corpus, indexCorpus, reduceCorpus } from "./joint-corpus"

const { values } = parseArgs({ options: { out: { type: "string" }, sizes: { type: "string", default: "0,500,2000" } } })
if (!values.out) throw new Error("--out <file> is required")
const LIMIT = 50
const PER_COMMIT = 100
const TIMED = 20

const [corpus, labels, scenarios] = [await loadCorpus(3), await loadLabels(3), await loadScenarios(3)]
const paths = scenarios.filter(({ id }) => id.startsWith("path-"))
// Every capture of the paths in one collection, so that the changes of the other cases are distractors too.
const wanted = new Set(paths.flatMap(({ known, incoming, background }) => [...known, ...incoming, ...background]))
const own = reduceCorpus(corpus as Corpus, corpus.captures.map(({ fixture }) => fixture).filter(fixture => !wanted.has(fixture)))
const textOf = ({ subject, aspect, claim }: { subject: string; aspect: string; claim: string }) => `${subject}. ${aspect}. ${claim}`

// Filler about the same invented railway, with the vocabulary of the cases, so that it competes with them. Each part comes
// from the position alone, so every run has the same.
const THINGS = ["The seat map", "The ticket printer", "The platform display", "The crew planner", "The parcel service", "The refund desk", "The lift monitor", "The timetable feed", "The parking app", "The lounge door", "The luggage scan", "The fare calculator"]
const PLACES = ["Ostre", "Vestre", "Nordby", "Sundvik", "Halland", "Myra", "Fjell"]
const ASPECTS = ["timeout", "retention", "gateway profile", "columns read", "opening time", "validity", "owner", "order of steps", "sound", "language"]
const FACTS = ["waits at most {n} seconds for an answer", "keeps its records for {n} days", "calls the gateway with the profile p{n}", "reads the table archive_{n} every night", "is closed after {n} minutes", "applies until {n} March 2027", "belongs to team {n}", "sends export K{n} to a partner", "closes its doors {n} seconds before departure", "names every zone in {n} languages"]
function filler(position: number) {
  const [thing, place] = [THINGS[position % THINGS.length]!, PLACES[Math.floor(position / THINGS.length) % PLACES.length]!]
  const at = (position * 7 + Math.floor(position / 84)) % FACTS.length
  const claim = `${thing} of ${place} ${FACTS[at]!.replace("{n}", String(3 + (position * 13) % 997))}.`
  return { subject: `${thing} of ${place}`, aspect: ASPECTS[at]!, claim, scope: `Synthetic filler ${position}.`, kind: BeliefKind.Observed, confidence: Confidence.High }
}

const { url, drop } = await createEmptyDatabase()
const app = await compose(configOf(url), { log: () => {} })
const results = []
try {
  const refs = await commitCorpus(app, own)
  const index = new CorpusIndex(corpus, refs)
  let added = 0
  for (const size of values.sizes.split(",").map(Number)) {
    const started = performance.now()
    while (added < size) {
      const drafts = Array.from({ length: Math.min(PER_COMMIT, size - added) }, (_, offset) => filler(added + offset))
      const bytes = new TextEncoder().encode(drafts.map(({ claim }) => claim).join("\n"))
      const id = `synthetic-filler-${added}`
      const source: PreparedSource = {
        source: { id, media_type: "text/plain", content_hash: `sha256:${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}`, captured_at: "2026-01-01T00:00:00.000Z", origin: { location: id }, coverage: "Synthetic." },
        bytes,
      }
      const actor = { actor: { kind: ActorKind.Provider, id: "retrieval-probe" } }
      const mutations = drafts.map((draft, line) => ({ type: MutationType.Create, draft: { ...draft, basis: { source_refs: [{ source_id: id, locator: `L${line + 1}` }], premise_refs: [], reason: "Synthetic." } } }))
      const committed = await app.core.commit({ operation_id: id, ...actor, causes: [], sources: [source], mutations }, actor)
      if (committed.status !== MutationStatus.Committed) throw new Error(`${id}: ${JSON.stringify(committed)}`)
      added += drafts.length
    }
    await indexCorpus(app)
    const indexMs = Math.round(performance.now() - started)

    const find = async (text: string) => (await app.memory.read.search({ text, limit: LIMIT }, { outsideRun: true })).hits.map(hit => index.nameOf(hit))
    const rankOf = (hits: string[], names: string[]) => {
      const position = hits.findIndex(name => names.includes(name))
      return position === -1 ? null : position + 1
    }
    const cases = []
    for (const { id } of paths) {
      const [expectation] = labels.expectationsOf(id)
      const { focal, evidence } = expectation!
      const link = evidence.find(({ role }) => role === "link")
      const fromSeed = await find(textOf(index.head(focal[0]!)))
      const fromLink = link ? await find(textOf(index.head(link.any[0]!))) : null
      cases.push({
        case: id, seed: focal[0]!,
        evidence: evidence.map(({ id, role, any }) => ({ id, role, rankFromSeed: rankOf(fromSeed, any), rankFromIntermediateOracle: fromLink && role !== "link" ? rankOf(fromLink, any) : null })),
      })
    }
    const query = textOf(index.head(paths[0] ? labels.expectationsOf(paths[0].id)[0]!.focal[0]! : ""))
    const times: number[] = []
    for (let run = 0; run < TIMED; run += 1) {
      const from = performance.now()
      await find(query)
      times.push(performance.now() - from)
    }
    times.sort((a, b) => a - b)
    const { length: beliefs } = (await app.core.snapshot()).beliefs
    results.push({ beliefs, syntheticBeliefs: size, commitAndIndexMs: indexMs, searchMs: { n: TIMED, median: Math.round(times[TIMED / 2]!), p95: Math.round(times[Math.ceil(TIMED * 0.95) - 1]!), max: Math.round(times.at(-1)!) }, cases })
    console.error(`${beliefs} Beliefs, median search ${Math.round(times[TIMED / 2]!)} ms`)
  }
} finally {
  await app.close()
  await drop()
}
const note = "Rank in the first 50 results of the default search, null if it is not among them. The filler is synthetic, so this shows rank and time only. A rank from the intermediate is an oracle, because the label names the intermediate."
await Bun.write(values.out, `${JSON.stringify({ note, code: await checkout(), limit: LIMIT, results }, null, 1)}\n`)

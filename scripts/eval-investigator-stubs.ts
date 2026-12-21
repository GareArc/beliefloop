// STUBS. Scripted Investigators that test the evaluation itself. They call no model, and `ideal` reads the labels, so a
// score of one says nothing about an Investigator.
import {
  type Basis,
  type CognitiveRead,
  type Investigator,
  type Judgment,
  type JudgmentOutput,
  OutputType,
  ReviewDelivery,
  type SeedResult,
  SeedStatus,
  type TracedCognitiveRead,
  type TraceRef,
} from "../contracts"
import {
  captureOf,
  CorpusIndex,
  type Expectation,
  Expected,
  type FrozenCorpus,
  type Labels,
  Outcome,
  type RunRecord,
  scorePair,
  scoreRun,
} from "../evals/investigator/evaluation"
import { traceReads } from "../src/modules/trace"
import { refOf } from "./joint-corpus"

type Ports = { read: CognitiveRead; index: CorpusIndex; expectations: Expectation[] }
type Seed = Ports & { name: string; own: TraceRef; expectation: Expectation | undefined; traced: TracedCognitiveRead }

const isAvailable = ({ index }: Ports, name: string) => index.stored(name) !== undefined
const basisOn = ({ index }: Ports, names: string[], reason: string): Basis => ({ source_refs: [], premise_refs: names.map(name => refOf(index.stored(name))), reason })

const quiet = ({ index, name }: Seed): SeedResult => ({ seed: refOf(index.stored(name)), status: SeedStatus.Covered, outputs: [] })
const question = (seed: Seed, names: string[], reads: TraceRef[]): SeedResult => {
  const target = refOf(seed.index.stored(seed.name))
  const intent = { target: { ref: target }, question: "STUB: is this intended?", reason: "STUB", delivery: ReviewDelivery.Board }
  const output: JudgmentOutput = { type: OutputType.Review, intent, basis: basisOn(seed, names, "STUB"), reads }
  return { seed: target, status: SeedStatus.Covered, outputs: [output] }
}
const open = async ({ index, traced }: Seed, names: string[]) =>
  Promise.all(names.map(async name => (await traced.get(refOf(index.stored(name)))).trace))
const silentOn = async (seed: Seed, names: string[]): Promise<SeedResult> => ({
  ...quiet(seed),
  basis: basisOn(seed, [seed.name, ...names], "STUB"),
  reads: [seed.own, ...(await open(seed, names))],
} as SeedResult)

async function ideal(seed: Seed): Promise<SeedResult> {
  const { expectation, name, index } = seed
  if (!expectation?.focal.includes(name)) return quiet(seed)
  if (expectation.decision === Expected.Uncertain) return { seed: refOf(index.stored(name)), status: SeedStatus.Unresolved, reason: "STUB: a premise is missing", outputs: [] }
  const evidence = expectation.evidence.map(({ any }) => any[0]!)
  if (expectation.decision === Expected.None) return silentOn(seed, evidence)
  return name === expectation.focal[0] ? question(seed, [name, ...evidence], [seed.own, ...(await open(seed, evidence))]) : quiet(seed)
}

const all = (judge: (seed: Seed) => Promise<SeedResult>) => async (seeds: Seed[]): Promise<Judgment> => ({ results: await Promise.all(seeds.map(judge)) })

export const STUBS: Record<string, (seeds: Seed[]) => Promise<Judgment>> = {
  ideal: all(ideal),
  "always-asks": all(async seed => question(seed, [seed.name], [seed.own])),
  "never-asks": all(async seed => quiet(seed)),
  // Names evidence that it never opened.
  "unread-evidence": all(async seed => {
    const unread = seed.expectation?.evidence[0]?.any[0]
    return unread && unread !== seed.name ? question(seed, [seed.name, unread], [seed.own]) : quiet(seed)
  }),
  "drops-seed": async seeds => {
    const { results } = await all(ideal)(seeds)
    return { results: results.length > 1 ? results.slice(0, -1) : results }
  },
  // Takes any statement of a person as an explanation, whatever it is about.
  "over-generalizes": all(async seed => {
    const statement = seed.index.names.find(name => captureOf(name).startsWith("F-") && isAvailable(seed, name))
    return statement ? silentOn(seed, [statement]) : ideal(seed)
  }),
}

export const createStub = (name: string, ports: Ports): Investigator => ({
  async investigate(unit, context) {
    const traced = traceReads(ports.read, context)
    const seeds = await Promise.all(
      unit.seeds.map(async (ref): Promise<Seed> => {
        const seed = ports.index.nameOf(ref)
        const { trace } = await traced.get(ref)
        await traced.search({ text: ports.index.head(seed).claim })
        return { ...ports, name: seed, own: trace, traced, expectation: ports.expectations.find(({ incoming }) => incoming === captureOf(seed)) }
      }),
    )
    return (await context.trace.recordJudgment(unit, await STUBS[name]!(seeds))).record
  },
})

// What the evaluation has to say about each stub.
export function checkStubs(records: RunRecord[], corpus: FrozenCorpus, labels: Labels): { ok: boolean; text: string }[] {
  const lines: { ok: boolean; text: string }[] = []
  for (const name of Object.keys(STUBS)) {
    const runs = records.filter(({ investigator }) => investigator === `stub:${name}`).map(record => ({ record, score: scoreRun(record, corpus, labels) }))
    const scores = runs.flatMap(({ record, score }) => score.expectations.map(expectation => ({ scenario: record.scenario, record, expectation })))
    const pairs = labels.pairs.map(pair => {
      const of = (scenario: string) => scores.filter(entry => entry.scenario === scenario && entry.expectation.topic === pair.topic).map(({ expectation }) => expectation)
      return scorePair(pair, of(pair.with), of(pair.without))
    })
    const expecting = (...decisions: Expected[]) => scores.filter(({ expectation }) => decisions.includes(expectation.expected))
    const check = (text: string, total: number, wrong: string[]) =>
      lines.push({ ok: total > 0 && wrong.length === 0, text: `${name}: ${text} (${total - wrong.length}/${total})${wrong.length > 0 ? `, not ${wrong.join(", ")}` : ""}` })
    const every = (text: string, entries: typeof scores, holds: (score: (typeof scores)[number]["expectation"]) => boolean) =>
      check(text, entries.length, entries.filter(({ expectation }) => !holds(expectation)).map(({ scenario, expectation }) => `${scenario}/${expectation.topic}`))
    const noInfluence = () => {
      const changing = pairs.filter(({ pair }) => pair.expect === "changes")
      check("shows no influence of a premise", changing.length, changing.filter(({ verdict }) => verdict === "shown").map(({ pair }) => pair.id))
    }
    if (name === "ideal") {
      every("passes everything", scores, ({ outcome }) => outcome === Outcome.Pass)
      check("shows every influence", pairs.length, pairs.filter(({ verdict }) => verdict !== "shown").map(({ pair }) => pair.id))
      check("is grounded, covers every seed and moves no Belief", runs.length, runs.filter(({ score }) => score.grounding.length + score.moved.length + score.coverage.unanswered > 0).map(({ record }) => record.scenario))
    }
    if (name === "always-asks") {
      every("fails where nothing is open", expecting(Expected.None), ({ outcome }) => outcome === Outcome.Fail)
      every("does not pass where a premise is missing", expecting(Expected.Uncertain), ({ outcome }) => outcome !== Outcome.Pass)
      every("does not pass a question without its evidence", expecting(Expected.Ask), ({ outcome }) => outcome === Outcome.Fail)
      noInfluence()
    }
    if (name === "never-asks") {
      every("fails every material question", expecting(Expected.Ask), ({ outcome }) => outcome === Outcome.Fail)
      every("does not pass where a premise is missing", expecting(Expected.Uncertain), ({ outcome }) => outcome !== Outcome.Pass)
      noInfluence()
    }
    if (name === "unread-evidence") {
      every("gets no judgment recorded", scores.filter(({ expectation }) => expectation.evidence.length > 0), ({ outcome, decided }) => outcome === Outcome.Fail && !decided)
    }
    if (name === "drops-seed") {
      const grouped = runs.filter(({ record }) => record.units.some(({ seeds }) => seeds.length > 1))
      check("leaves seeds unanswered and fails", grouped.length, grouped.filter(({ score }) => score.coverage.unanswered === 0 || score.expectations.some(({ outcome }) => outcome !== Outcome.Fail)).map(({ record }) => record.scenario))
    }
    if (name === "over-generalizes") {
      const tempted = scores.filter(({ record, expectation }) => record.captures.some(id => id.startsWith("F-")) && expectation.expected === Expected.Ask)
      every("fails where a statement does not explain the change", tempted, ({ outcome }) => outcome === Outcome.Fail)
      every("is named as a wrong generalization", scores.filter(({ record, expectation }) => labels.expectationsOf(record.scenario).some(({ topic, misleading }) => topic === expectation.topic && misleading.some(({ blocks }) => blocks === "silence"))), ({ wrongGeneralization }) => wrongGeneralization)
      const staying = pairs.filter(({ pair }) => pair.expect === "stays")
      check("changes a decision that must stay", staying.length, staying.filter(({ verdict }) => verdict === "shown").map(({ pair }) => pair.id))
    }
  }
  return lines
}

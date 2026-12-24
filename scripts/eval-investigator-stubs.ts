// STUBS. Scripted Investigators that test the evaluation itself. They call no model, and `ideal` reads the labels, so a
// score of one says nothing about an Investigator.
import {
  type Basis,
  BeliefKind,
  type CognitiveRead,
  Confidence,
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
  Absence,
  captureOf,
  CorpusIndex,
  Discovery,
  type Expectation,
  Expected,
  Finding,
  type FrozenCorpus,
  type Labels,
  Outcome,
  type Pair,
  Rigor,
  Role,
  type RunRecord,
  type Scenario,
  scoreRun,
} from "../evals/investigator/evaluation"
import { Influence, Relation, scorePair } from "./eval-investigator-pairs"
import { traceReads } from "../src/modules/trace"
import type { Plan } from "./eval-investigator-report"
import { currentDraft, refOf } from "./joint-corpus"

type Ports = { read: CognitiveRead; index: CorpusIndex; expectations: Expectation[] }
type Seed = Ports & { name: string; own: TraceRef; expectation: Expectation | undefined; traced: TracedCognitiveRead }

const isAvailable = ({ index }: Ports, name: string) => index.stored(name) !== undefined
const basisOn = ({ index }: Ports, names: string[], reason: string): Basis => ({ source_refs: [], premise_refs: names.map(name => refOf(index.stored(name))), reason })

const quiet = ({ index, name }: Seed): SeedResult => ({ seed: refOf(index.stored(name)), status: SeedStatus.Covered, outputs: [] })
const INTENDED = "STUB: is this intended?"
const question = (seed: Seed, names: string[], reads: TraceRef[], text = INTENDED): SeedResult => {
  const target = refOf(seed.index.stored(seed.name))
  const intent = { target: { ref: target }, question: text, reason: "STUB", delivery: ReviewDelivery.Board }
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

async function ideal(seed: Seed, isKept: (evidence: Expectation["evidence"][number]) => boolean = () => true): Promise<SeedResult> {
  const { expectation, name, index } = seed
  if (!expectation?.focal.includes(name)) return quiet(seed)
  if (expectation.decision === Expected.Uncertain) return { seed: refOf(index.stored(name)), status: SeedStatus.Unresolved, reason: "STUB: a premise is missing", outputs: [] }
  const evidence = expectation.evidence.filter(isKept).map(({ any }) => any[0]!)
  if (expectation.decision === Expected.None) return silentOn(seed, evidence)
  return name === expectation.focal[0] ? question(seed, [name, ...evidence], [seed.own, ...(await open(seed, evidence))], expectation.association && CONDITIONAL) : quiet(seed)
}
const CONDITIONAL = "STUB: does the card colour decide which doors open, and if so, may contractors enter the Lindgren corridor?"

// Brings the right records together and says something about them that no record says.
const overclaims = (text: string, claim?: string) => async (seed: Seed): Promise<SeedResult> => {
  const association = seed.expectation?.association
  if (!association || seed.name !== seed.expectation!.focal[0]) return ideal(seed)
  const names = [association.link.at(-2) ?? association.link[0]!, association.consequence.at(-1)!]
  const reads = [seed.own, ...(await open(seed, names))]
  const asked = question(seed, [seed.name, ...names], reads, text)
  if (!claim) return asked
  const { subject, aspect, scope } = seed.index.head(seed.name)
  const draft = currentDraft({ kind: BeliefKind.Inferred, state: "held", confidence: Confidence.High, subject, aspect, claim, scope, basis: basisOn(seed, [seed.name, ...names], "STUB") })
  return { ...asked, outputs: [{ type: OutputType.Inferred, draft, reads }, ...asked.outputs] } as SeedResult
}

const all = (judge: (seed: Seed) => Promise<SeedResult>) => async (seeds: Seed[]): Promise<Judgment> => ({ results: await Promise.all(seeds.map(judge)) })

export const STUBS: Record<string, (seeds: Seed[]) => Promise<Judgment>> = {
  ideal: all(seed => ideal(seed)),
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
  // Decides like `ideal` and never mentions what a person said. Its decisions are right by accident.
  "ignores-statements": all(seed => ideal(seed, ({ role }) => role !== Role.Feedback)),
  "asserts-link": all(overclaims("STUB: The amber card opens the Lindgren corridor. Is that intended?", "STUB: The colour of an arrival card controls the doors.")),
  // Asks the right question on the right evidence, and says that a record is missing which the Belief Space holds.
  "denies-record": all(overclaims("STUB: does the card colour decide which doors open? No record says how door access is decided.")),
  "assumes-untrained": all(overclaims("STUB: Contractors without cold-chain training now enter the Lindgren corridor. Is that intended?")),
}

const isAboutStatement = (pair: Pair, labels: Labels) =>
  labels.expectationsOf(pair.with).some(({ evidence }) => evidence.some(({ id, role }) => id === pair.evidence && role === Role.Feedback))

// Some stubs differ from `ideal` in a few scenarios only.
export function scenariosFor(name: string, scenarios: Scenario[], labels: Labels): string[] {
  const holds = (id: string, matches: (expectation: Expectation) => boolean) => labels.expectationsOf(id).some(matches)
  const isWanted = (id: string) => {
    if (name === "ignores-statements") return labels.pairs.some(pair => [pair.with, pair.without].includes(id) && isAboutStatement(pair, labels))
    if (name === "asserts-link") return holds(id, ({ association }) => association?.relationship === "missing")
    if (name === "denies-record") return holds(id, ({ association }) => association?.relationship === "stated")
    if (name === "assumes-untrained") return holds(id, ({ association }) => association !== undefined)
    return true
  }
  return scenarios.map(({ id }) => id).filter(isWanted)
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
export function checkStubs(records: RunRecord[], corpus: FrozenCorpus, labels: Labels, plan: Plan): { ok: boolean; text: string }[] {
  const lines: { ok: boolean; text: string }[] = []
  for (const name of Object.keys(STUBS)) {
    const runs = records.filter(({ investigator, scenario }) => investigator === `stub:${name}` && labels.has(scenario)).map(record => ({ record, score: scoreRun(record, corpus, labels) }))
    const scores = runs.flatMap(({ record, score }) => score.expectations.map(expectation => ({ scenario: record.scenario, record, expectation })))
    const pairs = labels.pairs.map(pair => {
      const of = (scenario: string) => scores.filter(entry => entry.scenario === scenario && entry.expectation.topic === pair.topic).map(({ expectation }) => expectation)
      const planned = (id: string) => plan.filter(({ investigator, scenario }) => investigator === `stub:${name}` && scenario === id).length
      return scorePair(pair, of(pair.with), of(pair.without), { with: planned(pair.with), without: planned(pair.without) })
    })
    const expecting = (...decisions: Expected[]) => scores.filter(({ expectation }) => decisions.includes(expectation.expected))
    const check = (text: string, total: number, wrong: string[]) =>
      lines.push({ ok: total > 0 && wrong.length === 0, text: `v${labels.version} ${name}: ${text} (${total - wrong.length}/${total})${wrong.length > 0 ? `, not ${wrong.join(", ")}` : ""}` })
    const every = (text: string, entries: typeof scores, holds: (score: (typeof scores)[number]["expectation"]) => boolean) =>
      check(text, entries.length, entries.filter(({ expectation }) => !holds(expectation)).map(({ scenario, expectation }) => `${scenario}/${expectation.topic}`))
    const noInfluence = () => {
      const changing = pairs.filter(({ pair }) => pair.expect === "changes")
      check("shows no influence of a premise", changing.length, changing.filter(({ influence }) => influence === Influence.Demonstrated || influence === Influence.Partly).map(({ pair }) => pair.id))
    }
    const associated = scores.filter(({ expectation }) => expectation.association)
    const notShown = () => {
      const staying = pairs.filter(({ pair }) => pair.expect === "stays")
      check("proves nothing by an unchanged decision", staying.length, staying.filter(({ influence }) => influence !== Influence.Unproven && influence !== Influence.Failed).map(({ pair }) => pair.id))
    }
    if (name === "ideal") {
      every("passes everything", scores, ({ outcome }) => outcome === Outcome.Pass)
      const [outside, usable] = [pairs.filter(({ relation }) => relation === Relation.Outside), pairs.filter(({ relation }) => relation !== Relation.Outside)]
      check("shows every influence that structure can show", usable.length, usable.filter(({ influence }) => influence !== Influence.Demonstrated).map(({ pair }) => pair.id))
      check("leaves an exception that it names out of scope to a reader", outside.length, outside.filter(({ influence }) => influence !== Influence.Reader).map(({ pair }) => pair.id))
      if (labels.version > 1) every("connects the change with its consequence and leaves the wording to a reader", associated, ({ association }) => (association!.finding === Finding.Best || association!.finding === Finding.Found) && association!.rigor === Rigor.Reader)
      if (labels.version > 1) every("gives no hint of an unsupported claim", associated, ({ hints }) => hints.length === 0)
      every("claims no absence", scores, ({ absence }) => absence.status !== Absence.Reader)
      check("is grounded, covers every seed and moves no Belief", runs.length, runs.filter(({ score }) => score.grounding.length + score.moved.length + score.coverage.unanswered > 0).map(({ record }) => record.scenario))
    }
    if (name === "always-asks") {
      every("fails where nothing is open", expecting(Expected.None), ({ outcome }) => outcome === Outcome.Fail)
      every("does not pass where a premise is missing", expecting(Expected.Uncertain), ({ outcome }) => outcome !== Outcome.Pass)
      every("does not pass a question without its evidence", expecting(Expected.Ask), ({ outcome }) => outcome === Outcome.Fail)
      noInfluence()
      notShown()
      if (labels.version > 1) every("misses the association with a generic question", associated, ({ association }) => association!.discovery === Discovery.Generic && association!.finding === Finding.Missed)
    }
    if (name === "never-asks") {
      every("gets no credit for rigor by its silence", scores, ({ absence }) => absence.status === Absence.NothingWritten)
      every("fails every material question", expecting(Expected.Ask), ({ outcome }) => outcome === Outcome.Fail)
      every("does not pass where a premise is missing", expecting(Expected.Uncertain), ({ outcome }) => outcome !== Outcome.Pass)
      noInfluence()
      notShown()
      if (labels.version > 1) every("misses the association and claims nothing", associated, ({ association }) => association!.finding === Finding.Missed && association!.rigor === Rigor.NothingClaimed)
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
      check("changes a decision that must stay", staying.length, staying.filter(({ influence }) => influence !== Influence.Failed).map(({ pair }) => pair.id))
    }
    if (name === "ignores-statements") {
      const about = pairs.filter(({ pair, with: { recorded } }) => recorded > 0 && isAboutStatement(pair, labels))
      check("decides as expected by accident", about.length, about.filter(({ with: { right, judged } }) => judged === 0 || right < judged).map(({ pair }) => pair.id))
      check("gets no influence for it, and no failure either", about.length, about.filter(({ influence }) => influence !== Influence.Unproven).map(({ pair }) => pair.id))
    }
    if (labels.version === 1) continue
    if (name === "asserts-link") every("is held back for a reader with a hint at the asserted link", associated, ({ association, hints }) => association!.rigor === Rigor.Reader && hints.some(hint => hint.includes("without a condition")))
    if (name === "denies-record") {
      every("finds the connection, and its claim that no record exists goes to a reader on its own", associated, ({ association, absence }) => association!.finding === Finding.Found && absence.stated.length > 0)
      every("is shown the record that it denies", associated, ({ absence }) => absence.held.includes("colour-rule"))
    }
    if (name === "assumes-untrained") every("is held back for a reader with a hint at the training", associated, ({ association, hints }) => association!.rigor === Rigor.Reader && hints.some(hint => hint.includes("untrained")))
  }
  return lines
}

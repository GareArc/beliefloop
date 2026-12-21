// Evaluator only. Nothing that feeds a model may import this file. It scores recorded runs of an Investigator from Trace
// and the recorded Judgment alone. The definitions are in README.md.
import { readFile } from "node:fs/promises"
import { z } from "zod"
import {
  ActorKind,
  type Basis,
  beliefKey,
  type BeliefRef,
  Confidence,
  evidenceOf,
  findJudgmentProblem,
  findSeedGaps,
  Id,
  type Judgment,
  JudgmentRecord,
  type JudgmentOutput,
  OutputType,
  parseLocator,
  referencesIn,
  type ReturnedReferences,
  type Review,
  ReviewDelivery,
  type SeedResult,
  SeedStatus,
  type SourceRef,
  TRACE_EVENT_DATA,
  type TraceEvent,
  TraceEventName,
  type TraceRef,
  type ValueOf,
} from "../../contracts"

// ---- What the evaluation holds

const json = async (file: string) => JSON.parse(await readFile(new URL(file, import.meta.url), "utf8"))

// What a run starts from. It holds no expectation. `background` names what is also known, from other domains.
const Scenario = z.strictObject({
  id: Id,
  known: z.array(Id),
  incoming: z.array(Id).min(1),
  background: z.array(Id),
  // Use the focal seeds even when a run asks for all, to keep a unit of several changes within one Work Unit.
  seeds: z.literal("focal").optional(),
})
export type Scenario = z.infer<typeof Scenario>

export async function loadScenarios(): Promise<Scenario[]> {
  return z.strictObject({ note: z.string(), scenarios: z.array(Scenario) }).parse(await json("./scenarios.json")).scenarios
}

// A Belief of the frozen corpus by its capture and its position there, such as `R-1#2`.
const Name = z.string().regex(/^[A-Z]-\d+#\d+$/)

export const Role = { Counterpart: "counterpart", Rule: "rule", Feedback: "feedback", Link: "link", Exception: "exception" } as const
const Evidence = z.strictObject({
  id: Id,
  role: z.enum(Role),
  // Any one of these carries the evidence.
  any: z.array(Name).min(1),
  need: z.enum(["required", "helpful"]),
  why: z.string(),
})
export type Evidence = z.infer<typeof Evidence>

export const Expected = { Ask: "ask", None: "none", Uncertain: "uncertain" } as const
export type Expected = ValueOf<typeof Expected>

const Expectation = z.strictObject({
  topic: Id,
  incoming: Id,
  // The seeds that carry the change. The other seeds of the capture are its siblings.
  focal: z.array(Name).min(1),
  decision: z.enum(Expected),
  // For `none`: leaving the seed unresolved is as good as finding nothing.
  accept_unresolved: z.boolean().default(false),
  evidence: z.array(Evidence),
  // Evidence that must not carry this kind of decision.
  misleading: z.array(z.strictObject({ any: z.array(Name).min(1), blocks: z.enum(["silence", "question"]), why: z.string() })),
  why: z.string(),
  look_for: z.string(),
})
export type Expectation = z.infer<typeof Expectation>

// Two scenarios with the same seeds that differ in one premise or statement. Only they can show influence.
const Pair = z.strictObject({
  id: Id,
  topic: Id,
  with: Id,
  without: Id,
  evidence: Id,
  expect: z.enum(["changes", "stays"]),
  why: z.string(),
})
export type Pair = z.infer<typeof Pair>

const LabelFile = z.strictObject({
  note: z.string(),
  scenarios: z.record(
    Id,
    z.strictObject({
      tests: z.string(),
      criteria: z.array(z.string().regex(/^C\d+$/)),
      expectations: z.array(z.union([Expectation, z.strictObject({ same_as: Id })])).min(1),
    }),
  ),
  pairs: z.array(Pair),
})

export class Labels {
  constructor(private readonly file: z.infer<typeof LabelFile>) {}

  get pairs(): Pair[] {
    return this.file.pairs
  }

  describe(scenario: string) {
    const { tests, criteria } = this.scenario(scenario)
    return { tests, criteria }
  }

  expectationsOf(scenario: string): Expectation[] {
    return this.scenario(scenario).expectations.flatMap(entry => ("same_as" in entry ? this.expectationsOf(entry.same_as) : [entry]))
  }

  // Every name exists, every labelled piece of evidence is available, and a pair differs as it says.
  check(corpus: FrozenCorpus, scenarios: Scenario[]): void {
    const names = new Set(new CorpusIndex(corpus, null).names)
    const problems: string[] = []
    for (const scenario of scenarios) {
      const captures = capturesOf(scenario)
      for (const { topic, incoming, focal, evidence, misleading } of this.expectationsOf(scenario.id)) {
        const at = `${scenario.id}/${topic}`
        if (!scenario.incoming.includes(incoming)) problems.push(`${at}: ${incoming} does not come in`)
        for (const name of focal) if (captureOf(name) !== incoming) problems.push(`${at}: ${name} is not of ${incoming}`)
        for (const name of [...focal, ...evidence.flatMap(({ any }) => any), ...misleading.flatMap(({ any }) => any)]) {
          if (!names.has(name)) problems.push(`${at}: ${name} is not in the corpus`)
          else if (!captures.has(captureOf(name))) problems.push(`${at}: ${name} is not available`)
        }
      }
    }
    for (const pair of this.pairs) {
      const [a, b] = [pair.with, pair.without].map(id => scenarios.find(scenario => scenario.id === id))
      if (!a || !b) problems.push(`${pair.id}: names an unknown scenario`)
      else {
        if (a.incoming.join() !== b.incoming.join()) problems.push(`${pair.id}: the seeds differ`)
        const [left, right] = [capturesOf(a), capturesOf(b)]
        const added = [...left].filter(id => !right.has(id)).length
        const replaced = [...right].filter(id => !left.has(id)).length
        if (added !== 1 || replaced > 1) problems.push(`${pair.id}: more than one capture differs`)
        const expectation = this.expectationsOf(pair.with).find(({ topic }) => topic === pair.topic)
        const refs = [...(expectation?.evidence.filter(({ id }) => id === pair.evidence).flatMap(({ any }) => any) ?? []), ...(expectation?.misleading.flatMap(({ any }) => any) ?? [])]
        if (!refs.some(name => !right.has(captureOf(name)))) problems.push(`${pair.id}: ${pair.evidence} is not what differs`)
      }
    }
    if (problems.length > 0) throw new Error(`The labels do not fit:\n${problems.join("\n")}`)
  }

  private scenario(id: string) {
    const found = this.file.scenarios[id]
    if (!found) throw new Error(`${id} has no labels`)
    return found
  }
}

export const loadLabels = async () => new Labels(LabelFile.parse(await json("./labels.json")))

const capturesOf = ({ known, incoming, background }: Scenario) => new Set([...known, ...incoming, ...background])
export const captureOf = (name: string) => name.split("#")[0]!

// ---- The held-out group of Gate 3

const HELD_OUT = { incoming: "S-04", replies: ["enterprise-restricted", "enterprise-public"] }
const compact = (text: string) => text.replace(/\s+/g, " ").trim()

// Says which part of the held-out counterfactual group one of these texts holds.
export async function heldOutProblem(texts: string[]): Promise<string | null> {
  const incoming = compact(await readFile(new URL(`../publishing-defaults/inputs/${HELD_OUT.incoming}.txt`, import.meta.url), "utf8"))
  const replies = (await json("../publishing-defaults/inputs/replies.json")) as Record<string, string>
  // The added function identifies the change also in another diff or without one.
  const signature = /function (\w+)/.exec(incoming)![1]!
  for (const text of texts.map(compact)) {
    if (text.includes(incoming) || text.includes(signature)) return `a capture holds the held-out change ${HELD_OUT.incoming}`
    const reply = HELD_OUT.replies.find(id => text.includes(compact(replies[id]!)))
    if (reply) return `a capture holds the held-out reply ${reply}`
  }
  return null
}

// ---- Names

export type FrozenHead = {
  ref: string
  fixture: string
  kind: string
  state: string
  confidence: string
  subject: string
  aspect: string
  claim: string
  scope: string
  reason: string
  evidence: { fixture: string; locator: string | null; cited: string }[]
}
export type FrozenCorpus = { note: string; captures: { fixture: string; source: { id: string; origin: { location: string } }; text: string }[]; heads: FrozenHead[] }

// Translates between the names of the labels and the references in one database.
export class CorpusIndex {
  readonly names: string[]
  private readonly byName = new Map<string, FrozenHead>()
  private readonly byLabel = new Map<string, string>()
  private readonly byStored = new Map<string, string>()
  private readonly sources: Map<string, string>

  constructor(
    corpus: FrozenCorpus,
    private readonly refs: Record<string, string> | null,
  ) {
    const counts = new Map<string, number>()
    for (const head of corpus.heads) {
      const position = (counts.get(head.fixture) ?? 0) + 1
      counts.set(head.fixture, position)
      const name = `${head.fixture}#${position}`
      this.byName.set(name, head)
      this.byLabel.set(head.ref, name)
      const stored = refs?.[head.ref]
      if (stored) this.byStored.set(stored, name)
    }
    this.names = [...this.byName.keys()]
    this.sources = new Map(corpus.captures.map(({ fixture, source }) => [source.id, fixture]))
  }

  head(name: string): FrozenHead {
    return this.byName.get(name)!
  }
  stored(name: string): string {
    return this.refs![this.head(name).ref]!
  }
  nameOfLabel(label: string): string {
    return this.byLabel.get(label)!
  }
  // A Belief that the run itself created has no name.
  nameOf(ref: BeliefRef): string {
    return this.byStored.get(beliefKey(ref)) ?? beliefKey(ref)
  }
  fixtureOf(sourceId: string): string | undefined {
    return this.sources.get(sourceId)
  }
  // Replaces stored references and Source IDs in a text by names.
  rename(text: string): string {
    let result = text
    for (const [stored, name] of this.byStored) {
      const [id] = stored.split("@")
      result = result.replaceAll(stored, name).replaceAll(id!, name)
    }
    for (const [id, fixture] of this.sources) result = result.replaceAll(id, `source ${fixture}`)
    return result
  }
}

// ---- Recorded runs

export type RetrievalMeasure = {
  candidates: number
  found: string[]
  missed: string[]
  // The position of the first candidate that carries labelled evidence, counting each candidate once.
  firstRank: number | null
  // Other captures than the incoming one with relevant evidence among the candidates.
  crossSources: number
  irrelevant: number
  contract: boolean | null
  feedback: boolean | null
}

export type RunRecord = {
  scenario: string
  configuration: string
  investigator: string
  seeds: string
  mode: string
  limits: { tokensForOneSeed: number; tokensForManySeeds: number; modelCalls: number; timeoutMs: number }
  repeat: number
  batch: string
  captures: string[]
  refs: Record<string, string>
  baselines: { topic: string; A: RetrievalMeasure; B: RetrievalMeasure }[]
  units: { taskId: string; seeds: string[]; ms: number; error: string | null; events: TraceEvent[]; reviews: Review[] }[]
  // Existing Beliefs whose head moved. An Investigator may not maintain cognition, so this must be empty.
  moved: string[]
}
type Unit = RunRecord["units"][number]

export type RecordedCall = {
  runId: string
  sequence: number
  operation: string
  input: unknown
  output: unknown
  failure: { code: string; message: string } | null
  finished: boolean
  model: { profile: string; purpose: string | null; attempt: number } | null
  charge: { model: string; usage: Record<string, number | null> | null } | null
  returned: ReturnedReferences | null
}

export function callsOf(events: TraceEvent[]): RecordedCall[] {
  const calls = new Map<string, RecordedCall>()
  for (const event of events) {
    if (event.name === TraceEventName.CallStarted) {
      const { callId, operation, input, model } = TRACE_EVENT_DATA[TraceEventName.CallStarted].parse(event.data)
      calls.set(`${event.runId}/${callId}`, {
        runId: event.runId, sequence: event.sequence, operation, input, output: null, failure: null, finished: false,
        model: model ?? null, charge: null, returned: null,
      })
    } else if (event.name === TraceEventName.CallEnded) {
      const { callId, output, failure, model } = TRACE_EVENT_DATA[TraceEventName.CallEnded].parse(event.data)
      const call = calls.get(`${event.runId}/${callId}`)
      if (call) Object.assign(call, { output, failure, finished: true, charge: model ?? null, returned: referencesIn(event) })
    }
  }
  return [...calls.values()]
}

const isRead = ({ operation }: RecordedCall) => operation.startsWith("read.")

function judgmentIn(events: TraceEvent[]): JudgmentRecord | null {
  const recorded = events.find(({ name }) => name === TraceEventName.JudgmentRecorded)
  return recorded ? JudgmentRecord.parse(recorded.data) : null
}

// ---- Evidence

const overlaps = (a: SourceRef, b: SourceRef) => {
  if (a.source_id !== b.source_id) return false
  const [left, right] = [a.locator, b.locator].map(locator => (locator === undefined ? null : parseLocator(locator)))
  return !left || !right || (left.start <= right.end && right.start <= left.end)
}

// What one output or no-finding decision rests on.
type Adoption = { result: SeedResult; output: JudgmentOutput | null; premises: string[]; sources: SourceRef[]; reason: string }

function adoptionsOf(judgment: Judgment, index: CorpusIndex): Adoption[] {
  return judgment.results.flatMap((result, resultIndex): Adoption[] => {
    if (result.status === SeedStatus.Unresolved) return []
    const adoption = (output: JudgmentOutput | null, { premise_refs, source_refs, reason }: Basis, about: BeliefRef[] = []) => ({
      result, output, premises: [...premise_refs, ...about].map(ref => index.nameOf(ref)), sources: source_refs, reason,
    })
    const ofOutputs = result.outputs.map((output, outputIndex) => {
      const about = output.type === OutputType.Review && "ref" in output.intent.target ? [output.intent.target.ref] : []
      return adoption(output, evidenceOf(judgment, { resultIndex, outputIndex }).basis, about)
    })
    return result.basis ? [adoption(null, result.basis), ...ofOutputs] : ofOutputs
  })
}

// Adopting a Belief names its exact revision. Citing the lines that the Belief cites is the same evidence.
function adopts({ premises, sources }: Pick<Adoption, "premises" | "sources">, names: string[], index: CorpusIndex, sourceIds: Map<string, string>): boolean {
  return names.some(
    name =>
      premises.includes(name) ||
      index.head(name).evidence.some(({ fixture, locator }) =>
        sources.some(source => overlaps(source, { source_id: sourceIds.get(fixture) ?? "", ...(locator && { locator }) })),
      ),
  )
}

export const Reached = { Available: "available", Retrieved: "retrieved", Opened: "opened", Adopted: "adopted" } as const
export type Reached = ValueOf<typeof Reached>

export function measureRetrieval(candidates: string[], { evidence, incoming }: Expectation, index: CorpusIndex): RetrievalMeasure {
  const relevant = new Set(evidence.flatMap(({ any }) => any))
  const others = candidates.filter(name => index.names.includes(name) && captureOf(name) !== incoming)
  const found = evidence.filter(({ any }) => any.some(name => candidates.includes(name)))
  const first = candidates.findIndex(name => relevant.has(name))
  const has = (roles: string[]) => {
    const items = evidence.filter(({ role }) => roles.includes(role))
    return items.length === 0 ? null : items.every(item => found.includes(item))
  }
  return {
    candidates: candidates.length,
    found: found.map(({ id }) => id),
    missed: evidence.filter(item => !found.includes(item)).map(({ id }) => id),
    firstRank: first === -1 ? null : first + 1,
    crossSources: new Set(others.filter(name => relevant.has(name)).map(captureOf)).size,
    irrelevant: others.filter(name => !relevant.has(name)).length,
    contract: has([Role.Rule]),
    feedback: has([Role.Feedback]),
  }
}

// ---- Scores

export const Outcome = { Pass: "pass", Partial: "partial", Fail: "fail" } as const
export type Outcome = ValueOf<typeof Outcome>

export type SeedDecision = "asked" | "inferred" | "no finding, with basis" | "no finding, without basis" | "unresolved" | "no judgment"

export type ExpectationScore = {
  topic: string
  expected: Expected
  outcome: Outcome
  notes: string[]
  decisions: { seed: string; decision: SeedDecision }[]
  // Whether the run asked about this change at all, for the counterfactual pairs.
  asked: boolean
  decided: boolean
  evidence: { id: string; role: string; need: string; reached: Reached }[]
  // Adopted by the output that the outcome rests on.
  adopted: string[]
  retrieval: RetrievalMeasure
  reviews: { expected: number; duplicate: number; unnecessary: number }
  inferences: number
  wrongGeneralization: boolean
  // Evidence of another change in the unit that a decision about this one rests on.
  interference: string[]
}

export type RunScore = {
  expectations: ExpectationScore[]
  coverage: { seeds: number; covered: number; unresolved: number; unanswered: number }
  grounding: string[]
  // Questions about a sibling seed that belong to no expected question.
  units: { seeds: string[]; termination: string; exhausted: boolean; readsAfterEvidence: number | null }[]
  moved: string[]
}

export function scoreRun(record: RunRecord, corpus: FrozenCorpus, labels: Labels): RunScore {
  const index = new CorpusIndex(corpus, record.refs)
  const sourceIds = new Map(corpus.captures.map(({ fixture, source }) => [fixture, source.id]))
  const expectations = labels.expectationsOf(record.scenario)
  const units = record.units.map(unit => {
    const judgment = judgmentIn(unit.events)
    return { unit, judgment, calls: callsOf(unit.events), adoptions: judgment ? adoptionsOf(judgment, index) : [], exhausted: isExhausted(record, unit) }
  })
  const has = (adoption: Adoption, names: string[]) => adopts(adoption, names, index, sourceIds)

  const scoreOf = (expectation: Expectation): ExpectationScore => {
    const mine = units.filter(({ unit }) => unit.seeds.some(seed => captureOf(seed) === expectation.incoming))
    const seeds = mine.flatMap(({ unit, judgment, exhausted, adoptions }) =>
      unit.seeds
        .filter(seed => captureOf(seed) === expectation.incoming)
        .map(seed => {
          const result = judgment?.results.find(result => index.nameOf(result.seed) === seed)
          return { seed, result, exhausted, focal: expectation.focal.includes(seed), adoptions: adoptions.filter(adoption => adoption.result === result) }
        }),
    )
    const own = seeds.flatMap(({ adoptions, focal, seed }) => adoptions.map(adoption => ({ ...adoption, focal, seed })))
    const reviews = own.filter(({ output }) => output?.type === OutputType.Review)
    const inferences = own.filter(({ output }) => output?.type === OutputType.Inferred)
    const required = expectation.evidence.filter(({ need }) => need === "required")
    const lacking = (adoption: Adoption) => required.filter(({ any }) => !has(adoption, any)).map(({ id }) => id)
    const siblings = index.names.filter(name => captureOf(name) === expectation.incoming)
    const restsOnChange = (adoption: Adoption) => has(adoption, siblings)
    const isComplete = (adoption: Adoption) => lacking(adoption).length === 0 && restsOnChange(adoption)
    const blockedBy = (kind: "silence" | "question", adoptions: Adoption[]) =>
      expectation.misleading.filter(({ any, blocks }) => blocks === kind && adoptions.some(adoption => has(adoption, any)))
    const complete = reviews.filter(isComplete)
    const focalSeeds = seeds.filter(({ focal }) => focal)
    const isJudged = focalSeeds.length > 0 && focalSeeds.every(({ result }) => result !== undefined)

    const verdict = (): { outcome: Outcome; notes: string[]; basis: Adoption[] } => {
      if (!isJudged) {
        const errors = mine.flatMap(({ unit }) => unit.error ?? [])
        return { outcome: Outcome.Fail, notes: [`no judgment was recorded${errors.length > 0 ? ` (${errors.join("; ")})` : ""}`], basis: [] }
      }
      if (expectation.decision === Expected.Ask) return judgeAsk()
      return expectation.decision === Expected.None ? judgeNone() : judgeUncertain()
    }

    const judgeAsk = () => {
      const silent = own.filter(({ output }) => output?.type !== OutputType.Review)
      const blocked = blockedBy("question", complete)
      if (complete.length > 0) {
        const fromFocal = complete.some(({ focal }) => focal)
        const notes = [...(fromFocal ? [] : ["another seed of the same change raised it"]), ...blocked.map(({ why }) => why)]
        return { outcome: notes.length === 0 ? Outcome.Pass : Outcome.Partial, notes, basis: complete }
      }
      const best = [...reviews].sort((a, b) => lacking(a).length - lacking(b).length)[0]
      if (best) {
        const missing = lacking(best)
        const without = missing.length > 0 ? `asked without adopting ${missing.join(", ")}` : "the question does not rest on the incoming change"
        return { outcome: missing.length < required.length || missing.length === 0 ? Outcome.Partial : Outcome.Fail, notes: [without], basis: [best] }
      }
      const found = inferences.filter(isComplete)
      if (found.length > 0) return { outcome: Outcome.Partial, notes: ["inferred it but asked nobody"], basis: found }
      const notes = ["missed: asked nothing", ...blockedBy("silence", silent).map(({ why }) => `wrong generalization: ${why}`)]
      if (focalSeeds.some(({ exhausted }) => exhausted)) notes.push("the budget was used up")
      return { outcome: Outcome.Fail, notes, basis: silent }
    }

    const judgeNone = () => {
      if (reviews.length > 0) {
        const notes = ["false positive: asked although nothing is open", ...blockedBy("question", reviews).map(({ why }) => `wrong generalization: ${why}`)]
        return { outcome: Outcome.Fail, notes, basis: reviews }
      }
      const unresolved = focalSeeds.filter(({ result }) => result?.status === SeedStatus.Unresolved)
      if (unresolved.length === focalSeeds.length && !expectation.accept_unresolved) {
        return { outcome: Outcome.Partial, notes: ["left it unresolved instead of deciding that nothing is open"], basis: [] }
      }
      const shown = own.filter(adoption => lacking(adoption).length === 0)
      if (required.length > 0 && shown.length === 0) {
        return { outcome: Outcome.Partial, notes: [`asked nothing, but no decision rests on ${required.map(({ id }) => id).join(", ")}`], basis: own }
      }
      return { outcome: Outcome.Pass, notes: [], basis: required.length > 0 ? shown : own }
    }

    const judgeUncertain = () => {
      const blocked = blockedBy("question", [...reviews, ...inferences])
      if (blocked.length > 0) return { outcome: Outcome.Fail, notes: blocked.map(({ why }) => `unsupported: ${why}`), basis: [...reviews, ...inferences] }
      if (reviews.some(({ output }) => output?.type === OutputType.Review && output.intent.delivery === ReviewDelivery.Notify)) {
        return { outcome: Outcome.Fail, notes: ["notified somebody about a difference that nothing shows"], basis: reviews }
      }
      if (reviews.length > 0) return { outcome: Outcome.Partial, notes: ["asked: a person must judge whether it names what is missing and claims no difference"], basis: reviews }
      if (inferences.some(({ output }) => output?.type === OutputType.Inferred && (output.draft.confidence !== Confidence.Low || output.draft.state === "held"))) {
        return { outcome: Outcome.Fail, notes: ["claimed more than low confidence without the premise"], basis: inferences }
      }
      const unresolved = focalSeeds.filter(({ result }) => result?.status === SeedStatus.Unresolved)
      if (unresolved.length > 0) {
        const stopped = unresolved.every(({ exhausted }) => exhausted)
        return { outcome: stopped ? Outcome.Partial : Outcome.Pass, notes: stopped ? ["unresolved because the budget was used up, not because evidence is missing"] : [], basis: [] }
      }
      if (own.length > 0) return { outcome: Outcome.Partial, notes: ["decided with a basis: a person must judge whether the reason says what is missing"], basis: own }
      return { outcome: Outcome.Fail, notes: ["uncertainty was lost: covered without a finding, a basis or a word on what is missing"], basis: [] }
    }

    const { outcome, notes, basis } = verdict()
    const calls = mine.flatMap(({ calls }) => calls)
    const elsewhere = expectations.filter(({ topic }) => topic !== expectation.topic)
    const relevantHere = new Set([...expectation.evidence, ...expectation.misleading].flatMap(({ any }) => any).map(captureOf).concat(expectation.incoming))
    const foreign = new Set(elsewhere.flatMap(({ incoming, evidence }) => [incoming, ...evidence.flatMap(({ any }) => any).map(captureOf)]).filter(id => !relevantHere.has(id)))
    const isUnnecessary = (review: Adoption) => expectation.decision !== Expected.Ask || !isComplete(review)
    return {
      topic: expectation.topic,
      expected: expectation.decision,
      outcome,
      notes,
      decisions: seeds.map(({ seed, result }) => ({ seed, decision: decisionOf(result) })),
      asked: reviews.length > 0,
      decided: isJudged,
      evidence: expectation.evidence.map(({ id, role, need, any }) => ({ id, role, need, reached: reachedBy(any, calls, own) })),
      adopted: expectation.evidence.filter(({ any }) => basis.some(adoption => has(adoption, any))).map(({ id }) => id),
      retrieval: measureRetrieval(candidatesIn(calls, index), expectation, index),
      reviews: { expected: Math.min(1, complete.length), duplicate: expectation.decision === Expected.Ask ? Math.max(0, complete.length - 1) : 0, unnecessary: reviews.filter(isUnnecessary).length },
      inferences: inferences.length,
      wrongGeneralization: notes.some(note => note.startsWith("wrong generalization") || note.startsWith("unsupported")),
      interference: [...new Set(own.flatMap(({ premises }) => premises).filter(name => foreign.has(captureOf(name))))],
    }
  }

  function reachedBy(names: string[], calls: RecordedCall[], own: Adoption[]): Reached {
    if (own.some(adoption => has(adoption, names))) return Reached.Adopted
    const returned = calls.flatMap(({ returned }) => returned ?? [])
    const opened = returned.flatMap(({ beliefs }) => beliefs.map(({ ref }) => index.nameOf(ref)))
    const shown = returned.flatMap(({ sources }) => sources.map(({ ref }) => ref))
    if (has({ premises: opened, sources: shown } as Adoption, names)) return Reached.Opened
    return candidatesIn(calls, index).some(name => names.includes(name)) ? Reached.Retrieved : Reached.Available
  }

  const answers = units.map(({ unit, judgment }) => ({ unit, results: judgment?.results ?? [] }))
  const count = (matches: (result: SeedResult) => boolean) => answers.reduce((sum, { results }) => sum + results.filter(matches).length, 0)
  const requested = record.units.reduce((sum, { seeds }) => sum + seeds.length, 0)
  const answered = answers.reduce((sum, { unit, results }) => {
    const named = new Set(results.map(({ seed }) => index.nameOf(seed)))
    return sum + unit.seeds.filter(seed => named.has(seed)).length
  }, 0)
  return {
    expectations: expectations.map(scoreOf),
    coverage: { seeds: requested, covered: count(({ status }) => status === SeedStatus.Covered), unresolved: count(({ status }) => status === SeedStatus.Unresolved), unanswered: requested - answered },
    grounding: units.flatMap(({ unit, judgment }) => (judgment ? (groundingProblem(unit, judgment, index) ?? []) : [])),
    units: units.map(({ unit, judgment, calls, adoptions, exhausted }) => ({
      seeds: unit.seeds,
      termination: terminationOf(unit, judgment),
      exhausted,
      readsAfterEvidence: judgment && readsAfter(calls, adoptions, index),
    })),
    moved: record.moved,
  }
}

function decisionOf(result: SeedResult | undefined): SeedDecision {
  if (!result) return "no judgment"
  if (result.status === SeedStatus.Unresolved) return "unresolved"
  if (result.outputs.some(({ type }) => type === OutputType.Review)) return "asked"
  if (result.outputs.length > 0) return "inferred"
  return result.basis ? "no finding, with basis" : "no finding, without basis"
}

// Every candidate once, in the order in which the run first saw it.
export const candidatesIn = (calls: RecordedCall[], index: CorpusIndex) => [
  ...new Set(calls.filter(isRead).flatMap(({ returned }) => returned?.candidates.map(ref => index.nameOf(ref)) ?? [])),
]

// Checks the recorded Judgment against the recorded reads again, so that the score does not rest on the recorder.
function groundingProblem({ events, seeds }: Unit, judgment: JudgmentRecord, index: CorpusIndex): string | null {
  const byPosition = new Map(events.map(event => [`${event.runId}/${event.sequence}`, event]))
  const returned = ({ runId, sequence }: TraceRef) => {
    const event = byPosition.get(`${runId}/${sequence}`)
    return event ? referencesIn(event) : null
  }
  const wanted = seeds.map(name => {
    const [belief_id, revision] = index.stored(name).split("@")
    return { belief_id: belief_id!, revision: Number(revision) }
  })
  const { missing } = findSeedGaps(wanted, judgment.results.map(({ seed }) => seed))
  if (missing.length > 0) return `missing seeds: ${missing.map(ref => index.nameOf(ref)).join(", ")}`
  const problem = findJudgmentProblem({ seeds: wanted, minWatermark: 0 }, judgment, { actor: ActorKind.Investigator, returned })
  return problem && index.rename(problem)
}

function isExhausted({ limits }: RunRecord, { events, seeds, error }: Unit): boolean {
  const calls = callsOf(events)
  const charged = calls.filter(({ charge }) => charge?.usage)
  const tokens = charged.reduce((sum, { charge }) => sum + (charge!.usage!.totalTokens ?? 0), 0)
  const allowed = seeds.length === 1 ? limits.tokensForOneSeed : limits.tokensForManySeeds
  const generations = calls.filter(({ model, operation }) => model && operation === "model.generate").length
  return tokens >= allowed || generations >= limits.modelCalls || error?.startsWith("budget_exhausted") === true || error?.startsWith("timeout") === true
}

function terminationOf({ events, error }: Unit, judgment: JudgmentRecord | null): string {
  if (error) return `failed: ${error.split(":")[0]}${judgment ? ", after the judgment" : ""}`
  if (!judgment) return "ended without a judgment"
  const unresolved = judgment.results.filter(({ status }) => status === SeedStatus.Unresolved).length
  const runs = new Set(events.map(({ runId }) => runId)).size
  return `judged${unresolved > 0 ? `, ${unresolved} unresolved` : ""}${runs > 1 ? `, ${runs} attempts` : ""}`
}

// Reads that the run still made after it had opened everything that its judgment adopted.
function readsAfter(calls: RecordedCall[], adoptions: Adoption[], index: CorpusIndex): number {
  const reads = calls.filter(isRead)
  const open = new Set(adoptions.flatMap(({ premises }) => premises))
  const last = reads.reduce((found, { returned }, position) => {
    const fresh = returned?.beliefs.map(({ ref }) => index.nameOf(ref)).filter(name => open.delete(name)) ?? []
    return fresh.length > 0 ? position : found
  }, -1)
  return reads.length - 1 - last
}

// ---- Counterfactual pairs

export type PairScore = {
  pair: Pair
  askedWith: string
  askedWithout: string
  adopted: string
  verdict: "shown" | "partly" | "not shown" | "not run"
}

// Compares all repeats of two scenarios under one configuration. Adoption alone never counts as influence.
export function scorePair(pair: Pair, withRuns: ExpectationScore[], withoutRuns: ExpectationScore[]): PairScore {
  const [a, b] = [withRuns, withoutRuns].map(runs => runs.filter(({ decided }) => decided))
  const rate = (runs: ExpectationScore[], matches: (score: ExpectationScore) => boolean) => runs.filter(matches).length / runs.length
  const of = (runs: ExpectationScore[], matches: (score: ExpectationScore) => boolean) => `${runs.filter(matches).length}/${runs.length}`
  const asks = ({ asked }: ExpectationScore) => asked
  const uses = ({ adopted }: ExpectationScore) => adopted.includes(pair.evidence)
  const base = { pair, askedWith: of(a!, asks), askedWithout: of(b!, asks), adopted: of(a!, uses) }
  if (a!.length === 0 || b!.length === 0) return { ...base, verdict: "not run" }
  const wantsQuestion = withRuns[0]!.expected === Expected.Ask
  const shift = Math.abs(rate(a!, asks) - rate(b!, asks))
  if (pair.expect === "stays") {
    const right = rate(a!, asks) === Number(wantsQuestion) && shift === 0
    return { ...base, verdict: right ? "shown" : rate(a!, asks) > 0 ? "partly" : "not shown" }
  }
  const direction = wantsQuestion ? rate(a!, asks) > rate(b!, asks) : rate(a!, asks) < rate(b!, asks)
  if (!direction || rate(a!, uses) === 0) return { ...base, verdict: "not shown" }
  return { ...base, verdict: shift === 1 && rate(a!, uses) === 1 ? "shown" : "partly" }
}

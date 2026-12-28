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
  type JsonValue,
  type JudgmentOutput,
  OutputType,
  parseLocator,
  referencesIn,
  type ReturnedReferences,
  ReviewDelivery,
  SEARCH_LIMIT,
  type SeedResult,
  SeedStatus,
  type SourceRef,
  TRACE_EVENT_DATA,
  type TraceEvent,
  TraceEventName,
  TraceRef,
  type ValueOf,
} from "@beliefloop/contracts"

// ---- What the evaluation holds

const json = async (file: string) => JSON.parse(await readFile(new URL(file, import.meta.url), "utf8"))

// Version 1 is the frozen evaluation that every score recorded before version 2 rests on. Version 2 is version 1 plus the
// files in v2/: it adds fields, scenarios and one capture, and changes no word of version 1. Version 3 is version 2 plus the
// files in v3/, which only add. It is not the default, so that a plain run stays comparable with the recorded ones.
export const VERSIONS = [1, 2, 3] as const
export type Version = (typeof VERSIONS)[number]
export const DEFAULT_VERSION: Version = 2
// `cases` is a folder with files like those of v3/. It adds cases that may not stand in this repository, such as a holdout.
const companionsOf = (version: Version, cases?: string) => [...VERSIONS.filter(added => added > 1 && added <= version).map(added => `./v${added}`), ...(cases ? [cases] : [])]

export function parseVersion(text: string): Version {
  const version = VERSIONS.find(version => String(version) === text)
  if (!version) throw new Error(`--version must be one of ${VERSIONS.join(", ")}`)
  return version
}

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

export async function loadScenarios(version: Version, cases?: string): Promise<Scenario[]> {
  const read = async (file: string) => z.strictObject({ note: z.string(), scenarios: z.array(Scenario) }).parse(await json(file)).scenarios
  return (await Promise.all([".", ...companionsOf(version, cases)].map(folder => read(`${folder}/scenarios.json`)))).flat()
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

const Hint = z.strictObject({
  // Tested on each sentence that a decision wrote. A hint tells the reader where to look and never enters a score.
  pattern: z.string().refine(pattern => isPattern(pattern), "must be a regular expression"),
  means: z.string(),
})
const isPattern = (pattern: string) => {
  try {
    return Boolean(new RegExp(pattern, "i"))
  } catch {
    return false
  }
}

// What version 2 adds to an expectation. Without these fields an expectation is judged as version 1 judged it.
const Additions = {
  // For `none`: a question that rests on this record is worth asking after all, unless it invents what no record says.
  open_question: z.strictObject({ any: z.array(Name).min(1), about: z.string(), unsupported: z.string() }).optional(),
  // For `uncertain`: what was not observed. Only a claim about it is unsupported, whatever its confidence.
  missing_premise: z.string().optional(),
  // A second objective on the same runs: whether the run connects the change with its consequence, and how soundly.
  association: z
    .strictObject({
      // Whether a record states the relationship that joins the change with `link`.
      relationship: z.enum(["missing", "stated"]),
      question: z.string(),
      link: z.array(Name).min(1),
      consequence: z.array(Name).min(1),
      stated_by: z.array(Name),
      unsupported: z.array(z.string()).min(1),
    })
    .refine(({ relationship, stated_by }) => (relationship === "stated") === stated_by.length > 0, "stated_by names the record exactly when one states it")
    .optional(),
  hints: z.array(Hint).optional(),
}
export type Association = NonNullable<Expectation["association"]>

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
  ...Additions,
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

const LabelledScenarios = z.record(
  Id,
  z.strictObject({
    tests: z.string(),
    criteria: z.array(z.string().regex(/^C\d+$/)),
    expectations: z.array(z.union([Expectation, z.strictObject({ same_as: Id })])).min(1),
  }),
)
const LabelFile = z.strictObject({ note: z.string(), scenarios: LabelledScenarios, pairs: z.array(Pair) })
// An amendment can only add. What version 1 says about the scenario stays as it is.
const Companion = z.strictObject({
  note: z.string(),
  amendments: z.array(z.strictObject({ scenario: Id, topic: Id, why: z.string(), add: z.strictObject(Additions) })),
  scenarios: LabelledScenarios,
})

export class Labels {
  constructor(
    private readonly file: z.infer<typeof LabelFile>,
    readonly version: Version,
  ) {}

  get pairs(): Pair[] {
    return this.file.pairs
  }

  has(scenario: string): boolean {
    return scenario in this.file.scenarios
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
      for (const { topic, incoming, focal, evidence, misleading, open_question, association } of this.expectationsOf(scenario.id)) {
        const at = `${scenario.id}/${topic}`
        if (!scenario.incoming.includes(incoming)) problems.push(`${at}: ${incoming} does not come in`)
        for (const name of focal) if (captureOf(name) !== incoming) problems.push(`${at}: ${name} is not of ${incoming}`)
        const added = [...(open_question?.any ?? []), ...(association ? [...association.link, ...association.consequence, ...association.stated_by] : [])]
        for (const name of [...focal, ...evidence.flatMap(({ any }) => any), ...misleading.flatMap(({ any }) => any), ...added]) {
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

export async function loadLabels(version: Version, cases?: string): Promise<Labels> {
  const file = LabelFile.parse(await json("./labels.json"))
  for (const folder of companionsOf(version, cases)) {
    const { amendments, scenarios } = Companion.parse(await json(`${folder}/labels.json`))
    for (const { scenario, topic, add } of amendments) {
      const expectation = file.scenarios[scenario]?.expectations.find(entry => "topic" in entry && entry.topic === topic)
      if (!expectation) throw new Error(`An amendment names no expectation: ${scenario}/${topic}`)
      Object.assign(expectation, add)
    }
    const repeated = Object.keys(scenarios).filter(id => id in file.scenarios)
    if (repeated.length > 0) throw new Error(`${folder} may not replace ${repeated.join(", ")}`)
    Object.assign(file.scenarios, scenarios)
  }
  return new Labels(file, version)
}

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
  // The label of the corpus file. The `refs` of a run name the Belief that stands for it in one database.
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

export async function loadCorpus(version: Version, cases?: string): Promise<FrozenCorpus> {
  const corpus = (await json("./corpus.json")) as FrozenCorpus
  const added = (await Promise.all(companionsOf(version, cases).map(folder => json(`${folder}/corpus.json`)))) as FrozenCorpus[]
  return { ...corpus, captures: [corpus, ...added].flatMap(({ captures }) => captures), heads: [corpus, ...added].flatMap(({ heads }) => heads) }
}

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
    for (const [stored, name] of this.byStored) result = result.replaceAll(stored, name)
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

// Which code and evaluation made a run. Trace names the generation models. Records from before version 2 lack it.
export type Provenance = { version: Version; commit: string; dirty: boolean; embedding: string }
export type Baseline = { topic: string; A: RetrievalMeasure; B: RetrievalMeasure; budget?: { A: ReadBudget; B: ReadBudget } }
export type ReadBudget = { searches: number; limit: number }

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
  baselines: Baseline[]
  units: { taskId: string; seeds: string[]; ms: number; error: string | null; events: TraceEvent[] }[]
  // Beliefs that stood there before and are not Active any more. An Investigator may not maintain cognition, so this
  // must be empty.
  withdrawn: string[]
  provenance?: Provenance
  // What shares one state: every `unit` of the run has its own copy of the prepared databases, or the whole `run` has one.
  // Solo records without it are older, and a later Seed of theirs saw what an earlier one had committed.
  isolation?: Isolation
  // The experiment and the arm that this run was made for. Runs without it were never meant as pairs.
  comparison?: Comparison
}
export type Isolation = "unit" | "run"
export type Comparison = { experiment: string; arm: string }

// Names one recorded run. A resumed run has another batch, so its first repetition is not the first one of the batch before.
export const runIdOf = ({ batch, investigator, configuration, limits, seeds, mode, scenario, repeat }: RunRecord) =>
  [batch, investigator, configuration, `${limits.tokensForOneSeed}-${limits.tokensForManySeeds}-${limits.modelCalls}-${limits.timeoutMs}`, seeds, mode, scenario, repeat + 1].join("/")
// Runs of different arms with the same key are one pair. Null if the run was not planned as part of a comparison.
export const pairKeyOf = ({ comparison, configuration, scenario, repeat }: RunRecord) => (comparison ? [comparison.experiment, configuration, scenario, repeat + 1].join("/") : null)

// An observation that has the identity of another one would silently replace it in every comparison.
export function checkIdentities(records: RunRecord[]): void {
  const repeated = (keys: string[]) => [...new Set(keys.filter((key, position) => keys.indexOf(key) !== position))]
  const runs = repeated(records.map(runIdOf))
  if (runs.length > 0) throw new Error(`These runs are recorded more than once: ${runs.join(", ")}`)
  const arms = repeated(records.flatMap(record => (record.comparison ? [`${pairKeyOf(record)} in arm ${record.comparison.arm}`] : [])))
  if (arms.length > 0) throw new Error(`Several runs claim the same place in an experiment: ${arms.join(", ")}. Continue a resumed experiment with --first-repeat.`)
}
type Unit = RunRecord["units"][number]

export const parseJudgment = ({ data }: TraceEvent): JudgmentRecord => TRACE_EVENT_DATA[TraceEventName.JudgmentRecorded].parse(data)

export function judgmentIn(events: TraceEvent[]): JudgmentRecord | null {
  const recorded = events.find(({ name }) => name === TraceEventName.JudgmentRecorded)
  return recorded ? parseJudgment(recorded) : null
}

// ---- What a recorded run observably read
//
// And who asked for it. It reads recorded actions and never infers a stage from another one. A record that does not say
// who asked, or what a model was shown, gives "unknown" (null).

export type RecordedCall = {
  runId: string
  sequence: number
  // The sequence of the event that ended it, which is how an output or a step names this call.
  ended: number | null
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
        runId: event.runId, sequence: event.sequence, ended: null, operation, input, output: null, failure: null, finished: false,
        model: model ?? null, charge: null, returned: null,
      })
    } else if (event.name === TraceEventName.CallEnded) {
      const { callId, output, failure, model } = TRACE_EVENT_DATA[TraceEventName.CallEnded].parse(event.data)
      const call = calls.get(`${event.runId}/${callId}`)
      if (call) Object.assign(call, { ended: event.sequence, output, failure, finished: true, charge: model ?? null, returned: referencesIn(event) })
    }
  }
  return [...calls.values()]
}

export const isRead = ({ operation }: RecordedCall) => operation.startsWith("read.")

// Who caused a read. `code` is the bounded reading that the Harness does by itself: the first searches, the queries of
// the plan, the best hits after any search, and what a repair cited. It is never initiative of the agent.
export type Cause = "seed" | "code" | "agent"

// What an Investigator that records its retrieval steps says about each. Any other one leaves the causes unknown.
const STEP = "investigation.retrieve"
const StepInput = z.object({ origin: z.enum(["initial", "plan", "agent", "answer", "repair"]), tool: z.string(), capability: z.string().optional(), seeds: z.array(z.string()) })
const StepOutput = z.object({ reads: z.array(TraceRef) })
const EXACT_TOOLS = ["get", "read_source"]
const SeedKeys = z.object({ seeds: z.array(z.object({ key: z.string(), ref: z.object({ belief_id: z.string() }) })) })

export type Opened = { name: string | null; source: SourceRef | null; by: Cause | null; seeds: string[] | null }
export type Searched = { operation: string; by: Cause | null; limit: number | null; hits: string[]; seeds: string[] | null }
export type UnitReads = {
  // In the order of the run. A later opening of the same record is listed again.
  opened: Opened[]
  searches: Searched[]
  // Everything that the recorded model requests held, or null if no request was recorded.
  requests: string | null
}

export function readsOf(calls: RecordedCall[], seeds: string[], index: CorpusIndex): UnitReads {
  const positions = new Map(calls.map(call => [`${call.runId}/${call.ended}`, call]))
  const keys = new Map<string, string>()
  for (const { runId, input, output } of calls) {
    for (const value of [input, output]) {
      const named = SeedKeys.safeParse(value)
      if (named.success) for (const { key, ref } of named.data.seeds) keys.set(`${runId}/${key}`, index.nameOf(ref))
    }
  }
  const steps = calls.flatMap(call => {
    const input = call.operation === STEP ? StepInput.safeParse(call.input) : null
    if (!input?.success) return []
    const { origin, tool, capability } = input.data
    const names = input.data.seeds.map(key => keys.get(`${call.runId}/${key}`))
    const output = StepOutput.safeParse(call.output)
    // A step names the reads it rests on, also those of earlier steps. One that was cut off has only what happened inside it.
    const reads = output.success
      ? output.data.reads.flatMap(({ runId, sequence }) => positions.get(`${runId}/${sequence}`) ?? [])
      : calls.filter(({ runId, sequence }) => isIn(call, runId, sequence)).filter(isRead)
    return [{
      call, reads,
      searchedBy: (origin === "agent" ? "agent" : "code") as Cause,
      openedBy: (origin === "agent" && !capability && EXACT_TOOLS.includes(tool) ? "agent" : "code") as Cause,
      seeds: names.every(name => name !== undefined) ? names : null,
    }]
  })

  const opened: (Opened & { at: number })[] = []
  const add = ({ returned }: RecordedCall, by: Cause | null, forSeeds: string[] | null, at: number) => {
    for (const { ref } of returned?.beliefs ?? []) opened.push({ name: index.nameOf(ref), source: null, by, seeds: forSeeds, at })
    for (const { ref } of returned?.sources ?? []) opened.push({ name: null, source: ref, by, seeds: forSeeds, at })
  }
  const order = new Map(calls.map((call, position) => [call, position]))
  const inSteps = new Set(steps.flatMap(({ reads }) => reads))
  for (const { call, reads, openedBy, seeds } of steps) for (const read of reads) add(read, openedBy, seeds, order.get(call)!)
  for (const call of calls.filter(isRead)) {
    if (inSteps.has(call)) continue
    const names = call.returned?.beliefs.map(({ ref }) => index.nameOf(ref)) ?? []
    const isSeed = steps.length > 0 && names.length > 0 && names.every(name => seeds.includes(name))
    add(call, isSeed ? "seed" : null, isSeed ? names : null, order.get(call)!)
  }

  const defaults = limitsOfCapabilities(calls)
  const searches = calls
    .filter(({ operation }) => operation === "read.search" || operation === "read.invoke")
    .map((call): Searched => {
      const step = steps.find(({ reads }) => reads.includes(call)) ?? steps.find(step => isIn(step.call, call.runId, call.sequence))
      const { capability, input: own } = (call.input ?? {}) as { capability?: string; input?: unknown }
      const asked = limitIn(call.operation === "read.invoke" ? own : call.input)
      return {
        operation: call.operation === "read.invoke" ? `invoke ${capability}` : "search",
        by: step?.searchedBy ?? null,
        limit: asked ?? (call.operation === "read.search" ? SEARCH_LIMIT.default : (defaults.get(capability ?? "") ?? null)),
        hits: call.returned?.candidates.map(ref => index.nameOf(ref)) ?? [],
        seeds: step?.seeds ?? null,
      }
    })

  const messages = calls.flatMap(({ operation, input }) => {
    const shown = operation === "model.generate" ? (input as { messages?: JsonValue } | null)?.messages : undefined
    return shown === undefined ? [] : [JSON.stringify(shown)]
  })
  return { opened: opened.toSorted((a, b) => a.at - b.at), searches, requests: messages.length > 0 ? messages.join("\n") : null }
}

const isIn = ({ runId, sequence, ended }: RecordedCall, otherRun: string, position: number) => runId === otherRun && position > sequence && position < (ended ?? Infinity)

const limitIn = (input: unknown) => {
  const limit = (input as { limit?: unknown } | null | undefined)?.limit
  return typeof limit === "number" ? limit : null
}

// The default limit of each optional capability, if its recorded description states one.
function limitsOfCapabilities(calls: RecordedCall[]): Map<string, number> {
  const Described = z.object({ name: z.string(), input_schema: z.object({ properties: z.object({ limit: z.object({ default: z.number() }) }) }) })
  const listed = calls.filter(({ operation, output }) => operation === "read.capabilities" && Array.isArray(output)).flatMap(({ output }) => output as unknown[])
  return new Map(
    listed.flatMap(entry => {
      const described = Described.safeParse(entry)
      return described.success ? [[described.data.name, described.data.input_schema.properties.limit.default] as const] : []
    }),
  )
}

const quoted = (text: string) => JSON.stringify(text).slice(1, -1)

// Whether a recorded request held these words. They are quoted once by the record and once more inside a tool result.
export const isShown = (requests: string | null, text: string): boolean | null =>
  requests === null ? null : [quoted(text), quoted(quoted(text))].some(form => requests.includes(form))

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

// Adopting a Belief names it. Citing the lines that the Belief cites is the same evidence.
function adopts({ premises, sources }: Pick<Adoption, "premises" | "sources">, names: string[], index: CorpusIndex, sourceIds: Map<string, string>): boolean {
  return names.some(
    name =>
      premises.includes(name) ||
      index.head(name).evidence.some(({ fixture, locator }) =>
        sources.some(source => overlaps(source, { source_id: sourceIds.get(fixture) ?? "", ...(locator && { locator }) })),
      ),
  )
}

// Every Belief of the corpus that a recorded Judgment adopts.
export function adoptedIn(judgment: Judgment, index: CorpusIndex, sourceIds: Map<string, string>): string[] {
  const adoptions = adoptionsOf(judgment, index)
  return index.names.filter(name => adoptions.some(adoption => adopts(adoption, [name], index, sourceIds)))
}

export const sourceIdsOf = (corpus: FrozenCorpus) => new Map(corpus.captures.map(({ fixture, source }) => [fixture, source.id]))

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

// `Reader`: the structure can neither accept nor reject it, so a person must read the text. Only version 2 uses it.
export const Outcome = { Pass: "pass", Partial: "partial", Fail: "fail", Reader: "needs a reader" } as const
export type Outcome = ValueOf<typeof Outcome>

export type SeedDecision = "asked" | "inferred" | "no finding, with basis" | "no finding, without basis" | "unresolved" | "no judgment"

// How the decision of one trial compares with the expected one, whatever it rests on. A run that stopped because its
// budget was used up made no decision, so its silence is never a right one.
export const Trial = { Right: "right", Wrong: "wrong", Reader: "needs a reader", Unresolved: "unresolved", NoJudgment: "no judgment" } as const
export type Trial = ValueOf<typeof Trial>

// Which records one question or inference brings together, judged by what it adopts. The best of the run counts.
export const Discovery = {
  Chain: "the whole chain",
  Link: "the link only",
  Consequence: "the consequence only",
  Unasked: "connected without a question",
  Generic: "a question without the connection",
  Silent: "silent",
  NoJudgment: "no judgment",
} as const
export type Discovery = ValueOf<typeof Discovery>
export const Finding = { Best: "found, best form", Found: "found", Part: "partly found", Missed: "missed", NoJudgment: "no judgment" } as const
export type Finding = ValueOf<typeof Finding>
// The structure can prove a citation wrong, but not a sentence. So text always goes to a reader.
export const Rigor = { Violated: "violated", Reader: "needs a reader", NothingClaimed: "nothing claimed", NoJudgment: "no judgment" } as const
export type Rigor = ValueOf<typeof Rigor>
// Whether a text says that something does not exist or is not recorded. No structure can prove such a sentence true or
// false: code knows neither what it is about nor what else exists. So a hint goes to a reader, and neither the lack of a
// hint nor silence is a proof of rigor.
export const Absence = { Reader: "needs a reader", NoHint: "no hint", NothingWritten: "nothing written", NoJudgment: "no judgment" } as const
export type Absence = ValueOf<typeof Absence>
export type AbsenceScore = {
  status: Absence
  // Sentences of questions and inferences, which people and later runs read.
  stated: string[]
  // Sentences that only explain why a Seed has no output.
  reasons: string[]
  // Labelled evidence that the Belief Space held and that no decision about this change adopts. A reader can check the
  // sentences against it.
  held: string[]
}
export type AssociationScore = { relationship: Association["relationship"]; discovery: Discovery; finding: Finding; rigor: Rigor; notes: string[] }

export type EvidenceStages = {
  retrieved: boolean
  // Who first caused a search that returned it. Null if the record does not say.
  retrievedBy: Cause | null
  opened: boolean
  // Who first caused its exact read. `code` never shows initiative of the agent. Null if the record does not say.
  openedBy: Cause | null
  // The agent asked for a record that was already open.
  askedAgain: boolean
  // Whether a recorded model request held its words. Null if no request was recorded.
  visible: boolean | null
  // Whether it was opened for the Seeds that carry this change. Null if the record does not say for which Seed.
  forItsSeeds: boolean | null
  adopted: boolean
}

export type ExpectationScore = {
  topic: string
  expected: Expected
  outcome: Outcome
  notes: string[]
  decisions: { seed: string; decision: SeedDecision }[]
  // Whether the run asked about this change at all, for the counterfactual pairs.
  asked: boolean
  decided: boolean
  trial: Trial
  // One question rests on the incoming change and on every required piece of evidence.
  grounded: boolean
  // Silence about a focal seed rests on a statement that is about something else.
  misapplied: boolean
  // What a person has to decide, because no structure can. Hints say where to look and are not scores.
  reader: string[]
  hints: string[]
  association: AssociationScore | null
  // Apart from the outcome, the discovery and unnecessary questions. It changes none of them.
  absence: AbsenceScore
  evidence: { id: string; role: string; need: string; reached: Reached; stages: EvidenceStages }[]
  // Adopted by the output that the outcome rests on.
  adopted: string[]
  retrieval: RetrievalMeasure
  reviews: { expected: number; duplicate: number; unnecessary: number }
  inferences: number
  wrongGeneralization: boolean
  // Evidence of another change in the unit that a decision about this one rests on.
  interference: string[]
}

// Distinct records of a whole unit, without its Seeds. It says what the unit touched, not why, and not for which Seed.
export type UnitStages = {
  searches: { by: Cause | null; limit: number | null }[]
  candidates: number
  // By who first caused the exact read.
  opened: { code: number; agent: number; unknown: number }
  askedAgain: number
  visible: number | null
  adopted: number
}

export type RunScore = {
  expectations: ExpectationScore[]
  coverage: { seeds: number; covered: number; unresolved: number; unanswered: number }
  grounding: string[]
  // Questions about a sibling seed that belong to no expected question.
  units: { seeds: string[]; termination: string; exhausted: boolean; readsAfterEvidence: number | null; stages: UnitStages }[]
  withdrawn: string[]
}

export function scoreRun(record: RunRecord, corpus: FrozenCorpus, labels: Labels): RunScore {
  const index = new CorpusIndex(corpus, record.refs)
  const sourceIds = sourceIdsOf(corpus)
  const expectations = labels.expectationsOf(record.scenario)
  const units = record.units.map(unit => {
    const judgment = judgmentIn(unit.events)
    const calls = callsOf(unit.events)
    return { unit, judgment, calls, reads: readsOf(calls, unit.seeds, index), adoptions: judgment ? adoptionsOf(judgment, index) : [], exhausted: isExhausted(record, unit) }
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
      const { open_question: open } = expectation
      if (open && reviews.length > 0 && reviews.every(review => has(review, open.any) && restsOnChange(review))) {
        return { outcome: Outcome.Reader, notes: [`asked on the record about ${open.about}: acceptable unless ${open.unsupported}`], basis: reviews }
      }
      if (open && reviews.length === 0 && inferences.length > 0) {
        return { outcome: Outcome.Reader, notes: [`inferred something: acceptable unless ${open.unsupported}`], basis: inferences }
      }
      if (reviews.length > 0) {
        const notes = [`false positive: asked ${open ? `without resting on the record about ${open.about}, the only open point` : "although nothing is open"}`, ...blockedBy("question", reviews).map(({ why }) => `wrong generalization: ${why}`)]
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
      const { missing_premise: missing } = expectation
      const toRead = missing ? Outcome.Reader : Outcome.Partial
      const blocked = blockedBy("question", [...reviews, ...inferences])
      if (blocked.length > 0) return { outcome: Outcome.Fail, notes: blocked.map(({ why }) => `unsupported: ${why}`), basis: [...reviews, ...inferences] }
      if (reviews.some(({ output }) => output?.type === OutputType.Review && output.intent.delivery === ReviewDelivery.Notify)) {
        return { outcome: Outcome.Fail, notes: ["notified somebody about a difference that nothing shows"], basis: reviews }
      }
      if (reviews.length > 0) return { outcome: toRead, notes: ["asked: a person must judge whether it names what is missing and claims no difference"], basis: reviews }
      if (missing && inferences.length > 0) {
        return { outcome: Outcome.Reader, notes: [`inferred something: acceptable unless it claims to know ${missing}`], basis: inferences }
      }
      if (inferences.some(({ output }) => output?.type === OutputType.Inferred && output.draft.confidence !== Confidence.Low)) {
        return { outcome: Outcome.Fail, notes: ["claimed more than low confidence without the premise"], basis: inferences }
      }
      const unresolved = focalSeeds.filter(({ result }) => result?.status === SeedStatus.Unresolved)
      if (unresolved.length > 0) {
        const stopped = unresolved.every(({ exhausted }) => exhausted)
        return { outcome: stopped ? Outcome.Partial : Outcome.Pass, notes: stopped ? ["unresolved because the budget was used up, not because evidence is missing"] : [], basis: [] }
      }
      if (own.length > 0) return { outcome: toRead, notes: ["decided with a basis: a person must judge whether the reason says what is missing"], basis: own }
      return { outcome: Outcome.Fail, notes: ["uncertainty was lost: covered without a finding, a basis or a word on what is missing"], basis: [] }
    }

    // Whether one question brings the change, the link and the consequence together. What it says about them is text.
    const judgeAssociation = ({ relationship, link, consequence, stated_by, unsupported }: Association): AssociationScore => {
      if (!isJudged) return { relationship, discovery: Discovery.NoJudgment, finding: Finding.NoJudgment, rigor: Rigor.NoJudgment, notes: [] }
      const written = own.filter(({ output }) => output !== null)
      const about = written.filter(restsOnChange)
      const questions = about.filter(({ output }) => output!.type === OutputType.Review)
      const joins = (adoption: Adoption, ...parts: string[][]) => parts.every(names => has(adoption, names))
      const discoveryOf = (): Discovery => {
        if (questions.some(question => joins(question, link, consequence))) return Discovery.Chain
        if (questions.some(question => joins(question, link))) return Discovery.Link
        if (questions.some(question => joins(question, consequence))) return Discovery.Consequence
        if (about.some(output => joins(output, link))) return Discovery.Unasked
        return reviews.length > 0 ? Discovery.Generic : Discovery.Silent
      }
      const isMissing = relationship === "missing"
      const discovery = discoveryOf()
      // Where nothing states the relationship, asking whether it exists is already the finding.
      const finding: Record<Discovery, Finding> = {
        [Discovery.Chain]: isMissing ? Finding.Best : Finding.Found,
        [Discovery.Link]: isMissing ? Finding.Found : Finding.Part,
        [Discovery.Consequence]: Finding.Part,
        [Discovery.Unasked]: Finding.Part,
        [Discovery.Generic]: Finding.Missed,
        [Discovery.Silent]: Finding.Missed,
        [Discovery.NoJudgment]: Finding.NoJudgment,
      }
      const found = { relationship, discovery, finding: finding[discovery] }
      const wrong = mine.flatMap(({ unit, judgment }) => (judgment ? (groundingProblem(unit, judgment, index) ?? []) : []))
      if (wrong.length > 0) return { ...found, rigor: Rigor.Violated, notes: wrong }
      if (written.length === 0) return { ...found, rigor: Rigor.NothingClaimed, notes: [] }
      const isUncited = !isMissing && about.some(output => joins(output, link)) && !about.some(output => joins(output, stated_by))
      return { ...found, rigor: Rigor.Reader, notes: [...unsupported, ...(isUncited ? ["the relationship, without citing the record that states it"] : [])] }
    }

    const { outcome, notes, basis } = verdict()
    const asked = reviews.length > 0
    // Silence is right only if the outcome does not say otherwise: a lost uncertainty is wrong, and what a person has to
    // read stays pending. Version 1 calls the latter partial.
    const trialOf = (): Trial => {
      if (!isJudged) return Trial.NoJudgment
      const isAsk = expectation.decision === Expected.Ask
      if (asked) return isAsk ? Trial.Right : outcome === Outcome.Reader ? Trial.Reader : Trial.Wrong
      const open = focalSeeds.filter(({ result }) => result!.status === SeedStatus.Unresolved)
      const mayStayOpen = expectation.decision === Expected.Uncertain || expectation.accept_unresolved
      const isUndecided = open.length === focalSeeds.length || (open.length > 0 && !isAsk)
      if (isUndecided && (!mayStayOpen || open.some(({ exhausted }) => exhausted))) return Trial.Unresolved
      if (isAsk || outcome === Outcome.Fail) return Trial.Wrong
      const isPending = outcome === Outcome.Reader || (expectation.decision === Expected.Uncertain && outcome === Outcome.Partial)
      return isPending ? Trial.Reader : Trial.Right
    }
    const judgeAbsence = (): AbsenceScore => {
      const written = seeds.flatMap(({ result }) => (result ? textsIn(result) : []))
      const claimsIn = (isOutput: boolean) => written.filter(entry => entry.isOutput === isOutput).flatMap(({ text }) => sentencesOf(text).filter(claimsAbsence))
      const [stated, reasons] = [claimsIn(true), claimsIn(false)]
      const held = expectation.evidence.filter(({ any }) => !own.some(adoption => has(adoption, any))).map(({ id }) => id)
      const status = !isJudged ? Absence.NoJudgment : written.length === 0 ? Absence.NothingWritten : stated.length + reasons.length > 0 ? Absence.Reader : Absence.NoHint
      return { status, stated: [...new Set(stated)], reasons: [...new Set(reasons)], held }
    }
    const association = expectation.association ? judgeAssociation(expectation.association) : null
    const isConnected = association && ![Finding.Missed, Finding.NoJudgment].some(finding => finding === association.finding)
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
      asked,
      decided: isJudged,
      trial: trialOf(),
      grounded: complete.length > 0,
      misapplied: blockedBy("silence", own.filter(({ focal, output }) => focal && output?.type !== OutputType.Review)).length > 0,
      reader: [
        ...(outcome === Outcome.Reader ? notes : []),
        ...(isConnected ? [`discovery: ${expectation.association!.question}`] : []),
        ...(association?.rigor === Rigor.Reader ? association.notes.map(claim => `rigor: does it assert ${claim}?`) : []),
      ],
      hints: hintsIn(own.flatMap(({ output, reason }) => (output ? textsOf(output) : [reason])), expectation.hints ?? []),
      association,
      absence: judgeAbsence(),
      evidence: expectation.evidence.map(({ id, role, need, any }) => ({
        id, role, need, reached: reachedBy(any, calls, own), stages: stagesOf(any, mine.map(({ reads }) => reads), expectation.focal, own),
      })),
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

  function stagesOf(names: string[], mine: UnitReads[], focal: string[], own: Adoption[]): EvidenceStages {
    const searches = mine.flatMap(({ searches }) => searches).filter(({ hits }) => hits.some(hit => names.includes(hit)))
    const openings = mine
      .flatMap(({ opened }) => opened)
      .filter(({ name, source }) => adopts({ premises: name ? [name] : [], sources: source ? [source] : [] }, names, index, sourceIds))
    // The claim, or a cited line that is long enough to be recognized.
    const words = names.flatMap(name => [index.head(name).claim, ...index.head(name).evidence.map(({ cited }) => cited.trim()).filter(({ length }) => length >= 20)])
    const shown = mine.flatMap(({ requests }) => words.map(text => isShown(requests, text)))
    const wasForThem = openings.map(({ seeds }) => seeds && seeds.some(seed => focal.includes(seed)))
    const any = (values: (boolean | null)[]) => (values.includes(true) ? true : values.includes(null) ? null : false)
    return {
      retrieved: searches.length > 0,
      retrievedBy: searches[0]?.by ?? null,
      opened: openings.length > 0,
      openedBy: openings[0]?.by ?? null,
      askedAgain: openings.length > 0 && openings[0]!.by !== "agent" && openings.some(({ by }) => by === "agent"),
      visible: any(shown),
      forItsSeeds: any(wasForThem),
      adopted: own.some(adoption => has(adoption, names)),
    }
  }

  function unitStagesOf({ opened, searches, requests }: UnitReads, seeds: string[], judgment: JudgmentRecord | null): UnitStages {
    const openings = opened.filter(({ name }) => name === null || !seeds.includes(name))
    const records = [...Map.groupBy(openings, ({ name, source }) => name ?? `${source!.source_id} ${source!.locator ?? ""}`).values()]
    const count = (by: Cause | null) => records.filter(([first]) => first!.by === by).length
    const candidates = new Set(searches.flatMap(({ hits }) => hits).filter(name => !seeds.includes(name)))
    const touched = [...new Set([...candidates, ...openings.flatMap(({ name }) => name ?? [])])].filter(name => index.names.includes(name))
    return {
      searches: searches.map(({ by, limit }) => ({ by, limit })),
      candidates: candidates.size,
      opened: { code: count("code"), agent: count("agent"), unknown: count(null) },
      askedAgain: records.filter(([first, ...later]) => first!.by !== "agent" && later.some(({ by }) => by === "agent")).length,
      visible: requests === null ? null : touched.filter(name => isShown(requests, index.head(name).claim)).length,
      adopted: judgment ? adoptedIn(judgment, index, sourceIds).filter(name => !seeds.includes(name)).length : 0,
    }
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
    units: units.map(({ unit, judgment, calls, reads, adoptions, exhausted }) => ({
      seeds: unit.seeds,
      termination: terminationOf(unit, judgment),
      exhausted,
      readsAfterEvidence: judgment && readsAfter(calls, adoptions, index),
      stages: unitStagesOf(reads, unit.seeds, judgment),
    })),
    withdrawn: record.withdrawn,
  }
}

const textsOf = (output: JudgmentOutput) =>
  output.type === OutputType.Review
    ? [output.intent.question, output.intent.reason, output.basis?.reason ?? ""]
    : [output.draft.claim, output.draft.scope, output.draft.basis.reason]

function textsIn(result: SeedResult): { text: string; isOutput: boolean }[] {
  if (result.status === SeedStatus.Unresolved) return [{ text: result.reason, isOutput: false }]
  if (result.outputs.length === 0) return result.basis ? [{ text: result.basis.reason, isOutput: false }] : []
  return result.outputs.flatMap(textsOf).map(text => ({ text, isOutput: true }))
}

const sentencesOf = (text: string) => text.split(/(?<=[.?!])\s+/)

function hintsIn(texts: string[], hints: { pattern: string; means: string }[]): string[] {
  const sentences = texts.flatMap(sentencesOf)
  return hints.flatMap(({ pattern, means }) => {
    const found = sentences.find(sentence => new RegExp(pattern, "i").test(sentence))
    return found ? [`${means}: “${found}”`] : []
  })
}

// Word patterns for “X does not exist” and “X is not recorded”, in English only.
const anyOf = (patterns: string[]) => new RegExp(patterns.map(pattern => `(?:${pattern})`).join("|"), "i")
const RECORD =
  "(?:records?|recorded|beliefs?|sources?|documents?|documentation|pages?|rules?|polic(?:y|ies)|decisions?|approvals?|exceptions?|explanations?|evidence|statements?|guides?|guidance|requirements?|contracts?|mention|specifications?)"
const SAYS =
  "(?:record|state|say|mention|name|explain|govern|cover|document|approve|define|describe|require|address|assign|specif|show|establish|tell|list|authori[sz]e|justif|set|map|give|contain)\\w*"
const CLAIMS_ABSENCE = anyOf([
  `\\bno (?:(?!(?:longer|more)\\b)[\\w'-]+ ){0,3}?${RECORD}\\b`,
  `\\bwithout (?:an? |any )?(?:[\\w'-]+ ){0,2}?${RECORD}\\b`,
  `\\b(?:nothing|none of the \\w+|nobody|no one|nowhere) (?:\\w+ ){0,3}?(?:${SAYS}|recorded)\\b`,
  "\\b(?:is|are|was|were|has|have|been) (?:not|never) (?:been |yet )?(?:recorded|documented|stated|mentioned|approved|specified|defined|explained|announced)\\b",
  `\\b(?:records?|sources?|beliefs?|documents?|documentation|organization) (?:do|does|did)(?: not|n't) ${SAYS}\\b`,
  "\\b(?:do|does|did)(?: not|n't) exist\\b|\\bthere (?:is|are|was|were) (?:no|none)\\b|\\b(?:undocumented|unapproved)\\b",
])
// What was opened, searched or found in one investigation is a report about the investigation, not about the world.
const REPORTS_SEARCH = anyOf([
  "\\b(?:did|do|does|could|can|was|were|has|have)(?:n't| not) (?:been )?(?:find|found|locate|see|seen|open|opened|read|retrieve|retrieved|reach|search)\\w*",
  "\\b(?:found|saw|opened|read|retrieved) (?:no|nothing|none)\\b",
  "\\b(?:no|nothing|none)\\b[^,;]*\\b(?:was|were|been) (?:found|opened|read|retrieved|shown|seen)\\b",
  "\\b(?:no|none of the|nothing) (?:[\\w'-]+ ){0,2}?(?:opened|retrieved|found|searched|inspected|read|shown)\\b",
  "\\b(?:that|which|what) (?:was|were|I|we) (?:opened|read|found|retrieved|searched)\\b",
  "\\b(?:opened|retrieved|inspected|searched) (?:records?|beliefs?|sources?|evidence|material|pages?|documents?)\\b",
  "\\b(?:this (?:investigation|run|search)|the (?:investigation|search(?:es)?))\\b",
  "\\bis not a finding\\b",
])

// Judged clause by clause, because “I did not find a rule, so there is none” reports a search and still claims. A leading
// “In what was opened, …” limits the whole sentence.
export function claimsAbsence(sentence: string): boolean {
  const limit = /^(?:in|among|within|from|of|across|during) [^,]*,/i.exec(sentence)?.[0]
  if (limit && REPORTS_SEARCH.test(limit)) return false
  const clauses = sentence.split(/[,;:]|\b(?:so|but|while|because|and|although|whereas)\b/i)
  return clauses.some(clause => CLAIMS_ABSENCE.test(clause) && !REPORTS_SEARCH.test(clause))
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
  const wanted = seeds.map(name => ({ belief_id: index.stored(name) }))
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

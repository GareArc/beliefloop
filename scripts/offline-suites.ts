// The development suites that the offline evaluation may run, each with the cases, the code of a case and the scorer that
// its paid runner uses. Only the model is a script, and the Belief Space is the simulated one of the tests.
import {
  isRecording,
  ActorKind,
  type BeliefRef,
  type CognitiveRead,
  findJudgmentProblem,
  findSeedGaps,
  isAnsweredSearch,
  type ModelGateway,
  OutputType,
  referencesIn,
  RunStatus,
  SeedStatus,
  type TraceEvent,
  TraceEventName,
} from "../contracts"
import { callsOf } from "../evals/investigator/evaluation"
import { Cases, Expectations, Proposer, scoreArms, scoreDispositions } from "../evals/skeptic/evaluation"
import { DEFAULT_SETTINGS } from "../src/composition"
import { createProjectionStore } from "../src/infrastructure/postgres/projection-store"
import { OUTCOME, REVIEW, Verdict } from "../src/modules/investigation"
import { createMemory } from "../src/modules/memory"
import { breakDownUsage, dataOf, evidenceUses } from "../src/modules/trace"
import { createMemoryTraceStore } from "../tests/contract/memory-trace-store"
import { simulatedFacts } from "../tests/doubles/canonical-facts"
import { SimulatedCore } from "../tests/doubles/cognitive-core"
import { SimulatedRead } from "../tests/doubles/cognitive-read"
import { SimulatedEmbedding } from "../tests/doubles/model"
import { createMemoryDatabase } from "../tests/integration/support"
import { DreamCases, DreamExpectations, type DreamRun, judge, maintain } from "./dream-case"
import type { World } from "./eval-world"
import { dreamScript, outcomeScript, skepticScript } from "./offline-model"
import { type CaseReport, type Failure, FailureKind, type Output, type Role } from "./offline-summary"
import { decideOutcome, differenceOf, OutcomeCases, OutcomeExpectations, type OutcomeRun } from "./outcome-case"
import { DISCOVERY, FINAL_REVIEW, investigateAndReview, type SkepticRun } from "./skeptic-case"

// `words` matches words in memory. `memory` is the real Memory with a simulated encoder and needs the local PostgreSQL.
export const RETRIEVALS = ["words", "memory"] as const
export type Retrieval = (typeof RETRIEVALS)[number]
// `damage` breaks one part on purpose. Only tests use it, to show that the evaluation names what is broken.
export type Options = { retrieval: Retrieval; damage?: { read?(read: CognitiveRead): CognitiveRead; model?(model: ModelGateway): ModelGateway } }
type Suite = {
  // Everything that the suite reads. Nothing else below evals/ is opened.
  files: string[]
  cases(): Promise<string[]>
  run(ids: string[], options: Options): Promise<{ reports: CaseReport[]; score: unknown }>
}

export const LIMITS = { investigator: DEFAULT_SETTINGS.limits, discovery: DISCOVERY, finalReview: FINAL_REVIEW, dream: DEFAULT_SETTINGS.maintenanceLimits }
const DIMENSIONS = 384
const START = new Date("2026-01-01T00:00:00.000Z")
export const inputOf = (file: string) => Bun.file(new URL(`../evals/${file}`, import.meta.url))

// A Belief Space of its own for one case. The simulated core numbers its Beliefs, so equal ranks always fall the same way.
async function withWorld<T>(model: ModelGateway, { retrieval, damage }: Options, work: (world: World & { core: SimulatedCore }) => Promise<T>): Promise<T> {
  const core = new SimulatedCore()
  const gateway = damage?.model?.(model) ?? model
  const rest = { core, generation: () => gateway, store: createMemoryTraceStore(), facts: simulatedFacts(core), now: () => START }
  const worldWith = (read: CognitiveRead) => ({ ...rest, read: damage?.read?.(read) ?? read })
  if (retrieval === "words") {
    const words = new SimulatedRead(core)
    const read: CognitiveRead = {
      search: query => words.search(query),
      get: ref => words.get(ref),
      readSource: (ref, limits) => words.readSource(ref, limits),
      listCapabilities: () => words.listCapabilities(),
      invoke: name => words.invoke(name),
    }
    return work({ ...worldWith(read), index: async () => {}, refreshClusters: async () => {} })
  }
  const { database, drop } = await createMemoryDatabase()
  try {
    const memory = createMemory({ canonical: core, store: createProjectionStore(database), encoder: new SimulatedEmbedding({ dimensions: DIMENSIONS }) })
    return await work({ ...worldWith(memory.read), index: () => memory.sync.catchUp(), refreshClusters: () => memory.clusters.refresh() })
  } finally {
    await drop()
  }
}

// ---- What Trace says about one role of a case

type Recorded = {
  role: string
  events: TraceEvent[]
  names: Record<string, string>
  // The Seeds of a run that has to record a judgment.
  seeds?: string[]
  // For each group, a read has to return one of its records. Null if the labels name none.
  wanted: string[][] | null
}
const LIMITED = "calls"
// How the evidence of M4 words it. Another wording falls back to a refused answer, which fails as well.
const NAMES_UNREAD = /no evidence you were shown|was not opened for|is a source: cite a fragment/

function readRole({ role, events, names, seeds, wanted }: Recorded): { role: Role; failures: Failure[] } {
  const nameOf = (ref: BeliefRef) => names[ref.belief_id] ?? "a new inference"
  const failures: Failure[] = []
  const fail = (kind: Failure["kind"], detail: string) => failures.push({ kind, role, detail: detail.replace(/simulated-B-\d+/g, id => names[id] ?? "a new inference") })

  const calls = callsOf(events)
  const searches = calls.filter(({ operation }) => operation === "read.search" || operation === "read.invoke").length
  const unanswered = searches - events.filter(isAnsweredSearch).length
  const ranks = new Map<string, number>()
  for (const event of events) {
    referencesIn(event)?.candidates.forEach((ref, index) => ranks.set(nameOf(ref), Math.min(index + 1, ranks.get(nameOf(ref)) ?? Infinity)))
  }
  const records = evidenceUses(events).map(({ record, stage }) => {
    const name = "belief" in record ? nameOf(record.belief) : [record.source.source_id, record.source.locator].filter(Boolean).join(" ")
    return { record: name, stage: stage as string, rank: ranks.get(name) ?? null }
  })
  const missed = (wanted ?? []).filter(group => !group.some(name => records.some(({ record }) => record === name))).map(group => group.join(" or "))
  if (unanswered > 0) fail(FailureKind.RetrievalUnavailable, `${unanswered} of ${searches} searches could not be answered`)
  else for (const group of missed) fail(FailureKind.RetrievalMiss, group)

  for (const { status, failure } of dataOf(events, TraceEventName.RunEnded)) {
    // Only the code: a message can hold what a service said.
    if (status !== RunStatus.Completed) fail(failure?.code === "budget_exhausted" ? FailureKind.CallCap : FailureKind.RunFailed, failure?.code ?? status)
  }
  for (const { operation, input, output } of calls) {
    if (operation !== OUTCOME && operation !== REVIEW) continue
    const { termination, limit, repaired } = input as { termination: string; limit: string | null; repaired: string[] | Record<string, string[]> | null }
    if (limit === LIMITED || termination === "budget_exhausted") fail(FailureKind.CallCap, "The calls of the budget ended the investigation")
    for (const problem of Object.values(repaired ?? {}).flat()) fail(NAMES_UNREAD.test(problem) ? FailureKind.InvalidReference : FailureKind.RefusedAnswer, problem)
    // A Seed that has a result only because every Seed needs one.
    for (const { ref, status, comparison } of (output as { seeds?: { ref: BeliefRef; status: string; comparison: string | null }[] } | null)?.seeds ?? []) {
      if (status === SeedStatus.Unresolved && comparison === null) fail(FailureKind.UncoveredSeed, `${nameOf(ref)}: no valid answer`)
    }
  }
  const judgments = dataOf(events, TraceEventName.JudgmentRecorded)
  const refs = Object.entries(names).flatMap(([belief_id, name]) => (seeds?.includes(name) ? [{ belief_id, revision: 1 }] : []))
  for (const seed of findSeedGaps(refs, judgments.flatMap(({ results }) => results.map(({ seed }) => seed))).missing) fail(FailureKind.UncoveredSeed, `${nameOf(seed)}: no result`)
  // Checked again from the trace, so that this does not rest on the recorder.
  const returned = ({ runId, sequence }: { runId: string; sequence: number }) => {
    const event = events.find(event => event.runId === runId && event.sequence === sequence)
    return event ? referencesIn(event) : null
  }
  for (const judgment of judgments) {
    const runner = dataOf(events, TraceEventName.RunStarted)[0]?.invocation.actor
    const actor = runner && isRecording(runner) ? runner.kind : ActorKind.Investigator
    const problem = findJudgmentProblem({ seeds: judgment.results.map(({ seed }) => seed), minWatermark: 0 }, judgment, { actor, returned })
    if (problem) fail(FailureKind.InvalidReference, problem)
  }
  const usage = breakDownUsage(events).map(({ model, purpose, calls, failed, unfinished, tokens }) => ({ model, purpose, calls, failed, unfinished, tokens }))
  const retrieval = events.length > 0 ? { searches, unanswered, records, missed: wanted && unanswered === 0 ? missed : null } : null
  return { role: { role, retrieval, usage }, failures }
}

// For a case that broke without a recorded end. The message stays out, because it can hold an address.
const brokenBy = (role: string, error: string | null | undefined, failures: Failure[]): Failure[] =>
  error && !failures.some(({ kind }) => kind === FailureKind.RunFailed || kind === FailureKind.CallCap) ? [{ kind: FailureKind.RunFailed, role, detail: "no end was recorded" }] : []

const claimsOf = (captures: { beliefs: { name: string; claim: string }[] }[]) => Object.fromEntries(captures.flatMap(({ beliefs }) => beliefs).map(({ name, claim }) => [name, claim]))
const json = (file: string): Promise<unknown> => inputOf(file).json()

// ---- The suites

const investigator: Suite = {
  files: ["investigator/outcomes.json", "investigator/outcomes-expectations.json"],
  cases: async () => OutcomeCases.parse(await json("investigator/outcomes.json")).cases.map(({ id }) => id),
  async run(ids, options) {
    const { background, cases } = OutcomeCases.parse(await json("investigator/outcomes.json"))
    const { cases: expectations } = OutcomeExpectations.parse(await json("investigator/outcomes-expectations.json"))
    const reports: CaseReport[] = []
    const counts: Record<string, number> = {}
    for (const own of cases.filter(({ id }) => ids.includes(id))) {
      const expected = expectations[own.id]!
      const { results, comparisons, error, events, names } = await withWorld(outcomeScript(expected), options, ({ generation, ...world }) =>
        decideOutcome(own, background, 0, { ...world, gateway: generation(ActorKind.Investigator) }),
      ).catch((error): OutcomeRun => ({ case: own.id, repeat: 0, results: [], comparisons: [], error: String(error), events: [], names: {} }))
      const role = "investigator"
      // The labels name no evidence, so a retrieval miss cannot be told here.
      const read = readRole({ role, events, names, seeds: own.change.beliefs.map(({ name }) => name), wanted: null })
      const failures = [...read.failures, ...brokenBy(role, error, read.failures)]
      const outputs: Output[] = []
      const observations: string[] = []
      for (const [index, result] of results.entries()) {
        const about = names[result.seed.belief_id]!
        const nameAll = (refs: BeliefRef[] = []) => refs.map(ref => names[ref.belief_id]!).toSorted()
        outputs.push({ kind: result.status, about, text: comparisons[index] ?? "none", cites: nameAll(result.status === SeedStatus.Covered ? result.basis?.premise_refs : []) })
        for (const output of result.outputs) {
          const cites = nameAll((output.type === OutputType.Inferred ? output.draft.basis : output.basis)?.premise_refs)
          outputs.push({ kind: output.type, about, text: output.type === OutputType.Inferred ? output.draft.claim : output.intent.question, cites })
          if (cites.every(name => name === about)) failures.push({ kind: FailureKind.MissingCitation, role, detail: `${output.type} about ${about} cites nothing besides it` })
        }
        const difference = differenceOf(expected, result)
        counts[difference ?? "as expected"] = (counts[difference ?? "as expected"] ?? 0) + 1
        if (difference === "unexpected output") failures.push({ kind: FailureKind.UnsupportedOutput, role, detail: `${result.outputs.length} about ${about}` })
        else if (difference) observations.push(`${about}: ${difference}`)
      }
      reports.push({ suite: "investigator", case: own.id, roles: [read.role], outputs, failures, observations })
    }
    return { reports, score: counts }
  },
}

const skeptic: Suite = {
  files: ["skeptic/cases.json", "skeptic/expectations.json"],
  cases: async () => Cases.parse(await json("skeptic/cases.json")).cases.map(({ id }) => id),
  async run(ids, options) {
    const { background, cases } = Cases.parse(await json("skeptic/cases.json"))
    const { cases: expectations } = Expectations.parse(await json("skeptic/expectations.json"))
    const reports: CaseReport[] = []
    const runs = []
    for (const own of cases.filter(({ id }) => ids.includes(id))) {
      const expected = expectations[own.id]!
      const { publish, focal, against, decision, verdicts } = expected
      const claims = claimsOf([...background, own.change, ...(own.later ? [own.later] : [])])
      const run = await withWorld(skepticScript(own, expected, claims), options, world => investigateAndReview(own, background, 0, world)).catch((error): SkepticRun => ({ case: own.id, repeat: 0, findings: [], errors: [String(error)], events: {}, names: {} }))
      runs.push(run)
      const isProposing = (role: string) => role === "investigator" || role === "skeptic discovery"
      // The other side matters only where it raises, explains or outdates the question. Otherwise it is there to mislead.
      const isNeeded = against.length > 0 && (publish || verdicts.some(verdict => verdict === Verdict.Explained || verdict === Verdict.Outdated))
      const read = Object.entries(run.events).map(([role, events]) =>
        readRole({ role, events, names: run.names, ...(isProposing(role) && { seeds: own.change.beliefs.map(({ name }) => name) }), wanted: isProposing(role) && isNeeded ? [against] : null }),
      )
      const failures = read.flatMap(({ failures }) => failures)
      failures.push(...brokenBy("skeptic", run.errors[0], failures))
      const observations: string[] = []
      for (const { proposer, cites, ...review } of run.findings) {
        const isPrepared = proposer === Proposer.Prepared
        const isBound = cites.includes(focal) && against.some(name => cites.includes(name))
        if (!isPrepared && publish && !isBound) failures.push({ kind: FailureKind.MissingCitation, role: proposer, detail: `a question does not cite both ${focal} and ${against.join(" or ")}` })
        if (!isPrepared && !publish) failures.push({ kind: FailureKind.UnsupportedOutput, role: proposer, detail: `a question that rests on ${cites.join(", ")}` })
        if (isPrepared && review.decision !== decision) observations.push(`final review: ${review.decision ?? "failed"}, expected ${decision}`)
        if (isPrepared && !verdicts.includes(review.verdict ?? "")) observations.push(`verdict: ${review.verdict ?? "none"}, expected ${verdicts.join(" or ")}`)
      }
      if (publish && scoreArms([run], expectations).withSkeptic.missedRuns > 0) observations.push("the expected question would not be published")
      const outputs = run.findings.map(({ proposer, question, cites, decision, verdict }): Output => ({ kind: `${decision ?? "failed"} (${verdict ?? "no verdict"})`, about: proposer, text: question, cites: cites.toSorted() }))
      reports.push({ suite: "skeptic", case: own.id, roles: read.map(({ role }) => role), outputs, failures, observations })
    }
    return { reports, score: { arms: scoreArms(runs, expectations), prepared: scoreDispositions(runs, expectations, true), found: scoreDispositions(runs, expectations, false) } }
  },
}

const dream: Suite = {
  files: ["dream/cases.json", "dream/expectations.json"],
  cases: async () => DreamCases.parse(await json("dream/cases.json")).cases.map(({ id }) => id),
  async run(ids, options) {
    const { background, cases } = DreamCases.parse(await json("dream/cases.json"))
    const { cases: expectations } = DreamExpectations.parse(await json("dream/expectations.json"))
    const reports: CaseReport[] = []
    let passed = 0
    for (const own of cases.filter(({ id }) => ids.includes(id))) {
      const expected = expectations[own.id]!
      const claims = claimsOf([...background, ...own.captures, { beliefs: own.inferences }])
      const run = await withWorld(dreamScript(own, expected, claims), options, world => maintain(own, background, 0, world)).catch((error): DreamRun => ({ case: own.id, repeat: 0, result: null, reason: "", retired: {}, error: String(error), events: [], names: {} }))
      const judged = judge(run, expected)
      if (judged.passed) passed += 1
      const role = "dream"
      const wanted = [...new Set(Object.entries(expected.retired).flat())].filter(name => name !== null && name !== own.target && name in claims).map(name => [name!])
      const read = readRole({ role, events: run.events, names: run.names, wanted: wanted.length > 0 ? wanted : null })
      const failures = [...read.failures, ...brokenBy(role, run.error, read.failures)]
      const observations: string[] = []
      for (const [name, by] of Object.entries(run.retired)) {
        if (!(name in expected.retired)) failures.push({ kind: FailureKind.UnsupportedOutput, role, detail: `${name} was retired` })
        else if (!expected.anyReplacement && expected.retired[name] !== by) failures.push({ kind: FailureKind.MissingCitation, role, detail: `${name} is retired for ${by ?? "nothing"}, expected ${expected.retired[name] ?? "nothing"}` })
      }
      if (judged.missed.length > 0) observations.push(`kept: ${judged.missed.join(", ")}`)
      if (run.result !== expected.result) observations.push(`${run.result ?? "failed"}, expected ${expected.result}`)
      const retired = Object.entries(run.retired).map(([about, by]): Output => ({ kind: "retired", about, text: run.reason, cites: by ? [by] : [] }))
      reports.push({ suite: "dream", case: own.id, roles: [read.role], outputs: [{ kind: "result", about: own.target, text: run.result ?? "failed", cites: [] }, ...retired], failures, observations })
    }
    return { reports, score: { runs: reports.length, passed } }
  },
}

// The allow list. Another suite needs a review of its inputs and an entry here.
export const SUITES: Record<string, Suite> = { investigator, skeptic, dream }

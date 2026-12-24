import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { eq } from "drizzle-orm"
import {
  ActorKind,
  AdmissionStatus,
  type BeliefRef,
  beliefKey,
  type CognitiveWorkUnit,
  type ExecutionContext,
  type Investigator,
  type JudgmentOutput,
  MutationStatus,
  resolutionSignal,
  type Resolution,
  type SeedResult,
  SeedStatus,
  type TracedCognitiveRead,
  type TraceEvent,
  TraceEventName,
  type TraceRef,
  type TraceResolution,
} from "../../contracts"
import { traceEvents } from "../../src/infrastructure/postgres/schema/trace"
import { humanTaskIdOf } from "../../src/modules/ingestion"
import { breakDownUsage, evidenceUses } from "../../src/modules/trace"
import { as, draft, prepared } from "../contract/examples"
import { SimulatedRead } from "../doubles/cognitive-read"
import { traceReads } from "../doubles/execution"
import { admitEvidence } from "../simulated-services"
import { completion, fakeVendor } from "../unit/models/support"
import { arrange, type Arranged } from "./dispatch-support"

// The way of a finding through Trace, back to its sources and on to what its resolution was used for. Runtime, Lifecycle,
// Trace and PostgreSQL are real. The Investigator does what each test tells it, and the reviewer, the Tickets and the
// reading of the resolution are SIMULATED.
setDefaultTimeout(20_000)

const vendor = fakeVendor()
let arranged: Arranged
afterEach(() => arranged.end())

type Script = (reads: TracedCognitiveRead, unit: CognitiveWorkUnit, context: ExecutionContext) => Promise<SeedResult[]>

async function start() {
  let script: Script = async (_, { seeds }) => seeds.map(seed => covered(seed))
  const scripted: Investigator = {
    async investigate(unit, context) {
      const results = await script(traceReads(new SimulatedRead(arranged.core), context), unit, context)
      return (await context.trace.recordJudgment(unit, { results })).record
    },
  }
  arranged = await arrange({ vendorUrl: vendor.url, around: () => scripted })
  const { core, investigate, runtime, clock, settings, tickets, commits, runsOf } = arranged
  return {
    ...arranged,
    // Investigates `seeds` in one run and gives what the judgment created, with the events of its run.
    async judge(taskId: string, seeds: BeliefRef[], next: Script) {
      script = next
      await investigate(taskId, seeds)
      const commit = (await commits()).find(({ commit }) => commit.operation_id === taskId)
      return { created: commit?.commit.changes.map(({ after }) => after) ?? [], events: (await runsOf(taskId)).at(-1)! }
    },
    async publishFrom(taskId: string) {
      vendor.reply(completion({ content: '{"answer":"yes"}' }))
      clock.advance(settings.candidates.quietMs)
      await runtime.drain()
      const [record] = await tickets.findByOperation(taskId)
      return record!.ticket
    },
    // What M6 and the Human Provider do once somebody resolved the Ticket.
    async resolve(ticketId: string, conclusion: string) {
      const { ticket } = tickets.all().find(({ ticket: { id } }) => id === ticketId)!
      const resolver = { kind: ActorKind.Human, id: "ana" }
      const resolution: Resolution = { ticketId, resolver, conclusion, discussion: [], resolvedAt: ticket.publishedAt }
      const operation_id = humanTaskIdOf(resolutionSignal(ticket, resolution).submissionId)
      const capture = prepared(`S-${operation_id}`, conclusion)
      const source = { source_id: capture.source.id }
      const basis = { source_refs: [source], premise_refs: [], reason: "Said so" }
      const mutations = [{ type: "create" as const, draft: draft({ subject: "Answer", claim: conclusion, kind: "asserted", basis }) }]
      const provider = as(ActorKind.Provider)
      const result = await core.commit({ operation_id, ...provider, causes: [ticket.candidate.operationId], sources: [capture], mutations }, provider)
      if (result.status !== MutationStatus.Committed) throw new Error(result.status)
      const { commit } = result
      tickets.resolve(resolution, { ticketId, admission: { status: AdmissionStatus.Admitted, commit, sources: [source] } })
      return commit.changes[0]!.after
    },
  }
}

const covered = (seed: BeliefRef, ...outputs: JudgmentOutput[]): SeedResult => ({ seed, status: SeedStatus.Covered, outputs })
const inferring = (premise_refs: BeliefRef[], reads: TraceRef[], claim: string): JudgmentOutput => ({
  type: "inferred",
  draft: draft({ subject: claim, claim, kind: "inferred", basis: { source_refs: [], premise_refs, reason: "Compared" } }),
  reads,
})
const asking = (ref: BeliefRef, premise_refs: BeliefRef[], reads: TraceRef[]): JudgmentOutput => ({
  type: "review",
  classification: "difference",
  intent: { target: { ref }, question: "Which one holds?", reason: "They differ", delivery: "board" },
  basis: { source_refs: [], premise_refs, reason: "Both cannot hold" },
  reads,
})
const open = async (reads: TracedCognitiveRead, refs: BeliefRef[]) => Promise.all(refs.map(async ref => (await reads.get(ref)).trace))

const beliefsOf = ({ beliefs }: TraceResolution) => beliefs.map(({ id, revision }) => `${id}@${revision}`).sort()
const keys = (refs: BeliefRef[]) => refs.map(beliefKey).sort()
const runsIn = ({ events }: TraceResolution, name: string) => events.filter(event => event.name === name).length

// Two inferences share one piece of evidence, and one question rests on both. A search also finds what nobody cites.
async function findDifference() {
  const world = await start()
  const { core, judge, publishFrom } = world
  const [rule, shared, other] = (await admitEvidence(core, "evidence", 3)).changes.map(({ after }) => after) as [BeliefRef, BeliefRef, BeliefRef]
  const unused = (await admitEvidence(core, "unused")).changes[0]!.after
  const { created: [left, right] } = await judge("infer", [rule, other], async reads => {
    const [ofRule, ofShared, ofOther] = (await open(reads, [rule, shared, other])) as [TraceRef, TraceRef, TraceRef]
    return [
      covered(rule, inferring([rule, shared], [ofRule, ofShared], "Left")),
      covered(other, inferring([other, shared], [ofOther, ofShared], "Right")),
    ]
  })
  const { events } = await judge("ask", [left!], async reads => {
    const found = await reads.search({ text: "Subject Left Right" })
    return [covered(left!, asking(left!, [left!, right!], [found.trace, ...(await open(reads, [left!, right!]))]))]
  })
  const ticket = await publishFrom("ask")
  return { ...world, rule, shared, other, unused, left: left!, right: right!, ticket, asking: events }
}

test("a Ticket leads through every adopted branch to the original sources, and a shared ancestor appears once", async () => {
  const { reader, ticket, rule, shared, other, unused, left, right, asking: events } = await findDifference()
  const resolved = await reader.resolve({ ticketId: ticket.id })
  expect(resolved.tickets.map(({ ticket: { id } }) => id)).toEqual([ticket.id])
  expect(beliefsOf(resolved)).toEqual(keys([rule, shared, other, left, right]))
  expect(resolved.sources.map(({ id }) => id)).toEqual(["S-evidence"])
  expect(resolved.commits.map(({ operation_id }) => operation_id).sort()).toEqual(["evidence", "infer"])
  // Both judgments on the way, and the disposition that let the question out.
  expect([TraceEventName.JudgmentRecorded, TraceEventName.DispositionRecorded].map(name => runsIn(resolved, name))).toEqual([2, 1])
  expect(resolved.unavailable).toEqual([])
  expect(resolved.reuse).toEqual([])

  // The search returned it, and nothing adopted it. So it is a hit in the view of the run and no part of the evidence.
  const uses = new Map(evidenceUses(events).map(use => ["belief" in use.record ? beliefKey(use.record.belief) : "", use]))
  expect(uses.get(beliefKey(unused))).toMatchObject({ stage: "hit", attribution: [{ seed: left }] })
  expect(uses.get(beliefKey(right))).toMatchObject({ stage: "adopted", attribution: [{ seed: left }] })

  // The one paid call is the final review. The vendor reported no usage, so it counts as unknown and not as zero.
  const unknown = { known: 0, unknownCalls: 1 }
  const tokens = { totalTokens: unknown, cachedInputTokens: unknown }
  expect(breakDownUsage(resolved.events)).toMatchObject([{ operation: "model.generate", calls: 1, failed: 0, unfinished: 0, tokens }])
})

test("a lost judgment is named as missing, and the way to the sources stays open", async () => {
  const { reader, database, ticket, rule, shared, other, left, right } = await findDifference()
  await database.db.delete(traceEvents).where(eq(traceEvents.name, TraceEventName.JudgmentRecorded))
  const resolved = await reader.resolve({ ticketId: ticket.id })
  expect(resolved.unavailable).toContainEqual({ operationId: "ask" })
  expect(beliefsOf(resolved)).toEqual(keys([rule, shared, other, left, right]))
  expect(resolved.sources.map(({ id }) => id)).toEqual(["S-evidence"])
  expect(await reader.resolve({ ticketId: "T-unknown" })).toMatchObject({ tickets: [], events: [], unavailable: [{ ticketId: "T-unknown" }] })
})

test("a resolution leads to the Beliefs that it gave and to the judgments that adopted them, and to no others", async () => {
  const { reader, core, judge, publishFrom, resolve, runtime, ticket, left } = await findDifference()
  const answer = await resolve(ticket.id, "The left one holds")
  // The answer is new evidence, so it is a Seed. Nothing came of it.
  await runtime.drain()
  const later = (await admitEvidence(core, "later", 3)).changes.map(({ after }) => after) as [BeliefRef, BeliefRef, BeliefRef]

  const asked = await judge("reuse", [later[0]], async reads => {
    const opened = await open(reads, [later[0], answer])
    return [covered(later[0], asking(later[0], [later[0], answer], opened))]
  })
  const second = await publishFrom("reuse")
  await judge("silent", [later[1]], async reads => {
    const opened = await open(reads, [later[1], answer])
    const basis = { source_refs: [], premise_refs: [answer], reason: "The answer explains it" }
    return [{ ...covered(later[1]), basis, reads: opened }]
  })
  // It found and opened the answer, and rests on something else.
  await judge("only-opened", [later[2]], async reads => {
    await reads.search({ text: "Answer left one holds" })
    await open(reads, [answer])
    return [covered(later[2], inferring([later[2]], await open(reads, [later[2]]), "On its own"))]
  })

  const resolved = await reader.resolve({ ticketId: ticket.id })
  const judgmentOf = (events: TraceEvent[]) => {
    const { runId, sequence } = events.find(({ name }) => name === TraceEventName.JudgmentRecorded)!
    return { runId, sequence }
  }
  expect(resolved.reuse).toHaveLength(2)
  expect(resolved.reuse).toContainEqual({ belief: answer, operationId: "reuse", judgment: judgmentOf(asked.events), resultIndex: 0, outputIndex: 0, ticketId: second.id })
  // An assessment without outputs is a use too. It has no Ticket.
  expect(resolved.reuse).toContainEqual(expect.objectContaining({ operationId: "silent", resultIndex: 0, outputIndex: null, ticketId: null }))
  expect(resolved.sources.map(({ id }) => id)).toContain("S-human-resolution-T-ask-0-0")
  expect(beliefsOf(resolved)).toEqual(expect.arrayContaining(keys([answer, later[0], later[1], left])))
  expect(beliefsOf(resolved)).not.toContain(beliefKey(later[2]))

  // The other way round: the later Ticket rests on the answer, and the answer on the first Ticket.
  const back = await reader.resolve({ ticketId: second.id })
  expect(back.tickets.map(({ ticket: { id } }) => id).sort()).toEqual([ticket.id, second.id].sort())
  expect(back.reuse).toEqual([])
  expect(back.sources.map(({ id }) => id).sort()).toEqual(["S-evidence", "S-human-resolution-T-ask-0-0", "S-later"])
  // Forward only one step. What rests on the second Ticket is found from the second Ticket.
  expect((await reader.resolve({ belief: answer })).tickets.map(({ ticket: { id } }) => id)).toEqual([ticket.id])
})

test("a read that served several Seeds is not said to belong to one of them", async () => {
  const { core, judge } = await start()
  const [one, two, both, idle] = (await admitEvidence(core, "evidence", 4)).changes.map(({ after }) => after) as [BeliefRef, BeliefRef, BeliefRef, BeliefRef]
  const { events } = await judge("batch", [one, two], async reads => {
    const [ofOne, ofTwo, ofBoth] = (await open(reads, [one, two, both, idle])) as [TraceRef, TraceRef, TraceRef]
    return [covered(one, inferring([one, both], [ofOne, ofBoth], "First")), covered(two, inferring([two], [ofTwo, ofBoth], "Second"))]
  })
  const viewOf = (output?: { resultIndex: number; outputIndex: number }) =>
    new Map(evidenceUses(events, output).map(({ record, stage, attribution }) => ["belief" in record ? beliefKey(record.belief) : "", [stage, attribution]]))
  const all = viewOf()
  expect(all.get(beliefKey(one))).toEqual(["adopted", [{ seed: one }]])
  expect(all.get(beliefKey(both))).toEqual(["adopted", [{ seed: one }]])
  expect(all.get(beliefKey(idle))).toEqual(["opened", "unknown"])
  // For the second question alone, the same record was only opened, by a read that both name.
  const second = viewOf({ resultIndex: 1, outputIndex: 0 })
  expect(second.get(beliefKey(both))).toEqual(["opened", "unknown"])
  expect(second.get(beliefKey(two))).toEqual(["adopted", [{ seed: two }]])
})

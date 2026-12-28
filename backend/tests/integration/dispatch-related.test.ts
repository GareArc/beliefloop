import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import {
  type Approved,
  type CandidateReview,
  type CandidateReviewer,
  type Id,
  type Investigator,
  type LifecycleManager,
  OperationError,
  OperationErrorCode,
  type Resolution,
  SeedStatus,
  TraceEventName,
} from "@beliefloop/contracts"
import { traceReads } from "../../src/modules/trace"
import { SimulatedRead } from "../doubles/cognitive-read"
import { approve, type Decide, recheck, RecordingTickets, suppress } from "../doubles/tickets"
import { admitEvidence } from "../simulated-services"
import { accepted, fakeVendor, status } from "../unit/models/support"
import { arrange, type Arranged, whileTimePasses } from "./dispatch-support"

// Several private questions that rest on the same evidence: which reviews may run at once, and what each one is given to
// compare with. SIMULATED judgments and reviews, so this shows order and recovery, not whether two questions are alike.
setDefaultTimeout(30_000)

const vendor = fakeVendor()
beforeEach(() => void vendor.reply(...Array.from({ length: 30 }, () => accepted())))

let current: Arranged[] = []
afterEach(async () => {
  for (const arranged of current.reverse()) await arranged.end()
  current = []
})

const questionOf = ({ candidate, recorded }: CandidateReview) => {
  const output = recorded.record.results[candidate.output.resultIndex]!.outputs[candidate.output.outputIndex]!
  return output.type === "review" ? output.intent.question : ""
}
// Suppresses a question that an open Ticket asks in the same words, as a stand-in for the judgment of the model.
const sameWords: Decide = (input, reads) => {
  const repeated = input.related!.find(({ question }) => question === questionOf(input))
  return repeated ? { ...suppress(input, reads), repeats: repeated.id } as ReturnType<Decide> : approve(input, reads)
}

type Seen = { question: string; related: Id[]; beside: string[] }

// Admits evidence and lets the Investigator ask these questions about each Belief of it.
async function start(questions: string[], decide: Decide = sameWords, options: Partial<Parameters<typeof arrange>[0]> = {}) {
  const seen: Seen[] = []
  const running = new Set<string>()
  let core: LifecycleManager & ConstructorParameters<typeof SimulatedRead>[0]
  const asking = (): Investigator => ({
    async investigate(unit, context) {
      const reads = traceReads(new SimulatedRead(core), context)
      const results = await Promise.all(
        unit.seeds.map(async seed => {
          const { trace } = await reads.get(seed)
          const basis = { source_refs: [], premise_refs: [seed], reason: "Simulated" }
          const outputs = questions.map(question => ({ type: "review" as const, classification: "open_question" as const, intent: { target: { ref: seed }, question, reason: "Simulated", delivery: "board" as const }, basis, reads: [trace] }))
          return { seed, status: SeedStatus.Covered, outputs }
        }),
      )
      return (await context.trace.recordJudgment(unit, { results })).record
    },
  })
  const watching = (reviewer: CandidateReviewer): CandidateReviewer => ({
    async review(input, context) {
      const { belief_id } = input.recorded.record.results[input.candidate.output.resultIndex]!.seed
      seen.push({ question: questionOf(input), related: input.related!.map(({ id }) => id), beside: [...running].filter(other => other === belief_id) })
      running.add(belief_id)
      try {
        await Bun.sleep(5)
        return await reviewer.review(input, context)
      } finally {
        running.delete(belief_id)
      }
    },
  })
  const open = async (more: Partial<Parameters<typeof arrange>[0]> = {}) => {
    const arranged = await arrange({ vendorUrl: vendor.url, around: asking, aroundReviewer: watching, decide, ...options, ...more })
    current.push(arranged)
    return arranged
  }
  const arranged = await open()
  core = arranged.core
  const windowEnds = () => arranged.clock.advance(arranged.settings.candidates.quietMs)
  const states = async () => (await arranged.candidates()).map(({ state }) => state)
  return { ...arranged, open, seen, windowEnds, states }
}

const asked = (tickets: RecordingTickets) => tickets.all().map(({ ticket }) => ticket.question)

test("questions on the same evidence are reviewed one after another, and a repetition names the Ticket that it repeats", async () => {
  const { core, runtime, tickets, seen, windowEnds, candidates, runsOf } = await start(["Which limit holds?", "Which limit holds?", "Can the scanner cope?"])
  await admitEvidence(core, "evidence")
  await runtime.drain()
  windowEnds()
  expect(await runtime.drain()).toMatchObject({ failed: 0, pending: 0, waitingCandidates: 0 })

  // The question about something else on the same evidence is published as well.
  expect(asked(tickets)).toEqual(["Which limit holds?", "Can the scanner cope?"])
  const [first] = tickets.all().map(({ ticket }) => ticket)
  expect(await candidates()).toMatchObject([{ state: "published" }, { state: "suppressed", ticketId: null }, { state: "published" }])
  expect(seen).toEqual([
    { question: "Which limit holds?", related: [], beside: [] },
    { question: "Which limit holds?", related: [first!.id], beside: [] },
    { question: "Can the scanner cope?", related: [first!.id], beside: [] },
  ])
  const [events] = await runsOf(`review-${first!.candidate.operationId}-0-1-1`)
  expect(events!.find(({ name }) => name === TraceEventName.DispositionRecorded)!.data).toMatchObject({ decision: "suppress", repeats: first!.id })
})

test("two processes never review two of them at once, and unrelated questions do not wait for each other", async () => {
  const first = await start(["Which limit holds?", "Which limit holds?", "Can the scanner cope?"])
  await admitEvidence(first.core, "evidence", 2)
  await first.runtime.drain()
  const second = await first.open({ databaseUrl: first.databaseUrl, clock: first.clock, tickets: first.tickets })
  first.windowEnds()
  await whileTimePasses(first as unknown as Arranged, Promise.all([first.runtime.drain(), second.runtime.drain()]))
  expect(first.seen).toHaveLength(6)
  expect(first.seen.flatMap(({ beside }) => beside)).toEqual([])
  // Two Beliefs, so each question once per Belief, and no Ticket about one is offered for the other.
  expect(asked(first.tickets).sort()).toEqual(["Can the scanner cope?", "Can the scanner cope?", "Which limit holds?", "Which limit holds?"])
  expect((await first.states()).filter(state => state === "suppressed")).toHaveLength(2)
  expect(Math.max(...first.seen.map(({ related }) => related.length))).toBe(1)
})

test.each<[string, Decide]>([
  ["explained away", suppress],
  ["not settled", recheck],
])("a question is not lost when the earlier one is %s", async (_, ofFirst) => {
  let reviews = 0
  const { core, runtime, tickets, windowEnds, states } = await start(["Which limit holds?", "Which limit holds?"], (input, reads) => (++reviews === 1 ? ofFirst : sameWords)(input, reads))
  await admitEvidence(core, "evidence")
  await runtime.drain()
  windowEnds()
  await runtime.drain()
  expect(asked(tickets)).toEqual(["Which limit holds?"])
  expect(tickets.all()[0]!.ticket.candidate.output.outputIndex).toBe(1)
  // The one that had to be checked again now meets that Ticket.
  windowEnds()
  await runtime.drain()
  expect(await states()).toEqual(["suppressed", "published"])
  expect(tickets.all()).toHaveLength(1)
})

test("a question is not lost when the review of the earlier one fails for good", async () => {
  const { core, runtime, tickets, windowEnds, states } = await start(["Which limit holds?", "Which limit holds?"])
  await admitEvidence(core, "evidence")
  await runtime.drain()
  vendor.reply(status(400, { error: { message: "no" } }), accepted())
  windowEnds()
  expect(await runtime.drain()).toMatchObject({ failed: 1, pending: 0, waitingCandidates: 0 })
  expect(await states()).toEqual(["unresolved", "published"])
  expect(tickets.all()).toHaveLength(1)
})

test("while an interrupted publication is made up for, the next question waits and then meets its Ticket", async () => {
  const tickets = new (class extends RecordingTickets {
    override async publish(approved: Approved) {
      if (this.handed.length === 0) {
        this.handed.push(approved.approval.disposition.candidate)
        throw new OperationError(OperationErrorCode.Unavailable, "Simulated")
      }
      return super.publish(approved)
    }
  })()
  const arranged = await start(["Which limit holds?", "Which limit holds?"], sameWords, { tickets })
  await admitEvidence(arranged.core, "evidence")
  await arranged.runtime.drain()
  arranged.windowEnds()
  await whileTimePasses(arranged as unknown as Arranged, arranged.runtime.drain())
  expect(await arranged.states()).toEqual(["published", "suppressed"])
  // The first review was not repeated.
  expect(arranged.seen.map(({ related }) => related.length)).toEqual([0, 1])
})

test("a resolved Ticket suppresses nothing", async () => {
  const { core, runtime, tickets, seen, windowEnds } = await start(["Which limit holds?", "Which limit holds?"])
  // As if a person had resolved the first Ticket before the second review.
  const original = tickets.publish.bind(tickets)
  tickets.publish = async approved => {
    const result = await original(approved)
    if (result.status === "published") tickets.resolve({ ticketId: result.ticket.id } as Resolution, { ticketId: result.ticket.id, admission: null })
    return result
  }
  await admitEvidence(core, "evidence")
  await runtime.drain()
  windowEnds()
  await runtime.drain()
  expect(seen.map(({ related }) => related)).toEqual([[], []])
  expect(asked(tickets)).toEqual(["Which limit holds?", "Which limit holds?"])
})

test("a reviewer cannot name a Ticket that it was not given", async () => {
  const inventing: Decide = (input, reads) => ({ ...suppress(input, reads), repeats: "T-invented" }) as ReturnType<Decide>
  const { core, runtime, windowEnds, candidates, runsOf } = await start(["Which limit holds?"], inventing)
  await admitEvidence(core, "evidence")
  await runtime.drain()
  windowEnds()
  expect(await runtime.drain()).toMatchObject({ failed: 1 })
  const [candidate] = await candidates()
  expect(candidate).toMatchObject({ state: "unresolved", reason: expect.stringContaining("not among the related ones") })
  const names = (await runsOf(`review-${candidate!.operationId}-0-0-1`)).flat().map(({ name }) => name)
  expect(names).not.toContain(TraceEventName.DispositionRecorded)
})

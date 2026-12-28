import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import {
  ActorKind,
  type Approved,
  beliefKey,
  type BeliefRef,
  type Candidate,
  Decision,
  type JsonValue,
  OperationError,
  OperationErrorCode,
  TraceEventName,
} from "@beliefloop/contracts"
import { createCandidateStore } from "../../src/infrastructure/postgres/candidate-store"
import { createDispatchStore } from "../../src/infrastructure/postgres/dispatch-store"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { runsLocally } from "../../src/infrastructure/models"
import { createCallAdmission } from "../../src/runtime/budget"
import { approve, type Decide, recheck, RecordingTickets, suppress } from "../doubles/tickets"
import { admitEvidence, commitInternally, retire } from "../simulated-services"
import { accepted, fakeVendor, status } from "../unit/models/support"
import { arrange, type Arranged, whileTimePasses } from "./dispatch-support"
import { Cut, startProxy } from "./proxy"

// A question between its judgment and its Ticket: the quiet window, the final review and the publication.
setDefaultTimeout(20_000)

const vendor = fakeVendor()
const replies = (count: number) => vendor.reply(...Array.from({ length: count }, () => accepted()))
const requests = () => vendor.received.length

let current: Arranged[] = []
const start = async (options: Partial<Parameters<typeof arrange>[0]> = {}) => {
  const arranged = await arrange({ vendorUrl: vendor.url, ...options })
  current.push(arranged)
  return arranged
}
afterEach(async () => {
  for (const arranged of current.reverse()) await arranged.end()
  current = []
})

// One finding, up to its private candidate. `premise` is the evidence, and the target is what was inferred from it.
async function findOne(options: Partial<Parameters<typeof arrange>[0]> = {}) {
  const arranged = await start(options)
  const { changes } = await admitEvidence(arranged.core, "evidence")
  replies(1)
  expect(await arranged.runtime.drain()).toMatchObject({ completed: 1, waitingCandidates: 1 })
  const [candidate] = await arranged.candidates()
  const premise = changes[0]!.belief
  const target = (await arranged.commits()).at(-1)!.commit.changes[0]!.belief
  replies(5)
  const before = requests()
  return {
    ...arranged,
    premise,
    target,
    operationId: candidate!.operationId,
    reviewCalls: () => requests() - before,
    candidate: async () => (await arranged.candidates())[0]!,
    reviewed: async (round: number) => arranged.runsOf(`review-${candidate!.operationId}-0-1-${round}`),
    windowEnds: () => arranged.clock.advance(arranged.settings.candidates.quietMs),
  }
}

test("a question stays private through its quiet window, and is then reviewed once and published once", async () => {
  const { runtime, clock, tickets, settings, candidate, premise, target, operationId, reviewCalls, reviewed, commits, tasks, ...rest } = await findOne()
  const { quietMs } = settings.candidates
  expect(await candidate()).toMatchObject({ state: "waiting", round: 0, dependencies: [premise, target] })
  clock.advance(quietMs - 1)
  expect(await runtime.drain()).toMatchObject({ waitingCandidates: 1 })
  expect([tickets.handed, reviewCalls()]).toEqual([[], 0])

  const committed = (await commits()).length
  clock.advance(1)
  expect(await runtime.drain()).toMatchObject({ failed: 0, pending: 0, waitingCandidates: 0 })
  const [published] = await tickets.findByOperation(operationId)
  expect(published!.ticket).toMatchObject({
    candidate: { operationId, output: { resultIndex: 0, outputIndex: 1 } },
    // The review changes neither the author nor the evidence.
    proposer: { kind: ActorKind.Investigator, id: "investigator" },
    target,
    basis: { premise_refs: [premise] },
  })
  expect(await candidate()).toMatchObject({ state: "published", round: 1, ticketId: published!.ticket.id, reason: null })
  const [run, ...others] = await reviewed(1)
  expect(others).toEqual([])
  expect(published!.ticket.approval.runId).toBe(run![0]!.runId)
  expect((run![0]!.data as any).invocation).toMatchObject({ actor: { kind: ActorKind.Skeptic }, causes: [operationId], budget: { maxModelCalls: settings.reviewLimits.modelCalls } })
  // It searches for what was committed in the window too, so it waits for the index like an investigation.
  const waited = run!.find(({ data }) => (data as any).operation === "projection.wait")!.data as any
  expect(waited.input).toMatchObject({ minWatermark: committed, waitMs: settings.limits.projectionWaitMs })

  // A review creates no Belief, no Seed and no candidate, so nothing reviews it again.
  expect(await commits()).toHaveLength(committed)
  expect(await rest.candidates()).toHaveLength(1)
  const before = await tasks()
  clock.advance(quietMs)
  await runtime.drain()
  expect(await tasks()).toEqual(before)
  expect([tickets.handed.length, reviewCalls()]).toEqual([1, 1])
})

test.each([["the premise"], ["the target"]])("a retirement of %s in the quiet window ends the candidate without a paid review", async what => {
  const { core, runtime, candidate, premise, target, windowEnds, tickets, reviewCalls, seeds } = await findOne()
  const gone = what === "the premise" ? premise : target
  const { changes } = await admitEvidence(core, "newer")
  await retire(core, "retire", gone, changes[0]!.belief)
  await runtime.drain()
  expect(await candidate()).toMatchObject({ state: "outdated", round: 0, reason: expect.stringContaining(beliefKey(gone)) })
  // What replaced it is a Seed of its own, which was investigated at once and gave a candidate of its own.
  expect((await seeds()).find(({ beliefId }) => beliefId === changes[0]!.belief.belief_id)).toMatchObject({ startedAt: expect.any(String) })
  const before = reviewCalls()
  windowEnds()
  await runtime.drain()
  expect(tickets.all().map(({ ticket }) => ticket.basis.premise_refs)).toEqual([[changes[0]!.belief]])
  expect(reviewCalls() - before).toBe(1)
})

test("a premise that is already gone when its review begins costs no review, although the feed showed it too early", async () => {
  const { core, database, runtime, candidate, premise, windowEnds, tickets, reviewCalls } = await findOne()
  await retire(core, "retire", premise)
  // As if the cursor had passed the retirement before the candidate was stored.
  await createDispatchStore(database).advance({ from: 2, to: 3, seeds: [], roles: [], retired: [] })
  windowEnds()
  await runtime.drain()
  expect(await candidate()).toMatchObject({ state: "outdated", round: 1 })
  expect([tickets.handed, reviewCalls()]).toEqual([[], 0])
})

// Retires what `pick` names after the reviewer read it and before the publication.
const retiringDuringReview = (retiring: () => Promise<unknown>, citing: () => BeliefRef[] = () => []): Partial<Parameters<typeof arrange>[0]> => ({
  tickets: new (class extends RecordingTickets {
    override async publish(approved: Approved) {
      await retiring()
      return super.publish(approved)
    }
  })(),
  alsoOpens: citing,
  decide: (input, reads) => {
    const disposition = approve(input, reads)
    if ("basis" in disposition) disposition.basis.premise_refs = [...disposition.basis.premise_refs, ...citing()]
    return disposition
  },
})

test("a premise that is retired between the approval and the publication gives no Ticket and no second review", async () => {
  const found: Awaited<ReturnType<typeof findOne>> = await findOne(retiringDuringReview(() => retire(found.core, "competing", found.premise)))
  found.windowEnds()
  expect(await found.runtime.drain()).toMatchObject({ failed: 0, pending: 0 })
  expect(found.tickets.all()).toEqual([])
  expect(await found.candidate()).toMatchObject({ state: "outdated", round: 1, reason: expect.stringContaining(beliefKey(found.premise)) })
  found.windowEnds()
  await found.runtime.drain()
  expect(found.reviewCalls()).toBe(1)
})

describe("an approval that rests on a retired Belief of its own", () => {
  // The candidate itself is still sound, so only its approval has to be repeated.
  async function withOutdatedApprovals(times: number) {
    let left = times
    const extra: BeliefRef[] = []
    const found: Awaited<ReturnType<typeof findOne>> = await findOne({
      ...retiringDuringReview(
        async () => {
          if (left-- > 0) await retire(found.core, `competing-${left}`, extra.shift()!)
        },
        () => extra.slice(0, 1),
      ),
    })
    // Inferences do not start here, so they lead to no other candidate.
    for (let index = 0; index <= times; index++) {
      const { changes } = await commitInternally(found.core, ActorKind.Dream, `beside-${index}`, found.premise)
      extra.push(changes[0]!.belief)
    }
    return found
  }

  test("is reviewed again after a fresh window", async () => {
    const { runtime, clock, settings, candidate, windowEnds, tickets, reviewed } = await withOutdatedApprovals(1)
    windowEnds()
    await runtime.drain()
    expect(await candidate()).toMatchObject({ state: "waiting", round: 1, quietUntil: new Date(clock.now().getTime() + settings.candidates.quietMs).toISOString() })
    expect(tickets.all()).toEqual([])
    windowEnds()
    await runtime.drain()
    expect(await candidate()).toMatchObject({ state: "published", round: 2 })
    expect([(await reviewed(1)).length, (await reviewed(2)).length]).toEqual([1, 1])
  })

  test("again and again ends visibly without a Ticket", async () => {
    const { runtime, candidate, windowEnds, tickets, tasks, settings } = await withOutdatedApprovals(9)
    for (let round = 0; round < 5; round++) {
      windowEnds()
      await runtime.drain()
    }
    expect(settings.candidates.reviews).toBe(3)
    expect(await candidate()).toMatchObject({ state: "unresolved", round: 3, reason: expect.stringContaining("No review is left") })
    expect(tickets.all()).toEqual([])
    expect((await tasks()).filter(({ review }) => review?.candidate.operationId === "investigate-1-1")).toHaveLength(3)
  })
})

test.each<[string, Decide, object, number]>([
  ["suppressed is final", suppress, { state: "suppressed", round: 1, reason: "Simulated: it is explained" }, 1],
  ["incomplete is tried again a bounded number of times", recheck, { state: "unresolved", round: 3 }, 3],
])("a candidate whose review is %s", async (_, decide, end, reviews) => {
  const { runtime, candidate, windowEnds, tickets, reviewCalls } = await findOne({ decide })
  for (let round = 0; round < 5; round++) {
    windowEnds()
    expect(await runtime.drain()).toMatchObject({ failed: 0, pending: 0 })
  }
  expect(await candidate()).toMatchObject({ ...end, ticketId: null })
  expect([tickets.handed, reviewCalls()]).toEqual([[], reviews])
})

test("a lost answer of the publisher costs neither a second Ticket nor a second review", async () => {
  const tickets = new (class extends RecordingTickets {
    override async publish(approved: Approved) {
      const result = await super.publish(approved)
      if (this.handed.length === 1) throw new OperationError(OperationErrorCode.Unavailable, "Simulated")
      return result
    }
  })()
  const arranged = await findOne({ tickets })
  arranged.windowEnds()
  await whileTimePasses(arranged as Arranged, arranged.runtime.drain())
  expect(tickets.handed).toHaveLength(2)
  expect(tickets.all()).toHaveLength(1)
  expect(await arranged.candidate()).toMatchObject({ state: "published", round: 1, ticketId: tickets.all()[0]!.ticket.id })
  expect(arranged.reviewCalls()).toBe(1)
})

test("two processes that find one due candidate review and publish it once", async () => {
  const first = await findOne()
  const { databaseUrl, clock, tickets } = first
  const second = await start({ databaseUrl, clock, tickets })
  first.windowEnds()
  await whileTimePasses(first as Arranged, Promise.all([first, second].map(({ runtime }) => runtime.drain())))
  expect([tickets.handed.length, first.reviewCalls()]).toEqual([1, 1])
  expect(await first.candidate()).toMatchObject({ state: "published", round: 1 })
})

test("a refused configuration of the reviewer holds up its reviews, and nobody else", async () => {
  const { core, runtime, clock, settings, candidates, tasks } = await start()
  await admitEvidence(core, "evidence")
  replies(1)
  await runtime.drain()
  clock.advance(settings.candidates.quietMs)
  vendor.reply(status(404))
  expect(await runtime.drain()).toMatchObject({ completed: 1, failed: 0, pending: 1, halted: true })

  // Investigations are what a person can start, and nothing holds them up.
  expect(await runtime.isHalted()).toBe(false)
  await admitEvidence(core, "more", 30)
  replies(3)
  expect(await runtime.drain()).toMatchObject({ completed: 4, failed: 0, pending: 1, halted: true })
  expect((await tasks()).filter(({ state }) => state === "pending")).toMatchObject([{ role: "skeptic", attempts: 0 }])
  expect((await candidates())[0]).toMatchObject({ round: 1, ticketId: null })
})

test("a review that fails for good ends its candidate with the reason", async () => {
  const { runtime, candidate, windowEnds, tickets, tasks } = await findOne()
  vendor.reply(status(400, { error: { message: "no" } }))
  windowEnds()
  expect(await runtime.drain()).toMatchObject({ failed: 1, pending: 0, waitingCandidates: 0 })
  const failed = (await tasks()).find(({ state }) => state === "failed")!
  expect(await candidate()).toMatchObject({ state: "unresolved", reason: `Its review failed: ${failed.failure!.message}` })
  expect(tickets.handed).toEqual([])
})

test("a Runtime that is stopped during a window or a review leaves the candidate to the next one", async () => {
  const { runtime, databaseUrl, clock, tickets, windowEnds, candidate } = await findOne()
  runtime.start()
  await runtime.stop()
  windowEnds()
  const second = await start({ databaseUrl, clock, tickets })
  second.runtime.start()
  await second.until("attempt_settled")
  expect(await candidate()).toMatchObject({ state: "published" })
})

describe("an outage", () => {
  const steps: [string, RegExp][] = [
    ["starting the review", /update "candidates" set "state"[^]*"round"/],
    ["recording the disposition", /disposition\.recorded/],
    ["recording the publication", /ticket\.publish/],
    ["concluding the candidate", /update "candidates" set "state"[^]*"ticket_id"/],
    ["settling the task", /update "dispatches" set "state"/],
  ]
  const cases = steps.flatMap(([step, message]) => [Cut.Request, Cut.Answer].map(cut => [step, cut, message] as const))

  test.each(cases)("while %s (lost %s) gives one Ticket", async (step, cut, message) => {
    const direct = await findOne()
    const proxy = await startProxy(direct.databaseUrl)
    const { clock, tickets, settings } = direct
    const { runtime, until } = await start({ databaseUrl: proxy.url, clock, tickets })
    direct.windowEnds()
    proxy.break(cut, message)
    runtime.start()
    await Promise.race([until("dispatch_interrupted"), until("run_end_not_recorded"), until("attempt_settled")])
    proxy.repair()
    while (!["published", "unresolved", "outdated"].includes((await direct.candidate()).state)) {
      if (!clock.isWaitingFor(settings.reviewLimits.timeoutMs)) clock.advance(settings.pollMs)
    }
    expect(await direct.candidate()).toMatchObject({ state: "published", round: 1 })
    expect(tickets.all()).toHaveLength(1)
    // Only a disposition that was not stored is paid for again. A cut before the commit of its transaction undoes it.
    expect(direct.reviewCalls()).toBe(step.includes("disposition") ? 2 : 1)
    proxy.stop()
  })
})

test("only the holder of a review records its disposition, and only one", async () => {
  const { database, clock, operationId, windowEnds } = await findOne()
  windowEnds()
  const store = createDispatchStore(database)
  expect(await store.startReviews(clock.now())).toBe(1)
  expect(await store.startReviews(clock.now())).toBe(0)
  const claim = () => store.claim({ now: clock.now(), leaseEnd: new Date(clock.now().getTime() + 1_000) })
  const first = await claim()
  expect(first).toMatchObject({ role: ActorKind.Skeptic, causes: [operationId], unit: { seeds: [] }, review: { round: 1 } })
  clock.advance(1_000)
  const second = await claim()

  const { taskId } = first!
  const tracesOf = (owner: typeof first) => store.tracesOf(owner!, createCallAdmission(model => !runsLocally(model)))
  const candidate: Candidate = { operationId, output: { resultIndex: 0, outputIndex: 1 } }
  const data: JsonValue = { decision: Decision.Recheck, candidate: candidate as any, reason: "Simulated", reads: [] }
  const event = { timestamp: clock.now().toISOString(), name: TraceEventName.DispositionRecorded, links: [], data }
  const late = tracesOf(first).append({ runId: "run-1", taskId }, event)
  await expect(late).rejects.toMatchObject({ code: OperationErrorCode.Cancelled })
  expect(await tracesOf(second).append({ runId: "run-2", taskId }, event)).toMatchObject({ runId: "run-2" })
  await expect(tracesOf(second).append({ runId: "run-2", taskId }, event)).rejects.toMatchObject({ code: OperationErrorCode.AlreadyDecided })
  expect((await createPostgresTraceStore(database).findRun("run-2"))!.events).toHaveLength(1)

  // A round that is over changes nothing any more.
  const candidates = createCandidateStore(database)
  const outcome = { state: "waiting", quietUntil: clock.now(), reason: "Simulated" } as const
  expect(await candidates.conclude({ candidate, round: 1 }, outcome)).toBe(true)
  expect(await candidates.conclude({ candidate, round: 1 }, { state: "published", ticketId: "T-1" })).toBe(false)
  expect(await candidates.find(candidate)).toMatchObject({ state: "waiting", ticketId: null })
})

test("a reviewer cannot record a judgment in the run of its review", async () => {
  const { runtime, candidate, windowEnds, commits, reviewed } = await findOne({
    aroundReviewer: () => ({
      async review({ recorded }, context) {
        const { results } = recorded.record
        await context.trace.recordJudgment({ seeds: results.map(({ seed }) => seed), minWatermark: 0 }, { results })
        throw new Error("A judgment was recorded")
      },
    }),
  })
  const before = (await commits()).length
  windowEnds()
  expect(await runtime.drain()).toMatchObject({ failed: 1 })
  expect(await candidate()).toMatchObject({ state: "unresolved" })
  expect(await commits()).toHaveLength(before)
  expect((await reviewed(1)).flat().map(({ name }) => name)).not.toContain(TraceEventName.JudgmentRecorded)
})

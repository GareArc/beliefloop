import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { type SQL, sql } from "drizzle-orm"
import { ActorKind, type BeliefRef, type Investigator, type JsonValue, OperationErrorCode, type TraceEvent, TraceEventName } from "@beliefloop/contracts"
import { DEFAULT_SETTINGS } from "../../src/composition"
import { runsLocally } from "../../src/infrastructure/models"
import { createDispatchStore } from "../../src/infrastructure/postgres/dispatch-store"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { createCallAdmission } from "../../src/runtime/budget"
import { ControlledClock } from "../clock"
import { as } from "../contract/examples"
import { admitEvidence } from "../simulated-services"
import { accepted, fakeVendor } from "../unit/models/support"
import { arrange, type Arranged, storeTask, whileTimePasses } from "./dispatch-support"

setDefaultTimeout(15_000)

const vendor = fakeVendor()
const replies = (count: number) => vendor.reply(...Array.from({ length: count }, () => accepted()))
const requests = () => vendor.received.length

let current: Arranged[] = []
// A failed test must not leave a worker held, or stopping its process would wait for ever.
let gates: Gate[] = []
const start = async (options: Partial<Parameters<typeof arrange>[0]> = {}) => {
  const arranged = await arrange({ vendorUrl: vendor.url, ...options })
  current.push(arranged)
  return arranged
}
afterEach(async () => {
  for (const gate of gates) gate.open()
  gates = []
  for (const arranged of current.reverse()) await arranged.end()
  current = []
})

// Holds every attempt that reaches it, until it opens. It stands for a process that the machine suspended.
class Gate {
  private arrivals = 0
  private readonly watchers = new Set<() => void>()
  private readonly opened = Promise.withResolvers<void>()

  constructor() {
    gates.push(this)
  }

  async pass(): Promise<void> {
    this.arrivals += 1
    for (const look of this.watchers) look()
    await this.opened.promise
  }

  untilArrived(count = 1): Promise<void> {
    return new Promise(resolve => {
      const look = () => {
        if (this.arrivals < count) return
        this.watchers.delete(look)
        resolve()
      }
      this.watchers.add(look)
      look()
    })
  }

  open(): void {
    this.opened.resolve()
  }
}

const beforeInvestigating = (gate: Gate) => ({ investigate }: Investigator): Investigator => ({
  async investigate(unit, context) {
    await gate.pass()
    return investigate(unit, context)
  },
})

const beforeRecording = (gate: Gate) => ({ investigate }: Investigator): Investigator => ({
  investigate: (unit, context) =>
    investigate(unit, {
      ...context,
      trace: {
        ...context.trace,
        async recordJudgment(...input) {
          await gate.pass()
          return context.trace.recordJudgment(...input)
        },
      },
    }),
})

type Runs = TraceEvent[][]
const ONE_CALL = { limits: { ...DEFAULT_SETTINGS.limits, modelCalls: 1 } }
const endOf = (events: TraceEvent[]) => events.find(({ name }) => name === TraceEventName.RunEnded)?.data as any
const decidingRuns = (runs: Runs) => runs.filter(events => events.some(({ name }) => name === TraceEventName.JudgmentRecorded))

// A second process, whose clock is past the lease of the first one.
async function takeOver(first: Arranged, options: Partial<Parameters<typeof arrange>[0]> = {}) {
  const { databaseUrl, tickets, settings } = first
  const clock = new ControlledClock()
  clock.advance(settings.limits.timeoutMs * 2)
  return start({ databaseUrl, tickets, clock, ...options })
}

const dispatchOne = (arranged: Arranged) => admitEvidence(arranged.core, "evidence").then(() => arranged.runtime.drain())

test.each([
  ["before its model call", beforeInvestigating, 1],
  ["before it records its judgment", beforeRecording, 2],
] as const)(
  "a worker suspended %s, whose task was taken over, neither spends nor decides when it wakes up",
  async (_, suspend, sent) => {
    const asleep = new Gate()
    const first = await start({ around: suspend(asleep) })
    replies(2)
    const before = requests()
    const drained = dispatchOne(first)
    await asleep.untilArrived()

    const holding = new Gate()
    const second = await takeOver(first, { around: beforeInvestigating(holding) })
    const taken = second.runtime.drain()
    await holding.untilArrived()

    asleep.open()
    await first.until("claim_lost")
    holding.open()
    expect(await taken).toMatchObject({ completed: 1, failed: 0 })
    await whileTimePasses(first, drained)

    expect(requests() - before).toBe(sent)
    const [task] = await second.tasks()
    expect(task).toMatchObject({ state: "completed", attempts: 2 })
    const runs = await second.runsOf(task!.taskId)
    expect(runs.map(events => endOf(events)?.status)).toEqual(["cancelled", "completed"])
    expect(endOf(runs[0]!).failure.code).toBe(OperationErrorCode.Cancelled)
    expect(decidingRuns(runs)).toEqual([runs[1]!])
    expect(await second.commits()).toHaveLength(2)
  },
)

test("a person who takes over a suspended worker's task with one call left spends it once, and a replay spends nothing", async () => {
  const asleep = new Gate()
  const first = await start({ around: beforeInvestigating(asleep), settings: ONE_CALL })
  replies(2)
  const before = requests()
  const drained = dispatchOne(first)
  await asleep.untilArrived()
  const [held] = await first.tasks()
  const { taskId, seeds } = held!

  const unavailable = { code: OperationErrorCode.Unavailable }
  await expect(first.investigate(taskId, seeds)).rejects.toMatchObject(unavailable)

  const person = await takeOver(first, { settings: first.settings })
  const other: BeliefRef = { belief_id: "B-other" }
  await expect(person.investigate(taskId, [other])).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput, message: "Runtime assigned other seeds to this task" })
  await person.investigate(taskId, seeds)
  expect(await person.tasks()).toMatchObject([{ state: "completed", claim: null }])

  asleep.open()
  await first.until("claim_lost")
  await whileTimePasses(first, drained)
  await person.investigate(taskId, seeds)
  expect(requests() - before).toBe(1)
  const runs = await person.runsOf(taskId)
  expect(decidingRuns(runs)).toHaveLength(1)
  expect(endOf(runs[0]!).failure.code).toBe(OperationErrorCode.Cancelled)
})

// Two processes with one task ID that Runtime does not know.
async function twoPeople(settings: Partial<typeof DEFAULT_SETTINGS> = {}) {
  const gate = new Gate()
  const first = await start({ around: beforeInvestigating(gate), settings })
  const second = await start({ around: beforeInvestigating(gate), settings, databaseUrl: first.databaseUrl, clock: first.clock, tickets: first.tickets })
  const { changes } = await admitEvidence(first.core, "evidence", 2)
  const [one, other] = changes.map(({ belief }) => [belief]) as [BeliefRef[], BeliefRef[]]
  replies(2)
  const before = requests()
  return {
    first,
    one,
    other,
    sent: () => requests() - before,
    async together(seeds: BeliefRef[]) {
      const both = Promise.allSettled([first.investigate("manual-1", one), second.investigate("manual-1", seeds)])
      await gate.untilArrived(2)
      gate.open()
      const settled = await both
      expect(settled.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"])
      expect(decidingRuns(await first.runsOf("manual-1"))).toHaveLength(1)
      expect(await first.commits()).toHaveLength(2)
      const loser = settled.findIndex(({ status }) => status === "rejected")
      return { code: (settled[loser] as PromiseRejectedResult).reason.code, winning: loser === 0 ? seeds : one }
    },
  }
}

test.each([["the same seeds", true], ["different seeds", false]])(
  "two people who investigate one task with %s and one call left send one request",
  async (_, same) => {
    const { first, one, other, sent, together } = await twoPeople(ONE_CALL)
    const { code, winning } = await together(same ? one : other)
    expect(code).toBe(OperationErrorCode.BudgetExhausted)
    await first.investigate("manual-1", winning)
    const losing = winning === one ? other : one
    await expect(first.investigate("manual-1", losing)).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
    expect(sent()).toBe(1)
    expect(await first.tasks()).toEqual([])
  },
)

test("two people with calls to spare still get one decision, and the later one learns of it", async () => {
  const { first, one, other, sent, together } = await twoPeople()
  const { code, winning } = await together(other)
  expect(code).toBe(OperationErrorCode.AlreadyDecided)
  await first.investigate("manual-1", winning)
  expect(sent()).toBe(2)
  expect(one).not.toEqual(other)
})

test("a person who stops gives the task back as it was", async () => {
  const gate = new Gate()
  const arranged = await start({ around: beforeInvestigating(gate) })
  const seeds = await storeOne(arranged)
  const stop = new AbortController()
  const stopped = Promise.allSettled([arranged.investigate("task-1", seeds, stop.signal)])
  await gate.untilArrived()
  expect(await arranged.tasks()).toMatchObject([{ claim: expect.any(String) }])
  stop.abort()
  gate.open()
  expect(await stopped).toMatchObject([{ status: "rejected", reason: { code: OperationErrorCode.Cancelled } }])
  expect(await arranged.tasks()).toMatchObject([{ state: "pending", attempts: 0, claim: null, failure: null }])
  replies(1)
  expect(await arranged.runtime.drain()).toMatchObject({ completed: 1 })
  expect(await arranged.tasks()).toMatchObject([{ state: "completed", attempts: 1 }])
})

async function storeOne({ core, database, clock }: Arranged): Promise<BeliefRef[]> {
  const { changes } = await admitEvidence(core, "evidence")
  const seeds = [changes[0]!.belief]
  const task = { taskId: "task-1", unit: { seeds, minWatermark: 1 }, causes: ["evidence"] }
  // As if Runtime had read the feed and started the Seed.
  await createDispatchStore(database).advance({ from: 0, to: 1, seeds: [], roles: [], retired: [] })
  await storeTask(database, task, clock.now())
  return seeds
}

const PAID = "vendor/m"
const LOCAL = "transformers.js/Xenova/multilingual-e5-small"
const cancelled = { code: OperationErrorCode.Cancelled }
const run = (runId: string, taskId = "task-1") => ({ runId, taskId })

// The store alone, with one claimed task whose lease lasts a second. Its first run allows two calls.
async function claimOne() {
  const arranged = await start()
  const { database, clock } = arranged
  await storeOne(arranged)
  const store = createDispatchStore(database)
  const tracesOf = (taskId: string, claim: string | null) =>
    store.tracesOf({ taskId, claim }, createCallAdmission(model => !runsLocally(model)))
  const times = () => ({ now: clock.now(), leaseEnd: new Date(clock.now().getTime() + 1_000) })
  const event = (name: string, data: JsonValue) => ({ timestamp: clock.now().toISOString(), name, links: [], data })
  const begin = (runId: string, maxModelCalls: number, taskId = "task-1") => {
    const invocation = { taskId, causes: [], ...as(ActorKind.Investigator), budget: { maxTokens: 1, maxModelCalls, timeoutMs: 1 } }
    return createPostgresTraceStore(database).append(run(runId, taskId), event(TraceEventName.RunStarted, { invocation }))
  }
  const startOf = (callId: string, model: string) =>
    event(TraceEventName.CallStarted, { callId, operation: "model", input: null, model: { model, profile: "any", attempt: 1, purpose: null } })
  const judgment = event(TraceEventName.JudgmentRecorded, { operationId: "task-1", results: [] })
  const { claim } = (await store.claim(times()))!
  await begin("run-1", 2)
  return { database, clock, store, tracesOf, times, begin, startOf, judgment, holder: tracesOf("task-1", claim) }
}

// Runs `statement` in a transaction that stays open until `end`.
async function hold({ transaction }: Arranged["database"], statement: SQL) {
  const held = Promise.withResolvers<void>()
  const released = Promise.withResolvers<void>()
  const done = transaction(async queries => {
    await queries.execute(statement)
    held.resolve()
    await released.promise
  })
  await Promise.race([held.promise, done])
  return { end: () => (released.resolve(), done) }
}

async function untilOneWaitsForALock({ db }: Arranged["database"]) {
  const waiting = sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`
  while ((await db.execute(waiting)).length === 0) await Bun.sleep(5)
}

// The database can finish a transaction long after its caller gave up.
test.each([["model call"], ["judgment"]])("nobody takes a task over between the check of a slow %s and its commit", async kind => {
  const { database, clock, store, times, holder, startOf, judgment } = await claimOne()
  const blocker = await hold(database, sql`select 1 from trace_runs where run_id = 'run-1' for update`)
  const late = kind === "judgment" ? holder.appendJudgment(run("run-1"), judgment) : holder.append(run("run-1"), startOf("1", PAID))
  await untilOneWaitsForALock(database)
  clock.advance(1_000)
  expect(await store.claim(times())).toBeNull()
  await blocker.end()
  expect(await late).toMatchObject({ runId: "run-1" })
  expect(await store.claim(times())).toMatchObject({ taskId: "task-1", attempts: 2 })
})

test("a model call and a judgment that arrive during a takeover are refused once it is stored", async () => {
  const { database, holder, startOf, judgment } = await claimOne()
  const takeover = await hold(database, sql`update dispatches set claim = 'another' where task_id = 'task-1'`)
  const late = Promise.allSettled([holder.append(run("run-1"), startOf("1", PAID)), holder.appendJudgment(run("run-1"), judgment)])
  await untilOneWaitsForALock(database)
  await takeover.end()
  const refused = { status: "rejected", reason: cancelled }
  expect(await late).toMatchObject([refused, refused])
  expect((await createPostgresTraceStore(database).findRun("run-1"))!.events).toHaveLength(1)
})

test("the original run fixes how many calls may cost, and only the holder of a task may make them or decide", async () => {
  const { database, tracesOf, times, begin, holder, startOf, judgment } = await claimOne()
  await holder.append(run("run-1"), startOf("1", LOCAL))
  await holder.append(run("run-1"), startOf("2", PAID))
  // The retry starts with the one call that is left, as `resume` gives it.
  await begin("run-2", 1)
  await holder.append(run("run-2"), startOf("1", PAID))
  await expect(holder.append(run("run-2"), startOf("3", PAID))).rejects.toMatchObject({ code: OperationErrorCode.BudgetExhausted })
  await holder.append(run("run-2"), startOf("4", LOCAL))

  const stranger = tracesOf("task-1", "another")
  await expect(stranger.append(run("run-3"), startOf("1", PAID))).rejects.toMatchObject(cancelled)
  await expect(stranger.appendJudgment(run("run-3"), judgment)).rejects.toMatchObject(cancelled)
  expect(await holder.appendJudgment(run("run-2"), judgment)).toMatchObject({ runId: "run-2" })
  expect(await holder.appendJudgment(run("run-2"), judgment)).toBeNull()

  // Without a row a person owns the task, until Runtime stores one under the same ID.
  const person = tracesOf("manual-1", null)
  await begin("run-4", 1, "manual-1")
  await person.append(run("run-4", "manual-1"), startOf("1", PAID))
  const unit = { seeds: [{ belief_id: "B-1" }], minWatermark: 1 }
  await storeTask(database, { taskId: "manual-1", unit, causes: [] }, times().now)
  await expect(person.appendJudgment(run("run-4", "manual-1"), judgment)).rejects.toMatchObject(cancelled)
})

import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { type Approved, createsOf, type Investigator, MutationStatus, ReadStatus } from "@beliefloop/contracts"
import { DEFAULT_SETTINGS } from "../../src/composition"
import { createDispatchStore } from "../../src/infrastructure/postgres/dispatch-store"
import { DispatchState, type Settlement } from "../../src/runtime/dispatch-store"
import { ControlledClock } from "../clock"
import { RecordingTickets } from "../doubles/tickets"
import { admitEvidence, SIMULATED_KEY } from "../simulated-services"
import { accepted, fakeVendor } from "../unit/models/support"
import { Boundary, type ProcessOptions } from "./dispatch-process"
import { arrange, type Arranged, storeTask, whileTimePasses } from "./dispatch-support"
import { Cut, startProxy } from "./proxy"
import { spawnApp } from "./spawn-app"

const ONE_CALL_SPENT = DEFAULT_SETTINGS.limits.modelCalls - 1
const DOCKER_GRACE_SECONDS = 20
setDefaultTimeout(15_000)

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

describe("a claim", () => {
  const settlements: Settlement[] = [
    { state: DispatchState.Completed },
    { state: DispatchState.Failed, failure: { code: "refused", message: "Late", retryable: false } },
    { state: DispatchState.Pending, claimableAt: new Date(0), failure: null, countsAttempt: true },
    { state: DispatchState.Pending, claimableAt: new Date(0), failure: null, countsAttempt: false },
  ]
  async function claimTwice() {
    const { core, database, clock, tasks } = await start()
    const store = createDispatchStore(database)
    const { changes } = await admitEvidence(core, "evidence")
    const unit = { seeds: [changes[0]!.belief], minWatermark: 1 }
    await storeTask(database, { taskId: "task-1", unit, causes: ["evidence"] }, clock.now())
    const claim = () => store.claim({ now: clock.now(), leaseEnd: new Date(clock.now().getTime() + 1_000) })
    const first = await claim()
    clock.advance(999)
    expect(await claim()).toBeNull()
    clock.advance(1)
    const second = await claim()
    expect(second).toMatchObject({ taskId: "task-1", unit, causes: ["evidence"], attempts: 2, failure: null })
    return { store, first: first!, second: second!, tasks }
  }

  test.each(settlements.map((settlement, index) => [settlement.state, index, settlement] as const))(
    "that ran out cannot make its task %s (%i)",
    async (_, __, settlement) => {
      const { store, first, second, tasks } = await claimTwice()
      const before = await tasks()
      expect(await store.settle(first, settlement)).toBe(false)
      expect(await tasks()).toEqual(before)
      expect(await store.settle(second, settlement)).toBe(true)
      expect(await store.settle(second, settlement)).toBe(false)
    },
  )
})

test("two processes that flush and claim together create and run each task once", async () => {
  const first = await start()
  const { databaseUrl, clock, tickets } = first
  const second = await start({ databaseUrl, clock, tickets })
  await admitEvidence(first.core, "many", 100)
  replies(10)
  const before = requests()
  const drained = await whileTimePasses(first, Promise.all([first, second].map(({ runtime }) => runtime.drain())))
  expect(drained.map(({ completed }) => completed).reduce((a, b) => a + b)).toBe(10)
  expect(await first.tasks()).toHaveLength(10)
  expect((await first.tasks()).every(({ attempts, state }) => attempts === 1 && state === "completed")).toBe(true)
  expect(requests() - before).toBe(10)
  expect(await first.commits()).toHaveLength(11)
})

// With a recorded judgment, the late commit has the same payload. Without one, an owner has nothing to submit.
test("an owner that wakes up after its lease can neither settle the task nor change what the next one did", async () => {
  const suspended = Promise.withResolvers<void>()
  const asleep = Promise.withResolvers<void>()
  const late = Promise.withResolvers<unknown>()
  const around = ({ investigate }: Investigator): Investigator => ({
    investigate: (unit, context) =>
      investigate(unit, {
        ...context,
        trace: {
          ...context.trace,
          async recordJudgment(...input) {
            const recorded = await context.trace.recordJudgment(...input)
            asleep.resolve()
            await suspended.promise
            const { taskId: operation_id, actor, causes } = context
            late.resolve(await first.core.commit({ operation_id, actor, causes, mutations: createsOf(recorded.record) }, context))
            return recorded
          },
        },
      }),
  })
  const first = await start({ around })
  const { databaseUrl, tickets, settings } = first
  await admitEvidence(first.core, "evidence")
  replies(1)
  const before = requests()
  const drained = first.runtime.drain()
  await asleep.promise
  const [held] = await first.tasks()
  const { limits, graceMs } = settings
  expect(Date.parse(held!.claimableAt) - first.clock.now().getTime()).toBeGreaterThan(limits.timeoutMs + 2 * graceMs)

  const clock = new ControlledClock()
  clock.advance(settings.limits.timeoutMs * 2)
  const second = await start({ databaseUrl, tickets, clock })
  expect(await second.runtime.drain()).toMatchObject({ completed: 1 })
  const settled = { tasks: await second.tasks(), commits: await second.commits() }
  expect(settled.tasks).toMatchObject([{ state: "completed", attempts: 2 }])

  suspended.resolve()
  expect(await late.promise).toEqual({ status: MutationStatus.Committed, commit: settled.commits[1]!.commit })
  expect(await drained).toMatchObject({ completed: 0, failed: 0 })
  expect(first.events("claim_lost")).toHaveLength(1)
  expect({ tasks: await second.tasks(), commits: await second.commits() }).toEqual(settled)
  expect(requests() - before).toBe(1)
})

describe("an outage", () => {
  const steps: [string, RegExp][] = [
    ["reading the cursor", /from "dispatch_cursor"/],
    ["reading the feed", /from "commits"/],
    ["reading the news in", /update "dispatch_cursor"/],
    ["committing the news", /\bcommit\b/],
    ["starting Seeds", /insert into "dispatches"/],
    ["claiming", /update "dispatches" set "claim|for update skip locked/],
    ["reading earlier runs", /from "trace_runs"/],
    ["recording the start of the run", /run\.started/],
    ["starting the model call", /pg_advisory_xact_lock/],
    ["recording the judgment", /judgment\.recorded/],
    ["committing", /insert into "commits"/],
    ["storing the candidates", /insert into "candidates"/],
    ["recording the end of the run", /run\.ended/],
    ["completing", /update "dispatches" set "state"/],
  ]
  const cases = steps.flatMap(([step, message]) => [Cut.Request, Cut.Answer].map(cut => [step, cut, message] as const))

  test.each(cases)("while %s (lost %s) loses nothing and repeats no effect", async (_, cut, message) => {
    const direct = await start()
    const proxy = await startProxy(direct.databaseUrl)
    const { clock, tickets, settings } = direct
    await admitEvidence(direct.core, "evidence")
    clock.advance(settings.batch.maxAgeMs)
    const { runtime, until, events } = await start({ databaseUrl: proxy.url, clock, tickets })
    replies(4)
    const before = requests()
    proxy.break(cut, message)
    runtime.start()
    await Promise.race([
      until("dispatch_interrupted"),
      until("run_end_not_recorded"),
      until("attempt_settled"),
    ])
    proxy.repair()

    // The same process goes on. One poll after another, until the lease of a lost claim has run out too. A run takes
    // real time, and so does the database. So the clock stands still for both, or on a busy machine the lease of an attempt
    // that is well would run out.
    const isSettled = async () => ((await direct.tasks())[0]?.state ?? DispatchState.Pending) !== DispatchState.Pending
    while (!(await isSettled())) {
      if (!proxy.isBusy() && !clock.isWaitingFor(settings.limits.timeoutMs)) clock.advance(settings.pollMs)
    }
    const tasks = await direct.tasks()
    expect(tasks).toMatchObject([{ state: DispatchState.Completed, failure: null }])
    const { taskId, attempts } = tasks[0]!
    expect(attempts).toBeLessThanOrEqual(2)
    // The cursor moved with the tasks. Without that, every later flush would fail on tasks that exist already.
    expect(await direct.cursor()).toBeGreaterThanOrEqual(1)
    expect(await direct.commits()).toHaveLength(2)
    expect(await direct.core.findCommit(taskId)).toMatchObject({ status: ReadStatus.Ok })
    expect(await direct.candidates()).toMatchObject([{ operationId: taskId, state: "waiting" }])
    // What the attempt took from the allowance is stored with the task, so an outage never counts it twice.
    expect((await direct.seeds()).filter(({ startedAt }) => startedAt)).toMatchObject([{ taskId }])
    // Only a decision that was not recorded is inferred again. A cut before the commit of its transaction undoes it.
    const judgmentLost = message.source.includes("judgment")
    expect(requests() - before).toBe(judgmentLost ? 2 : 1)
    // One line per outage, not one per poll.
    expect(events("dispatch_interrupted").length).toBeLessThanOrEqual(1)
    proxy.stop()
  })
})

describe("a commit whose answer was lost", () => {
  // Cuts the connection at the next commit that starts while `work` runs.
  async function afterLosing(cutDuring: "record" | "recordJudgment") {
    const direct = await start()
    const proxy = await startProxy(direct.databaseUrl)
    const { clock, tickets, settings } = direct
    let cuts = 1
    const losing = <T>(work: () => Promise<T>): Promise<T> => {
      if (cuts-- <= 0) return work()
      proxy.break(Cut.Answer, /\bcommit\b/)
      return work().finally(proxy.repair)
    }
    const around = ({ investigate }: Investigator): Investigator => ({
      investigate: (unit, context) => {
        const { trace } = context
        const isModelCall = (event: any) => event.name === "call.started" && event.data.model !== undefined
        return investigate(unit, {
          ...context,
          trace: {
            record: event =>
              cutDuring === "record" && isModelCall(event) ? losing(() => trace.record(event)) : trace.record(event),
            recordJudgment: (...input) =>
              cutDuring === "recordJudgment" ? losing(() => trace.recordJudgment(...input)) : trace.recordJudgment(...input),
          },
        })
      },
    })
    const { runtime, until } = await start({ databaseUrl: proxy.url, clock, tickets, around })
    await admitEvidence(direct.core, "evidence")
    replies(2)
    const before = requests()
    clock.advance(settings.batch.maxAgeMs)
    runtime.start()
    await until("attempt_settled")
    expect(await direct.tasks()).toMatchObject([{ state: "pending", attempts: 1, failure: { code: "unavailable" } }])
    const sentFirst = requests() - before
    while ((await direct.tasks())[0]?.state !== "completed") {
      if (!proxy.isBusy() && !clock.isWaitingFor(settings.limits.timeoutMs)) clock.advance(settings.pollMs)
    }
    const [task] = await direct.tasks()
    expect(task).toMatchObject({ attempts: 2 })
    expect(await direct.commits()).toHaveLength(2)
    const second = (await direct.runsOf(task!.taskId))[1]![0]!.data as any
    proxy.stop()
    return { sentFirst, sent: requests() - before, callsLeft: second.invocation.budget.maxModelCalls }
  }

  test("does not lead to a second inference of a decision", async () => {
    expect(await afterLosing("recordJudgment")).toEqual({ sentFirst: 1, sent: 1, callsLeft: ONE_CALL_SPENT })
  })

  test("sends no model call, and counts it as spent", async () => {
    expect(await afterLosing("record")).toEqual({ sentFirst: 0, sent: 1, callsLeft: ONE_CALL_SPENT })
  })
})

test("a database that goes silent during a poll stops nothing for good", async () => {
  const direct = await start()
  const proxy = await startProxy(direct.databaseUrl)
  const { clock, tickets } = direct
  await admitEvidence(direct.core, "evidence", 100)
  // Long enough for a normal call through the proxy on a slow machine, or the first snapshot alone runs out of time.
  const settings = { databaseCallMs: 1_000 }
  const { core, runtime, until, events } = await start({ databaseUrl: proxy.url, clock, tickets, settings })
  // Opens a connection. One that falls silent while it connects would end by the timeout of the driver instead.
  await core.snapshot()
  replies(10)
  const before = requests()
  // Every connection falls silent at its next message. Only the limit of the call can end the poll.
  proxy.break(Cut.Silence, /./s)
  runtime.start()
  await until("dispatch_interrupted")
  expect(await direct.tasks()).toEqual([])

  proxy.repair()
  while (events("batch_flushed").length === 0) {
    await direct.core.snapshot()
    clock.advance(direct.settings.pollMs)
  }
  await until("attempt_settled", 10)
  expect((await direct.tasks()).map(({ state }) => state)).toEqual(Array(10).fill("completed"))
  expect(requests() - before).toBe(10)
  expect(events("dispatch_interrupted")).toEqual([{ step: "flush", code: "unavailable" }])
  expect(events("dispatch_resumed")).toHaveLength(1)
  proxy.stop()
})

test("a statement that still runs does not hold up the close", async () => {
  const arranged = await start()
  const { db } = arranged.database
  void Promise.allSettled([db.execute(sql`select pg_sleep(60)`)])
  const running = sql`select 1 from pg_stat_activity where datname = current_database() and wait_event = 'PgSleep'`
  while ((await db.execute(running)).length === 0) await Bun.sleep(5)
  current = []
  await arranged.end()
  expect(arranged.events("database_not_closed")).toHaveLength(1)
})

test("an outage of one step is logged once, although the other step works", async () => {
  const { runtime, database, clock, settings, events, until, core, tasks } = await start()
  const rename = (from: string, to: string) => database.db.execute(sql.raw(`alter table ${from} rename to ${to}`))
  await rename("dispatches", "hidden")
  runtime.start()
  await until("dispatch_interrupted")
  for (let poll = 0; poll < 5; poll++) {
    clock.advance(settings.pollMs)
    await core.snapshot()
  }
  await rename("hidden", "dispatches")
  clock.advance(settings.pollMs)
  while (events("dispatch_resumed").length === 0) {
    await tasks()
    clock.advance(settings.pollMs)
  }
  expect(events("dispatch_interrupted")).toEqual([{ step: "work", code: "misconfigured" }])
  expect(events("dispatch_resumed")).toHaveLength(1)
})

describe("a process", () => {
  const tickets = new RecordingTickets()
  const ticketServer = Bun.serve({
    port: 0,
    fetch: async request => Response.json(await tickets.publish((await request.json()) as Approved)),
  })
  afterAll(() => ticketServer.stop(true))
  const spawn = (databaseUrl: string, command: string | string[], options: Partial<ProcessOptions> = {}) => {
    const simulation: ProcessOptions = { vendorUrl: vendor.url, ticketUrl: ticketServer.url.href, ...options }
    const environment = { DATABASE_URL: databaseUrl, [SIMULATED_KEY]: "sk-simulated", SIMULATION: JSON.stringify(simulation) }
    return spawnApp(environment, ["tests/integration/dispatch-process.ts", ...[command].flat()])
  }
  const AFTER_LEASE_MS = 60 * 60 * 1000
  const { quietMs } = DEFAULT_SETTINGS.candidates

  // The quiet window of the one candidate ends between the first process and the others.
  test.each([
    [Boundary.Claim, 1, 1],
    [Boundary.ReviewCall, 2, 1],
    [Boundary.Disposition, 1, 1],
    [Boundary.Publication, 1, 2],
  ])("killed after the %s of a final review publishes one Ticket after a restart", async (diesAfter, calls, handed) => {
    const observer = await start()
    const { databaseUrl } = observer
    tickets.beliefs = observer.core
    await admitEvidence(observer.core, `reviewed-${diesAfter}`.replaceAll(" ", "-"))
    replies(4)
    expect((await spawn(databaseUrl, "drain").exit()).code).toBe(0)
    const [candidate] = await observer.candidates()
    expect(candidate).toMatchObject({ state: "waiting" })
    const before = { requests: requests(), handed: tickets.handed.length }

    await spawn(databaseUrl, "drain", { diesAfter, clockAheadMs: quietMs }).exit()
    expect(await observer.candidates()).toMatchObject([{ state: "reviewing", round: 1, ticketId: null }])
    const { code } = await spawn(databaseUrl, "drain", { clockAheadMs: quietMs + AFTER_LEASE_MS }).exit()
    expect(code).toBe(0)
    const { operationId } = candidate!
    const published = await tickets.findByOperation(operationId)
    expect(published).toHaveLength(1)
    expect(await observer.candidates()).toMatchObject([{ state: "published", round: 1, ticketId: published[0]!.ticket.id }])
    expect(requests() - before.requests).toBe(calls)
    expect(tickets.handed.length - before.handed).toBe(handed)
    const runs = await observer.runsOf(`review-${operationId}-0-1-1`)
    expect(runs.flat().filter(({ name }) => name === "disposition.recorded")).toHaveLength(1)
  }, 30_000)

  test.each([
    [Boundary.Claim, 1],
    [Boundary.ModelCall, 2],
    [Boundary.Judgment, 1],
    [Boundary.Commit, 1],
  ])("killed after the %s continues after a restart", async (diesAfter, calls) => {
    const observer = await start()
    const { databaseUrl } = observer
    await admitEvidence(observer.core, `evidence-${diesAfter}`.replace(" ", "-"), 3)
    replies(2)
    const before = requests()
    const killed = await spawn(databaseUrl, "drain", { diesAfter }).exit()
    expect(killed.output).not.toContain("attempt_settled")
    expect(await observer.tasks()).toMatchObject([{ state: "pending", attempts: 1, claim: expect.any(String) }])

    const restarted = await spawn(databaseUrl, "drain", { clockAheadMs: AFTER_LEASE_MS }).exit()
    expect(restarted).toMatchObject({ code: 0 })
    const [task] = await observer.tasks()
    expect(task).toMatchObject({ state: "completed", attempts: 2 })
    expect(requests() - before).toBe(calls)
    expect(await observer.candidates()).toMatchObject(Array(3).fill({ operationId: task!.taskId, state: "waiting", round: 0 }))
    expect(await observer.commits()).toHaveLength(2)
    const runs = await observer.runsOf(task!.taskId)
    const judgments = runs.flat().filter(({ name }) => name === "judgment.recorded")
    expect(judgments).toHaveLength(1)
    expect((judgments[0]!.data as any).results).toHaveLength(3)
  }, 30_000)

  test("of a person that is killed while it holds a task leaves it to Runtime after its lease", async () => {
    const observer = await start()
    const { databaseUrl, core, database, clock } = observer
    const { changes } = await admitEvidence(core, "evidence")
    const { belief_id } = changes[0]!.belief
    const unit = { seeds: [{ belief_id }], minWatermark: 1 }
    await createDispatchStore(database).advance({ from: 0, to: 1, seeds: [], roles: [], retired: [] })
    await storeTask(database, { taskId: "task-1", unit, causes: ["evidence"] }, clock.now())
    replies(2)
    const before = requests()
    const command = ["investigate", "--task", "task-1", "--seed", belief_id]
    await spawn(databaseUrl, command, { diesAfter: Boundary.ModelCall }).exit()
    expect(await observer.tasks()).toMatchObject([{ state: "pending", attempts: 0, claim: expect.any(String) }])

    expect((await spawn(databaseUrl, "drain", { clockAheadMs: AFTER_LEASE_MS }).exit()).code).toBe(0)
    expect(await observer.tasks()).toMatchObject([{ state: "completed", attempts: 1 }])
    expect(requests() - before).toBe(2)
    const [, second] = await observer.runsOf("task-1")
    expect((second![0]!.data as any).invocation.budget.maxModelCalls).toBe(ONE_CALL_SPENT)
  }, 30_000)

  test("that dies in every attempt ends with a failed task instead of a loop", async () => {
    const observer = await start()
    await admitEvidence(observer.core, "poison")
    const before = requests()
    let clockAheadMs = 0
    const restart = async () => {
      clockAheadMs += AFTER_LEASE_MS
      return spawn(observer.databaseUrl, "drain", { diesAfter: Boundary.Claim, clockAheadMs }).exit()
    }
    for (let attempt = 1; attempt <= 4; attempt++) {
      await restart()
      expect(await observer.tasks()).toMatchObject([{ state: "pending", attempts: attempt }])
    }
    expect((await restart()).code).toBe(1)
    expect(await observer.tasks()).toMatchObject([{ state: "failed", attempts: 5, failure: { code: "budget_exhausted" } }])
    expect(requests()).toBe(before)
  }, 30_000)

  test("gives its claim back at a stop, although the Investigator ignores it and holds a model call open", async () => {
    const observer = await start()
    await admitEvidence(observer.core, "evidence")
    const asked = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<Response>()
    vendor.reply(() => (asked.resolve(), answer.promise))
    const app = spawn(observer.databaseUrl, "drain", { ignoresStop: true })
    await asked.promise
    const stopped = await app.exit("SIGTERM")
    answer.resolve(new Response())
    expect(stopped.output).toContain(`"event":"stopped"`)
    expect(await observer.tasks()).toMatchObject([{ state: "pending", attempts: 0, claim: null, failure: null }])

    replies(1)
    expect((await spawn(observer.databaseUrl, "drain").exit()).code).toBe(0)
    expect(await observer.tasks()).toMatchObject([{ state: "completed", attempts: 1 }])
  }, 30_000)

  // The slowest stop: whatever works in the background, the models and the pools each use up their time.
  test("stops before Docker would kill it, although the database never answers again", async () => {
    const observer = await start()
    const proxy = await startProxy(observer.databaseUrl)
    await admitEvidence(observer.core, "many", 100)
    proxy.break(Cut.Silence, /run\.started/)
    const app = spawn(proxy.url, "serve")
    await app.waitFor("attempt_started")
    proxy.break(Cut.Silence, /./s)
    // The run, and four of the kinds of background work that ask the database every second or two.
    while (proxy.unanswered() < 5) await Bun.sleep(25)
    const begun = performance.now()
    const { code, output } = await app.exit("SIGTERM")
    expect(code).toBe(0)
    expect(output).toContain(`"event":"stopped"`)
    const compose = Bun.YAML.parse(await Bun.file(new URL("../../../compose.yaml", import.meta.url)).text()) as any
    expect(compose.services.app.stop_grace_period).toBe(`${DOCKER_GRACE_SECONDS}s`)
    expect(performance.now() - begun).toBeLessThan(DOCKER_GRACE_SECONDS * 1000)
    proxy.stop()
  }, 45_000)
})

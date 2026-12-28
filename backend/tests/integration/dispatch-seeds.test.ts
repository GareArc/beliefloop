import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { ActorKind, beliefKey, type BeliefRef, type Investigator, OperationError, OperationErrorCode, ReadStatus, SeedStatus } from "@beliefloop/contracts"
import { createDispatchStore } from "../../src/infrastructure/postgres/dispatch-store"
import { readFeed, SeedOrigin } from "../../src/runtime/batches"
import { admitEvidence, commitInternally, retire } from "../simulated-services"
import { accepted, fakeVendor } from "../unit/models/support"
import { arrange, type Arranged, whileTimePasses } from "./dispatch-support"

// The allowance of Seeds: what may start, in which order, and what ends a system that investigates its own conclusions.
setDefaultTimeout(20_000)

const HOUR = 60 * 60_000
const allow = (seeds: number, internalSeeds = seeds) => ({ periodMs: HOUR, seeds, internalSeeds })

const vendor = fakeVendor()
const replies = (count: number) => vendor.reply(...Array.from({ length: count }, () => accepted()))

let current: Arranged[] = []
const start = async (options: Partial<Parameters<typeof arrange>[0]> = {}) => {
  // No candidate becomes due, however far a test moves the time.
  const candidates = { quietMs: 1_000 * HOUR, reviews: 3 }
  const arranged = await arrange({ vendorUrl: vendor.url, ...options, settings: { candidates, ...options.settings } })
  current.push(arranged)
  return arranged
}
afterEach(async () => {
  for (const arranged of current.reverse()) await arranged.end()
  current = []
})

// Finds nothing about any Seed, which is a normal result.
const silent = (): Investigator => ({
  async investigate({ seeds }, { trace }) {
    const results = seeds.map(seed => ({ seed, status: SeedStatus.Covered, outputs: [] }))
    return (await trace.recordJudgment({ seeds, minWatermark: 0 }, { results })).record
  },
})
const startedSeeds = async (arranged: Arranged) => (await arranged.seeds()).filter(({ startedAt }) => startedAt)
const seedsIn = async (arranged: Arranged) => (await arranged.tasks()).flatMap(({ seeds }) => seeds.map(beliefKey))

test.each([[1], [3], [10]])("with units of %i each Seed counts alone, and what is over waits for the next period", async unitSize => {
  const batch = { seeds: 100, maxAgeMs: 30_000, unitSize }
  const arranged = await start({ around: silent, settings: { allowance: allow(7), batch } })
  await admitEvidence(arranged.core, "many", 12)
  expect(await arranged.runtime.drain()).toMatchObject({ completed: Math.ceil(7 / unitSize), pending: 0, waitingSeeds: 5 })
  expect(await seedsIn(arranged)).toHaveLength(7)
  // Nothing but the clock gives any back.
  expect(await arranged.runtime.drain()).toMatchObject({ waitingSeeds: 5 })
  expect(await startedSeeds(arranged)).toHaveLength(7)
  expect(arranged.events("seeds_held")).toHaveLength(1)

  arranged.clock.advance(HOUR)
  expect(await arranged.runtime.drain()).toMatchObject({ waitingSeeds: 0 })
  const seeds = await seedsIn(arranged)
  expect(seeds).toHaveLength(12)
  expect(new Set(seeds).size).toBe(12)
})

test("a restart and a second process neither lose nor double what a period used", async () => {
  const first = await start({ around: silent, settings: { allowance: allow(5) } })
  const { databaseUrl, clock } = first
  const again = () => start({ databaseUrl, clock, around: silent, settings: { allowance: allow(5) } })
  const second = await again()
  await admitEvidence(first.core, "many", 12)
  await whileTimePasses(first, Promise.all([first, second].map(({ runtime }) => runtime.drain())))
  expect(await startedSeeds(first)).toHaveLength(5)

  await first.runtime.stop()
  const third = await again()
  expect(await third.runtime.drain()).toMatchObject({ completed: 0, waitingSeeds: 7 })
  clock.advance(HOUR)
  await whileTimePasses(third, Promise.all([second, third].map(({ runtime }) => runtime.drain())))
  expect(await startedSeeds(third)).toHaveLength(10)
  expect(new Set(await seedsIn(third)).size).toBe(10)
})

test("a retry of the same task takes nothing from the allowance", async () => {
  let failures = 2
  const failing = ({ investigate }: Investigator): Investigator => ({
    async investigate(unit, context) {
      if (failures-- > 0) throw new OperationError(OperationErrorCode.Unavailable, "Simulated")
      return investigate(unit, context)
    },
  })
  const arranged = await start({ around: () => failing(silent()), settings: { allowance: allow(2) } })
  await admitEvidence(arranged.core, "first")
  expect(await whileTimePasses(arranged, arranged.runtime.drain())).toMatchObject({ completed: 1 })
  expect(await arranged.tasks()).toMatchObject([{ attempts: 3 }])
  await admitEvidence(arranged.core, "second")
  expect(await arranged.runtime.drain()).toMatchObject({ completed: 2, waitingSeeds: 0 })
})

test("an inference leads to the next one, hop after hop, until the allowance ends, and goes on in the next period", async () => {
  const settings = { allowance: allow(6) }
  const first = await start({ settings })
  await admitEvidence(first.core, "evidence")
  replies(6)
  expect(await first.runtime.drain()).toMatchObject({ completed: 6, failed: 0, pending: 0, waitingSeeds: 1 })

  const depthOf = async (ref: BeliefRef): Promise<number> => {
    const read = await first.core.get(ref)
    if (read.status !== ReadStatus.Ok) throw new Error(read.status)
    const [premise] = read.value.basis.premise_refs
    return premise ? 1 + (await depthOf(premise)) : 0
  }
  const deepest = async () => depthOf((await first.commits()).at(-1)!.commit.changes[0]!.belief)
  // Each hop is a Belief of its own that cites only the one before it, and nothing counts or limits the depth.
  expect(await deepest()).toBe(6)

  await first.runtime.stop()
  const second = await start({ databaseUrl: first.databaseUrl, clock: first.clock, settings })
  second.clock.advance(HOUR)
  replies(6)
  expect(await second.runtime.drain()).toMatchObject({ completed: 6, waitingSeeds: 1 })
  expect(await deepest()).toBe(12)
})

test("a drain ends with its period, although every investigation gives a new Seed", async () => {
  const periodMs = 1_000
  const arranged: Arranged = await start({
    settings: { allowance: { ...allow(3), periodMs } },
    around: ({ investigate }) => ({
      async investigate(unit, context) {
        const record = await investigate(unit, context)
        // Every investigation outlasts the period.
        arranged.clock.advance(periodMs)
        return record
      },
    }),
  })
  await admitEvidence(arranged.core, "evidence")
  replies(3)
  expect(await arranged.runtime.drain()).toMatchObject({ completed: 1, pending: 0, waitingSeeds: 1 })
})

test("inferences cannot use up what is left for new evidence, and evidence goes first", async () => {
  const arranged = await start({ around: silent, settings: { allowance: allow(5, 2) } })
  const { core, runtime } = arranged
  const { changes } = await admitEvidence(core, "old")
  await runtime.drain()
  for (let index = 0; index < 4; index++) await commitInternally(core, ActorKind.Dream, `own-${index}`, changes[0]!.belief)
  await runtime.drain()
  await admitEvidence(core, "new", 3)
  await runtime.drain()
  const originsOf = async () => Object.entries(Object.groupBy(await startedSeeds(arranged), ({ origin }) => origin)).map(([origin, { length }]) => [origin, length])
  // Four of five starts are used. The two inferences that are over their share wait, and evidence takes the rest.
  expect(await originsOf()).toEqual([[SeedOrigin.Evidence, 3], [SeedOrigin.Inference, 2]])

  arranged.clock.advance(HOUR)
  await runtime.drain()
  expect(await originsOf()).toEqual([[SeedOrigin.Evidence, 4], [SeedOrigin.Inference, 4]])
})

test("each Seed goes to both roles and counts for each, and a setting leaves the Skeptic out", async () => {
  const arranged = await start({ around: silent, skeptic: true, settings: { allowance: allow(5) } })
  await admitEvidence(arranged.core, "many", 3)
  replies(5)
  await arranged.runtime.drain()
  const tasks = await arranged.tasks()
  expect(tasks.map(({ taskId, role, seeds }) => [taskId, role, seeds.length])).toEqual([
    ["challenge-1-1", ActorKind.Skeptic, 2],
    ["investigate-1-1", ActorKind.Investigator, 3],
  ])
  const [run] = await arranged.runsOf("challenge-1-1")
  expect((run![0]!.data as any).invocation).toMatchObject({
    actor: { kind: ActorKind.Skeptic, id: "skeptic" },
    budget: { maxModelCalls: arranged.settings.skepticModelCalls },
  })

  const without = await start({ around: silent, skeptic: true, settings: { skepticDiscovery: false } })
  await admitEvidence(without.core, "many", 3)
  expect(await without.runtime.drain()).toMatchObject({ completed: 1, waitingSeeds: 0 })
  expect(await without.tasks()).toMatchObject([{ role: ActorKind.Investigator }])
})

test("a page of the feed can hold more Seeds than one statement can store", async () => {
  const { database, seeds } = await start()
  const recordedAt = "2026-01-01T00:00:00.000Z"
  const created = Array.from({ length: 5_000 }, (_, position) => ({
    ref: { belief_id: `B-${position}` },
    origin: SeedOrigin.Evidence,
    cause: "large",
    watermark: 1,
    position,
    recordedAt,
  }))
  const roles = [ActorKind.Investigator, ActorKind.Skeptic] as const
  expect(await createDispatchStore(database).advance({ from: 0, to: 1, seeds: created, roles: [...roles], retired: [] })).toBe(true)
  expect(await seeds()).toHaveLength(10_000)
})

test("a page of the feed that is read again changes nothing", async () => {
  const arranged = await start({ around: silent, settings: { allowance: allow(1) } })
  const { core, runtime, database } = arranged
  const { changes } = await admitEvidence(core, "many", 3)
  await runtime.drain()
  const before = [await arranged.seeds(), await arranged.tasks()]
  expect(before.map(({ length }) => length)).toEqual([3, 1])

  // Another process still holds the page, with its new Beliefs and a retirement of one that waits.
  const page = await core.read({ after: 0, limit: 100 })
  const store = createDispatchStore(database)
  const roles = [ActorKind.Investigator]
  expect(await store.advance({ from: 0, to: 1, ...readFeed(page), roles })).toBe(false)
  expect(await store.advance({ from: 0, to: 1, seeds: [], retired: [changes[1]!.belief], roles })).toBe(false)
  expect([await arranged.seeds(), await arranged.tasks()]).toEqual(before)
  expect(await arranged.cursor()).toBe(1)
})

test("a Belief that is retired while it waits is not investigated any more", async () => {
  const arranged = await start({ around: silent, settings: { allowance: allow(1) } })
  const { changes } = await admitEvidence(arranged.core, "many", 3)
  await arranged.runtime.drain()
  await retire(arranged.core, "retire", changes[1]!.belief)
  arranged.clock.advance(HOUR)
  expect(await arranged.runtime.drain()).toMatchObject({ waitingSeeds: 0 })
  expect(await seedsIn(arranged)).toEqual([0, 2].map(index => beliefKey(changes[index]!.belief)))
})

describe("periodic exploration", () => {
  const exploration = { everyMs: 10 * 60_000, seeds: 2 }
  const settings = { exploration, allowance: allow(100, 3) }
  // Moves the time to the next exploration and waits for its runs.
  async function explore(arranged: Arranged, tasks: number) {
    const before = arranged.events("attempt_settled").length
    arranged.clock.advance(exploration.everyMs)
    await arranged.until("attempt_settled", before + tasks)
  }

  test("samples Active Beliefs without new input, those not seen for longest first, until the allowance is used", async () => {
    const arranged = await start({ around: silent, settings })
    const { core, runtime } = arranged
    const { changes } = await admitEvidence(core, "evidence", 4)
    await retire(core, "retire", changes[3]!.belief)
    const active = changes.slice(0, 3).map(({ belief }) => beliefKey(belief))
    await runtime.drain()
    const feed = (await arranged.commits()).length

    runtime.start()
    await arranged.until("attempt_settled", 1)
    await explore(arranged, 1)
    await explore(arranged, 1)
    const explored = (await arranged.seeds()).filter(({ origin }) => origin === SeedOrigin.Exploration)
    // Two, and then the one that is left of the three that the period allows. Together they are all that is Active.
    expect(explored.map(({ beliefId }) => beliefId).sort()).toEqual(active.sort())
    expect((await arranged.tasks()).filter(({ taskId }) => taskId.startsWith("explore-"))).toMatchObject([
      { state: "completed", causes: [], seeds: { length: 2 } },
      { state: "completed", causes: [], seeds: { length: 1 } },
    ])
    // Zero outputs are a normal end, and nothing was written.
    expect(await arranged.commits()).toHaveLength(feed)
    expect(await arranged.candidates()).toEqual([])

    // Three more intervals of this period start nothing.
    for (let interval = 0; interval < 3; interval++) {
      arranged.clock.advance(exploration.everyMs)
      await core.snapshot()
    }
    await runtime.stop()
    expect((await arranged.seeds()).filter(({ origin }) => origin === SeedOrigin.Exploration)).toHaveLength(3)
  })

  test("a Seed that waits at that moment only puts it off", async () => {
    const arranged = await start({ around: silent, settings })
    const { core, runtime, clock } = arranged
    const { pollMs } = arranged.settings
    await admitEvidence(core, "evidence", 3)
    await runtime.drain()
    const due = clock.now().getTime() + exploration.everyMs
    clock.advance(exploration.everyMs - 1)
    await admitEvidence(core, "young")
    clock.advance(1)
    runtime.start()
    while (arranged.events("exploration_started").length < 1) {
      // A real read, so that the poll gets its turn.
      await core.snapshot()
      if (clock.isWaitingFor(pollMs)) clock.advance(pollMs)
    }
    // The young Seed started first, and the exploration did not wait for another interval.
    expect(arranged.events("batch_flushed")).toHaveLength(2)
    expect(clock.now().getTime() - due).toBeLessThan(exploration.everyMs / 2)
  })

  test("keeps its interval across a restart and between two processes", async () => {
    const first = await start({ around: silent, settings })
    const { databaseUrl, clock } = first
    await admitEvidence(first.core, "evidence", 5)
    await first.runtime.drain()
    first.runtime.start()
    await first.until("attempt_settled", 1)
    await explore(first, 1)
    await first.runtime.stop()

    clock.advance(exploration.everyMs / 2)
    const others = [await start({ databaseUrl, clock, around: silent, settings }), await start({ databaseUrl, clock, around: silent, settings })]
    for (const { runtime } of others) runtime.start()
    for (const { runtime } of others) await runtime.stop()
    const explored = async () => (await first.seeds()).filter(({ origin }) => origin === SeedOrigin.Exploration)
    expect(await explored()).toHaveLength(2)

    clock.advance(exploration.everyMs / 2)
    const next = [await start({ databaseUrl, clock, around: silent, settings }), await start({ databaseUrl, clock, around: silent, settings })]
    for (const { runtime } of next) runtime.start()
    await Promise.race(next.map(arranged => arranged.until("exploration_started")))
    for (const { runtime } of next) await runtime.stop()
    expect(await explored()).toHaveLength(3)
  })
})

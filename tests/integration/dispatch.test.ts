import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { ActorKind, beliefKey, type CommitFeedEntry, ReadStatus, SeedStatus } from "../../contracts"
import { accepted, fakeVendor } from "../unit/models/support"
import { admitEvidence, commitInternally } from "../simulated-services"
import { arrange, type Arranged } from "./dispatch-support"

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

const seedsOf = (entries: CommitFeedEntry[]) =>
  entries
    .filter(({ commit }) => commit.actor.kind === ActorKind.Provider)
    .flatMap(({ commit }) => commit.changes.map(({ after }) => beliefKey(after)))

const ARRIVALS: [string, (core: Arranged["core"]) => Promise<void>][] = [
  ["one commit", async core => void (await admitEvidence(core, "all", 100))],
  [
    "a hundred commits",
    async core => {
      for (let index = 0; index < 100; index++) await admitEvidence(core, `one-${index}`)
    },
  ],
  [
    "commits with internal ones in between",
    async core => {
      for (let index = 0; index < 20; index++) {
        const { changes } = await admitEvidence(core, `five-${index}`, 5)
        for (const kind of [ActorKind.Investigator, ActorKind.Skeptic, ActorKind.Dream]) {
          await commitInternally(core, kind, `${kind}-${index}`, changes[0]!.after)
        }
      }
    },
  ],
]

test.each(ARRIVALS)("a hundred external seeds in %s give ten units of ten with one watermark", async (_, arrive) => {
  const { core, runtime, tasks, commits, desk, runsOf, clock, until } = await start()
  await arrive(core)
  replies(10)
  const before = requests()
  const admitted = await commits()
  const external = admitted.filter(({ commit }) => commit.actor.kind === ActorKind.Provider)

  runtime.start()
  await until("attempt_settled", 10)

  const done = await tasks()
  expect(done).toHaveLength(10)
  expect(new Set(done.map(({ minWatermark }) => minWatermark))).toEqual(new Set([external.at(-1)!.commit.watermark]))
  expect(done.map(({ seeds }) => seeds.length)).toEqual(Array(10).fill(10))
  expect(done.flatMap(({ seeds }) => seeds.map(beliefKey)).sort()).toEqual(seedsOf(admitted).sort())
  expect(requests() - before).toBe(10)

  const runIds = new Set<string>()
  for (const { taskId, seeds, causes } of done) {
    const producers = external.filter(({ commit }) =>
      commit.changes.some(({ after }) => seeds.some(seed => beliefKey(seed) === beliefKey(after))),
    )
    expect(causes).toEqual(producers.map(({ commit }) => commit.operation_id))
    const runs = await runsOf(taskId)
    expect(runs).toHaveLength(1)
    runIds.add(runs[0]![0]!.runId)
    const judgment = runs[0]!.find(({ name }) => name === "judgment.recorded")!.data as any
    expect(judgment.results).toHaveLength(10)
    expect(judgment.results.every(({ status }: { status: string }) => status === SeedStatus.Covered)).toBe(true)
    const commit = await core.findCommit(taskId)
    expect(commit).toMatchObject({ status: ReadStatus.Ok, value: { causes, changes: { length: 10 } } })
    expect(await desk.findByOperation(taskId)).toMatchObject({ value: { length: 10 } })
  }
  expect(runIds.size).toBe(10)
  await runtime.stop()
  expect(clock.waiting).toBe(0)
}, 60_000)

test("a few seeds wait until the oldest is old enough, also across a restart", async () => {
  const first = await start()
  await admitEvidence(first.core, "early", 2)
  first.runtime.start()
  // Waits for the one poll that has begun.
  await first.runtime.stop()
  expect(await first.tasks()).toEqual([])
  expect(await first.cursor()).toBe(0)

  first.clock.advance(first.settings.batch.maxAgeMs)
  const { databaseUrl, clock } = first
  const second = await start({ databaseUrl, clock })
  replies(1)
  second.runtime.start()
  await second.until("attempt_settled")
  expect(await second.tasks()).toMatchObject([{ state: "completed", seeds: [{ revision: 1 }, { revision: 1 }] }])
})

test("a batch ends with the commit that fills it, and the rest forms the next one", async () => {
  const { core, runtime, tasks } = await start({ settings: { batch: { seeds: 5, maxAgeMs: 30_000, unitSize: 2 } } })
  for (const [index, count] of [3, 4, 1].entries()) await admitEvidence(core, `commit-${index}`, count)
  replies(5)
  expect(await runtime.drain()).toMatchObject({ completed: 5, pending: 0 })
  expect((await tasks()).map(({ taskId, seeds }) => [taskId, seeds.length])).toEqual([
    ["investigate-2-1", 2],
    ["investigate-2-2", 2],
    ["investigate-2-3", 2],
    ["investigate-2-4", 1],
    ["investigate-3-1", 1],
  ])
})

test("internal commits reach the feed and start nothing, and the system comes to rest", async () => {
  const { core, runtime, tasks, commits, cursor, clock } = await start()
  const evidence = await admitEvidence(core, "evidence")
  replies(1)
  expect(await runtime.drain()).toEqual({ completed: 1, failed: 0, pending: 0, halted: false })
  const { taskId } = (await tasks())[0]!
  const own = (await commits()).at(-1)!.commit
  expect(own).toMatchObject({ operation_id: taskId, actor: { kind: ActorKind.Investigator }, causes: ["evidence"] })

  for (const kind of [ActorKind.Skeptic, ActorKind.Dream]) await commitInternally(core, kind, kind, evidence.changes[0]!.after)
  const before = { feed: await commits(), requests: requests() }
  expect(before.feed).toHaveLength(4)
  expect(await cursor()).toBe(2)
  await runtime.drain()
  await runtime.drain()
  expect(await tasks()).toHaveLength(1)
  expect(await cursor()).toBe(4)
  expect({ feed: await commits(), requests: requests() }).toEqual(before)
  expect(clock.waiting).toBe(0)
})

test("no more runs than allowed work at once, and each ends before the next begins", async () => {
  let active = 0
  let peak = 0
  const { core, runtime } = await start({
    settings: { concurrentRuns: 2 },
    around: ({ investigate }) => ({
      async investigate(unit, context) {
        peak = Math.max(peak, ++active)
        return investigate(unit, context).finally(() => (active -= 1))
      },
    }),
  })
  await admitEvidence(core, "many", 60)
  replies(6)
  expect(await runtime.drain()).toMatchObject({ completed: 6 })
  expect({ active, peak }).toEqual({ active: 0, peak: 2 })
})

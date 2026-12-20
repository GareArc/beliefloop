import { afterEach, expect, test } from "bun:test"
import { ActorKind, beliefKey, type CommitFeedEntry, ReadStatus, SeedStatus } from "../../contracts"
import { accepted, fakeVendor } from "../unit/models/support"
import { admitEvidence, commitInternally } from "../simulated-services"
import { arrange, type Arranged } from "./dispatch-support"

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

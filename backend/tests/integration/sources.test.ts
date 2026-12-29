// The Sources module, its store, the Providers, Lifecycle and PostgreSQL are real. GitHub is a SIMULATED FakeGitHub and
// the model a SIMULATED ScriptedModel, so these tests prove collection and recovery, not extraction quality.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { DOCUMENTS } from "../../evals/development/scenario"
import { type BeliefRef, type ModelGateway, OperationError, OperationErrorCode, ReadStatus, refOf } from "@beliefloop/contracts"
import { SYNC_HISTORY } from "@beliefloop/contracts/http"
import { compose } from "../../src/composition"
import { createIntakeStore } from "../../src/infrastructure/postgres/intake-store"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import {
  AccessRefused,
  AccessStatus,
  createSources,
  DEFAULT_SOURCES_POLICY,
  DeliveryState,
  type IntakeStore,
  RateLimited,
  type SourcesPorts,
  StateConflict,
} from "../../src/modules/sources"
import { parseSourcesCommand } from "../../src/sources-command"
import { ControlledClock } from "../clock"
import { ScriptedModel, type ScriptedStep } from "../doubles/model"
import { FakeGitHub, type FakePullRequest, fromScenario } from "../github"
import { answer, extracted, ingestionHarness, type Lifecycle, routedModel } from "../ingestion-harness"
import { contentsOf, createStoredCore, emptyBeliefSpace } from "./canonical"
import { createMigratedDatabase, memoryUrlOf } from "./support"

const REPOSITORY = "example/harbor"
const START = Date.parse("2026-03-04T00:00:00.000Z")
const { syncEveryMs, retryDelayMs, leaseMs } = DEFAULT_SOURCES_POLICY

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
beforeAll(async () => {
  migrated = await createMigratedDatabase()
})
afterAll(() => migrated.drop())
beforeEach(async () => {
  await emptyBeliefSpace(migrated.database)
  await migrated.database.db.execute(
    sql`truncate intake_repositories, intake_pull_requests, intake_documents, intake_document_versions, intake_deliveries, trace_runs, trace_events cascade`,
  )
})

type Options = {
  clock?: ControlledClock
  gateway?: ModelGateway
  core?: (core: Lifecycle) => Lifecycle
  store?: (store: IntakeStore) => IntakeStore
} & Partial<Pick<SourcesPorts, "findings" | "credentialVersion">>

// One process with its own services on the shared database.
function startProcess(github: FakeGitHub, steps: ScriptedStep[], options: Options = {}) {
  const { clock = new ControlledClock(START), findings, gateway = new ScriptedModel(steps) } = options
  const core = (options.core ?? (same => same))(createStoredCore(migrated.database))
  const { ingestion } = ingestionHarness({ lifecycle: core, gateway, store: createPostgresTraceStore(migrated.database) })
  const store = (options.store ?? (same => same))(createIntakeStore(migrated.database, SYNC_HISTORY))
  const sources = createSources({ store, github, ingestion, canonical: core, clock, log: () => {}, findings, credentialVersion: options.credentialVersion })
  const statesOf = async () =>
    Object.fromEntries((await sources.pullRequests(REPOSITORY)).map(({ number, processing }) => [number, processing.state]))
  return { sources, clock, core, statesOf }
}

// What the scripted model answers for any diff and for any document that starts with a heading.
const observed = (claim = "The change sets a limit") =>
  answer(extracted({ kind: "observed", claim, evidence: [{ lines: "L1", quote: "diff --git" }] }))
const stated = (claim = "Attachments have a limit") =>
  answer(extracted({ claim, evidence: [{ lines: "L1", quote: "#" }] }))
const commitCount = async () => (await contentsOf(migrated.database)).commits!.length
const reads = (github: FakeGitHub) => github.calls.filter(call => call.startsWith("read"))

const everything = (): FakePullRequest[] => [
  fromScenario("webLimit"),
  fromScenario("importLimit"),
  fromScenario("webFix", { baseBranch: "release" }),
  fromScenario("liteRetention", { mergedAt: null }),
]

test("a backfill ingests only what was merged into main, each pull request once with its own Source", async () => {
  const github = new FakeGitHub(everything())
  const { sources, core, statesOf } = startProcess(github, [observed("One"), observed("Two")])
  await sources.addRepository("Example/Harbor")
  // Nothing from before is collected unless a person asks for it.
  expect(await sources.drain()).toMatchObject({ admitted: 0, pending: 0 })

  await sources.backfill(REPOSITORY)
  expect(await sources.drain()).toEqual({ admitted: 2, empty: 0, failed: 0, pending: 0, halted: false })
  expect(await statesOf()).toEqual({ 41: DeliveryState.Admitted, 42: DeliveryState.Admitted })
  expect(reads(github).sort()).toEqual(["read 41", "read 42"])

  const [first, second] = await Promise.all([41, 42].map(number => sources.cognitionOf({ repository: REPOSITORY, number })))
  expect(first!.operationId).not.toBe(second!.operationId)
  const belief = first!.beliefs[0]!
  const source = await core.readSource({ source_id: belief.basis.source_refs[0]!.source_id })
  expect(source.status === ReadStatus.Ok && source.value.source.origin).toEqual({ location: "example/harbor/pull/41", version: "a41f" })
  expect(source.status === ReadStatus.Ok && new TextDecoder().decode(source.value.bytes)).toBe(github.pullRequests.find(({ number }) => number === 41)!.diff)
})

test("overlapping polls, a later update and a repeated backfill ingest nothing twice", async () => {
  const github = new FakeGitHub([])
  const { sources, clock } = startProcess(github, [observed(), observed()])
  await sources.addRepository(REPOSITORY)
  const at = (minutes: number) => new Date(START + minutes * 60_000).toISOString()
  github.pullRequests.push(fromScenario("webLimit", { mergedAt: at(1), updatedAt: at(1) }))
  clock.advance(syncEveryMs)
  expect(await sources.drain()).toMatchObject({ admitted: 1 })

  // An update long after the merge moves it to the front of the listing again, before a newly merged one.
  github.pullRequests[0]!.updatedAt = at(300)
  github.pullRequests.push(fromScenario("importLimit", { mergedAt: at(200), updatedAt: at(200) }))
  clock.advance(5 * 3_600_000)
  expect(await sources.drain()).toMatchObject({ admitted: 1, pending: 0 })
  await sources.sync(REPOSITORY)
  await sources.backfill(REPOSITORY)
  // The script is used up, so another model call would fail.
  expect(await sources.drain()).toEqual({ admitted: 0, empty: 0, failed: 0, pending: 0, halted: false })
  expect(reads(github)).toEqual(["read 41", "read 42"])
  expect(await commitCount()).toBe(2)
})

const minute = (minutes: number) => new Date(START + minutes * 60_000).toISOString()

test("a sync misses no pull request that moves while the listing is read, shares its time with others or was merged after it was listed", async () => {
  const numbered = (number: number, overrides: Partial<FakePullRequest> = {}) => fromScenario("webLimit", { number, headRevision: `a${number}`, mergedAt: minute(1), updatedAt: minute(1), ...overrides })
  // Open when it is listed first, and older than what each later sync reads again.
  const late = numbered(9, { mergedAt: null, updatedAt: minute(2) })
  const github = new FakeGitHub([...[1, 2, 3, 4, 5].map(number => numbered(number)), late])
  const { sources, clock, statesOf } = startProcess(github, Array.from({ length: 7 }, () => answer()))
  await sources.addRepository(REPOSITORY)
  // It leaves the page that comes next for one that was read, and another takes a place there.
  github.fail = call => {
    if (call !== "list 2") return
    github.fail = () => {}
    github.pullRequests.find(({ number }) => number === 3)!.updatedAt = minute(500)
    github.pullRequests.push(numbered(6, { mergedAt: minute(500), updatedAt: minute(500) }))
  }
  clock.advance(500 * 60_000)
  await sources.drain()
  expect(Object.keys(await statesOf()).map(Number)).toEqual(expect.arrayContaining([1, 2, 4, 5]))

  Object.assign(late, { mergedAt: minute(900), updatedAt: minute(900) })
  clock.advance(400 * 60_000)
  await sources.drain()
  expect(await statesOf()).toEqual(Object.fromEntries([1, 2, 3, 4, 5, 6, 9].map(number => [number, DeliveryState.Empty])))
})

test("an empty page before the last one stops neither the sync nor its backfill", async () => {
  const github = new FakeGitHub([fromScenario("webLimit"), fromScenario("importLimit"), fromScenario("uncovered")])
  const list = github.listPullRequests.bind(github)
  github.listPullRequests = async (repository, page) => (page === 1 ? { pullRequests: [], hasNext: true } : list(repository, page - 1))
  const { sources, statesOf } = startProcess(github, [answer(), answer(), answer()])
  await sources.addRepository(REPOSITORY)
  await sources.backfill(REPOSITORY)
  await sources.drain()
  expect(await sources.repositories()).toMatchObject([{ failure: null, backfill: { finishedAt: expect.any(String) } }])
  expect(Object.keys(await statesOf())).toEqual(["41", "42", "45"])
})

test("two processes that poll at the same time share the work without a second model call", async () => {
  const github = new FakeGitHub([fromScenario("webLimit"), fromScenario("importLimit"), fromScenario("uncovered")])
  // Both ask the same model, which has one answer for each pull request.
  const gateway = new ScriptedModel([observed(), observed(), observed()])
  const [one, two] = [startProcess(github, [], { gateway }), startProcess(github, [], { gateway })]
  await one.sources.addRepository(REPOSITORY)
  await one.sources.backfill(REPOSITORY)
  await Promise.all([one, two].flatMap(({ sources }) => [sources.poll(), sources.drain()]))
  // Neither a poll nor a drain waits for what others collect or work on.
  const isListed = async () => (await one.sources.repositories())[0]!.backfill!.finishedAt !== null
  while (!(await isListed()) || (await one.sources.drain()).pending > 0) await Bun.sleep(5)
  expect(Object.values(await one.statesOf())).toEqual(Array(3).fill(DeliveryState.Admitted))
  expect(reads(github).sort()).toEqual(["read 41", "read 42", "read 45"])
  expect(await commitCount()).toBe(3)
})

test("a crash after the admission is recovered from the commit, without GitHub or a model", async () => {
  const github = new FakeGitHub([fromScenario("webLimit")])
  // The process dies before it can store the result.
  const dying = (store: IntakeStore): IntakeStore => ({ ...store, settleDelivery: () => Promise.reject(new Error("Crashed")) })
  const crashed = startProcess(github, [observed()], { store: dying })
  await crashed.sources.addRepository(REPOSITORY)
  await crashed.sources.backfill(REPOSITORY)
  await expect(crashed.sources.drain()).rejects.toThrow("Crashed")
  expect(await commitCount()).toBe(1)

  // Even another diff, such as one with longer hashes in its index lines, makes no second delivery.
  github.pullRequests[0]!.diff += "\n"
  const clock = new ControlledClock(START)
  const next = startProcess(github, [], { clock })
  expect(await next.sources.drain()).toMatchObject({ admitted: 0, pending: 1 })
  clock.advance(leaseMs)
  expect(await next.sources.drain()).toMatchObject({ admitted: 1, pending: 0 })
  expect(reads(github)).toHaveLength(1)
  expect(await commitCount()).toBe(1)
  const [found] = await next.sources.pullRequests(REPOSITORY)
  expect((await next.sources.cognitionOf(found!))!.operationId).toBe(found!.processing.operationId!)
})

test("a running delivery keeps its claim for as long as it takes", async () => {
  const github = new FakeGitHub([fromScenario("webLimit")])
  const clock = new ControlledClock(START)
  const { promise: answered, resolve } = Promise.withResolvers<void>()
  const model = new ScriptedModel([observed()])
  const slow: ModelGateway = {
    async generate(request, context) {
      await answered
      return model.generate(request, context)
    },
  }
  const renewals: Promise<boolean>[] = []
  const watched = (store: IntakeStore): IntakeStore => ({
    ...store,
    renewDelivery(owner, leaseEnd) {
      const renewal = store.renewDelivery(owner, leaseEnd)
      renewals.push(renewal)
      return renewal
    },
  })
  const first = startProcess(github, [], { gateway: slow, clock, store: watched })
  await first.sources.addRepository(REPOSITORY)
  await first.sources.backfill(REPOSITORY)
  const working = first.sources.drain()
  await clock.untilWaitingFor(leaseMs / 4)
  const other = startProcess(github, [], { clock })
  for (let step = 0; step < 8; step += 1) {
    clock.advance(leaseMs / 4)
    expect(await Promise.all(renewals)).not.toContain(false)
  }
  expect(await other.sources.drain()).toMatchObject({ admitted: 0, failed: 0, pending: 1 })
  resolve()
  expect(await working).toMatchObject({ admitted: 1, pending: 0 })
})

test("a failure is retried after a delay up to its limit, holds up no other pull request, and a person can try again", async () => {
  const github = new FakeGitHub([fromScenario("webLimit"), fromScenario("importLimit")])
  github.fail = call => {
    if (call === "read 41") throw new OperationError(OperationErrorCode.Unavailable, "GitHub could not be reached")
  }
  const { sources, clock, statesOf } = startProcess(github, [observed(), observed()])
  await sources.addRepository(REPOSITORY)
  await sources.backfill(REPOSITORY)
  expect(await sources.drain()).toMatchObject({ admitted: 1, pending: 1 })
  const waiting = (await sources.pullRequests(REPOSITORY)).find(({ number }) => number === 41)!.processing
  expect(waiting).toMatchObject({ state: DeliveryState.Pending, attempts: 1, failure: { code: OperationErrorCode.Unavailable } })

  clock.advance(retryDelayMs)
  await sources.drain()
  clock.advance(2 * retryDelayMs)
  expect(await sources.drain()).toMatchObject({ failed: 1, pending: 0 })
  const failed = (await sources.repositories())[0]!
  expect(failed.pullRequests).toEqual({ pending: 0, admitted: 1, empty: 0, failed: 1 })
  expect(failed.backfill).toMatchObject({ since: null, pullRequests: { admitted: 1, failed: 1 } })

  github.fail = () => {}
  expect(await sources.retry({ repository: REPOSITORY, number: 42 })).toBe(false)
  expect(await sources.retry({ repository: REPOSITORY, number: 41 })).toBe(true)
  expect(await sources.drain()).toMatchObject({ admitted: 1, pending: 0 })
  expect(await statesOf()).toEqual({ 41: DeliveryState.Admitted, 42: DeliveryState.Admitted })
})

test("a diff that GitHub does not return fails at once and says why", async () => {
  const github = new FakeGitHub([fromScenario("webLimit")])
  github.fail = call => {
    if (call === "read 41") throw new OperationError(OperationErrorCode.UnsupportedCapability, "The diff is larger than GitHub returns")
  }
  const { sources } = startProcess(github, [])
  await sources.addRepository(REPOSITORY)
  await sources.backfill(REPOSITORY)
  expect(await sources.drain()).toMatchObject({ failed: 1, pending: 0 })
  const [found] = await sources.pullRequests(REPOSITORY)
  expect(found!.processing.failure!.message).toBe("The diff is larger than GitHub returns")
})

test("disabling stops collection and keeps what was admitted, and enabling again catches up", async () => {
  const github = new FakeGitHub([fromScenario("webLimit")])
  const { sources, clock, statesOf } = startProcess(github, [observed(), observed(), observed()])
  await sources.addRepository(REPOSITORY)
  await sources.backfill(REPOSITORY)
  await sources.drain()
  const evidence = await contentsOf(migrated.database)

  // One is found but not read yet.
  github.pullRequests.push(fromScenario("importLimit"))
  github.fail = call => {
    if (call === "read 42") throw new OperationError(OperationErrorCode.Unavailable, "GitHub could not be reached")
  }
  await sources.backfill(REPOSITORY)
  await sources.drain()
  github.fail = () => {}
  expect((await sources.setEnabled(REPOSITORY, false)).enabled).toBe(false)
  const calls = github.calls.length
  clock.advance(24 * 3_600_000)
  expect(await sources.drain()).toMatchObject({ admitted: 0, pending: 1 })
  expect(github.calls).toHaveLength(calls)
  for (const refused of [sources.sync, sources.backfill]) {
    await expect(refused(REPOSITORY)).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
  }
  expect(await contentsOf(migrated.database)).toEqual(evidence)
  expect((await sources.cognitionOf({ repository: REPOSITORY, number: 41 }))!.beliefs).toHaveLength(1)

  // Merged while collection was off.
  const meanwhile = new Date(START + 3_600_000).toISOString()
  github.pullRequests.push(fromScenario("uncovered", { mergedAt: meanwhile, updatedAt: meanwhile }))
  await sources.setEnabled(REPOSITORY, true)
  expect(await sources.drain()).toMatchObject({ admitted: 2, pending: 0 })
  expect(Object.keys(await statesOf())).toEqual(["41", "42", "45"])
})

test("an archived repository refuses to start again by itself, also if only the module is asked", async () => {
  const github = new FakeGitHub([fromScenario("webLimit")])
  const { sources, clock } = startProcess(github, [observed()])
  await expect(sources.setArchived(REPOSITORY, true)).rejects.toMatchObject({ message: expect.stringContaining("was not added") })
  await sources.addRepository(REPOSITORY)
  await sources.backfill(REPOSITORY)
  await sources.drain()
  const archived = await sources.setArchived(REPOSITORY, true)
  expect(archived).toMatchObject({ enabled: false, archivedAt: clock.now().toISOString(), isCollecting: false })
  const attempts = [() => sources.addRepository(REPOSITORY), () => sources.setEnabled(REPOSITORY, true), () => sources.sync(REPOSITORY), () => sources.backfill(REPOSITORY)]
  for (const attempt of attempts) await expect(attempt()).rejects.toBeInstanceOf(StateConflict)
  expect(await sources.repository(REPOSITORY)).toEqual(archived)
  expect((await sources.cognitionOf({ repository: REPOSITORY, number: 41 }))!.beliefs).toHaveLength(1)
  expect(await sources.setArchived(REPOSITORY, false)).toEqual({ ...archived, archivedAt: null })
})

test("disabling during a collection ends it", async () => {
  const github = new FakeGitHub([fromScenario("webLimit"), fromScenario("importLimit"), fromScenario("uncovered")], 1)
  const { sources } = startProcess(github, [])
  await sources.addRepository(REPOSITORY)
  await sources.backfill(REPOSITORY)
  github.fail = async call => {
    if (call === "list 2") await sources.setEnabled(REPOSITORY, false)
  }
  await sources.drain()
  expect(github.calls.filter(call => call === "list 3")).toEqual([])
  expect((await sources.repositories())[0]!.enabled).toBe(false)
})

test("a rate limit pauses the repository without spending an attempt, and the backfill goes on at its next page", async () => {
  const pullRequests = [fromScenario("webLimit"), fromScenario("importLimit"), fromScenario("uncovered")]
  const github = new FakeGitHub(pullRequests, 1)
  const { sources, clock } = startProcess(github, [observed(), observed(), observed()])
  await sources.addRepository(REPOSITORY)
  await sources.drain()
  github.calls.length = 0
  const resumeAt = new Date(START + 600_000)
  let lists = 0
  github.fail = call => {
    // The sync reads page 1, the backfill pages 1 and 2.
    if (call.startsWith("list") && ++lists === 4) throw new RateLimited(resumeAt)
  }
  await sources.backfill(REPOSITORY)
  expect(await sources.drain()).toMatchObject({ admitted: 0, pending: 2 })
  const paused = (await sources.repositories())[0]!
  expect(paused).toMatchObject({
    pausedUntil: resumeAt.toISOString(),
    access: { status: AccessStatus.Authorized },
    failure: { code: OperationErrorCode.Unavailable },
    backfill: { finishedAt: null, reachedBackTo: pullRequests[1]!.updatedAt, pullRequests: { pending: 2 } },
  })

  // Neither a manual sync nor waiting work passes the pause.
  await sources.sync(REPOSITORY)
  const calls = github.calls.length
  await sources.drain()
  expect(github.calls).toHaveLength(calls)

  clock.advance(600_000)
  github.fail = call => {
    if (call === "read 41") throw new RateLimited(new Date(START + 1_200_000))
  }
  expect(await sources.drain()).toMatchObject({ failed: 0 })
  expect(github.calls.slice(calls).filter(call => call.startsWith("list"))).toEqual(["list 1", "list 3"])
  expect((await sources.pullRequests(REPOSITORY)).find(({ number }) => number === 41)!.processing.attempts).toBe(0)
  clock.advance(600_000)
  github.fail = () => {}
  await sources.drain()
  expect((await sources.repositories())[0]).toMatchObject({
    pausedUntil: null,
    failure: null,
    backfill: { finishedAt: expect.any(String), pullRequests: { admitted: 3, pending: 0, failed: 0 } },
  })
})

test("a backfill with a date looks back only that far", async () => {
  const github = new FakeGitHub([fromScenario("webLimit"), fromScenario("importLimit"), fromScenario("uncovered"), fromScenario("webFix")], 1)
  const { sources, statesOf } = startProcess(github, [observed(), observed()])
  await sources.addRepository(REPOSITORY)
  await sources.backfill(REPOSITORY, { since: new Date("2026-03-03T00:00:00.000Z") })
  await sources.drain()
  expect(Object.keys(await statesOf())).toEqual(["43", "45"])
  expect(github.calls).not.toContain("list 4")
})

test("access is what the last check said, apart from the switch, and lost access holds the work", async () => {
  const github = new FakeGitHub([fromScenario("webLimit")])
  const { sources, clock, statesOf } = startProcess(github, [observed()])
  expect(await sources.addRepository(REPOSITORY)).toMatchObject({ enabled: true, access: { status: AccessStatus.Unknown, checkedAt: null } })
  expect(await sources.checkAccess(REPOSITORY)).toMatchObject({ access: { status: AccessStatus.Authorized } })
  await sources.setEnabled(REPOSITORY, false)
  github.fail = () => {
    throw new AccessRefused(AccessStatus.Denied)
  }
  expect(await sources.checkAccess(REPOSITORY)).toMatchObject({ enabled: false, access: { status: AccessStatus.Denied, checkedAt: expect.any(String) } })

  await sources.setEnabled(REPOSITORY, true)
  await sources.backfill(REPOSITORY)
  await sources.drain()
  expect((await sources.repositories())[0]).toMatchObject({ enabled: true, access: { status: AccessStatus.Denied }, failure: { code: OperationErrorCode.Misconfigured } })

  // The listing works, and the token expires before the diff is read.
  let isLost = true
  github.fail = call => {
    if (isLost && !call.startsWith("list")) throw new AccessRefused(AccessStatus.NotFound)
  }
  clock.advance(syncEveryMs)
  expect(await sources.drain()).toMatchObject({ failed: 0, pending: 1 })
  expect((await sources.repositories())[0]!.access.status).toBe(AccessStatus.NotFound)
  isLost = false
  await sources.checkAccess(REPOSITORY)
  expect(await sources.drain()).toMatchObject({ admitted: 1, pending: 0 })
  expect(await statesOf()).toEqual({ 41: DeliveryState.Admitted })
})

test.each<[string, () => Error]>([
  ["is refused", () => new AccessRefused(AccessStatus.Denied)],
  ["does not answer", () => new OperationError(OperationErrorCode.Unavailable, "Simulated")],
  ["limits the rate", () => new RateLimited(new Date(START + 60 * 60_000))],
])("a command whose collection %s fails instead of reporting that there was nothing", async (_, error) => {
  const github = new FakeGitHub([fromScenario("webLimit")])
  const { sources } = startProcess(github, [])
  await sources.addRepository(REPOSITORY)
  github.fail = () => {
    throw error()
  }
  const logged: string[] = []
  const run = (command: string) => parseSourcesCommand([command, REPOSITORY.toUpperCase()])!(sources, event => void logged.push(event))
  expect(await run("backfill")).toBe(false)
  expect(logged).toContain("collection_incomplete")
})

test("a pull request that is gone while its repository is not fails alone", async () => {
  const github = new FakeGitHub([fromScenario("webLimit"), fromScenario("importLimit")])
  github.fail = call => {
    if (call === "read 41") throw new AccessRefused(AccessStatus.NotFound)
  }
  const { sources, statesOf } = startProcess(github, [observed()])
  await sources.addRepository(REPOSITORY)
  await sources.backfill(REPOSITORY)
  expect(await sources.drain()).toMatchObject({ admitted: 1, failed: 1, pending: 0 })
  expect(await statesOf()).toEqual({ 41: DeliveryState.Failed, 42: DeliveryState.Admitted })
})

test("a missing model key halts this process and costs no attempt", async () => {
  const { sources } = startProcess(new FakeGitHub([]), [{ error: OperationErrorCode.Misconfigured }])
  await sources.addDocument({ name: "a.md", content: "# A" })
  expect(await sources.drain()).toMatchObject({ failed: 0, pending: 1, halted: true })
  expect((await sources.documents())[0]!.versions[0]!.processing).toMatchObject({ state: DeliveryState.Pending, attempts: 0 })
})

const { rule, exception } = DOCUMENTS

test("a new version is a Source of its own, and each version keeps its text, Beliefs and findings", async () => {
  const cited: BeliefRef[][] = []
  const findings = { citing: async ({ beliefs }: { beliefs: BeliefRef[] }) => (cited.push(beliefs), ["T-1"]) }
  const line = (lines: string, quote: string) => answer(extracted({ claim: quote, evidence: [{ lines, quote }] }))
  const steps = [line("L2", "limited to 20 MB."), line("L5", "Uploads over 1 GB are refused.")]
  const { sources, core } = startProcess(new FakeGitHub([]), steps, { findings })
  const first = { document: rule.name, version: 1 }
  expect(await sources.addDocument({ name: rule.name, content: rule.text })).toEqual({ ...first, created: true })
  await sources.drain()

  const text = `${rule.text}Uploads over 1 GB are refused.\n`
  // The same content again is no new version, and other content is one only if it is asked for.
  for (const same of [sources.addDocument({ name: rule.name, content: rule.text }), sources.addVersion({ name: rule.name, content: rule.text })]) {
    expect(await same).toEqual({ ...first, created: false })
  }
  await expect(sources.addDocument({ name: rule.name, content: text })).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
  await expect(sources.addVersion({ name: "unknown.md", content: text })).rejects.toMatchObject({ code: OperationErrorCode.InvalidInput })
  const second = { document: rule.name, version: 2 }
  const added = await Promise.all([1, 2].map(() => sources.addVersion({ name: rule.name, content: text })))
  expect(added.map(({ version, created }) => [version, created]).sort()).toEqual([[2, false], [2, true]])
  await sources.drain()

  const [document] = await sources.documents()
  expect(document!.versions.map(({ version, lines, processing }) => [version, lines, processing.state])).toEqual([
    [2, 5, DeliveryState.Admitted],
    [1, 4, DeliveryState.Admitted],
  ])
  expect([await sources.versionText(first), await sources.versionText(second)]).toEqual([rule.text, text])
  const [old, recent] = [(await sources.cognitionOf(first))!, (await sources.cognitionOf(second))!]
  const [oldBelief, recentBelief] = [old.beliefs[0]!, recent.beliefs[0]!]
  expect(cited).toEqual([oldBelief, recentBelief].map(belief => [refOf(belief)]))
  expect(old.findings).toEqual(["T-1"])
  // The evidence of each version names a line of that version's own text.
  const read = async ({ basis }: typeof oldBelief) => {
    const found = await core.readSource(basis.source_refs[0]!)
    return found.status === ReadStatus.Ok ? [found.value.source.origin.version, new TextDecoder().decode(found.value.bytes)] : null
  }
  expect(await read(oldBelief)).toEqual(["1", "Attachments sent from the web editor are limited to 20 MB."])
  expect(await read(recentBelief)).toEqual(["2", "Uploads over 1 GB are refused."])
})

test("versions that two processes add at the same time get numbers of their own, and none repeats the one before it", async () => {
  const [one, two] = [startProcess(new FakeGitHub([]), []), startProcess(new FakeGitHub([]), [])]
  const input = (text: string) => ({ name: "rules.md", content: text })
  await one.sources.addDocument(input("first"))
  const added = await Promise.all(["b", "b", "c", "c", "b", "b", "c", "c"].map((text, index) => (index % 2 ? one : two).sources.addVersion(input(text))))
  const texts = await migrated.database.db.execute<{ version: number; text: string }>(sql`select version, text from intake_document_versions order by version`)
  expect(texts.map(({ version }) => version)).toEqual(texts.map((_, index) => index + 1))
  expect(texts.filter(({ text }, index) => text === texts[index - 1]?.text)).toEqual([])
  expect(added.filter(({ created }) => created)).toHaveLength(texts.length - 1)
})

test("a document without a Belief keeps its version and history, and unbound findings are unknown", async () => {
  const { sources } = startProcess(new FakeGitHub([]), [], { gateway: routedModel({ "Nothing here": [answer()], "Bulk import": [stated()] }) })
  await sources.addDocument({ name: "empty.md", content: "# Nothing here\n", guidance: true })
  await sources.addDocument({ name: exception.name, content: exception.text })
  expect(await sources.drain()).toMatchObject({ admitted: 1, empty: 1 })
  const empty = (await sources.documents()).find(({ name }) => name === "empty.md")!.versions[0]!
  expect(empty.processing).toMatchObject({ state: DeliveryState.Empty, attempts: 1, failure: null, settledAt: expect.any(String) })
  const key = { document: "empty.md", version: 1 }
  expect(await sources.versionText(key)).toBe("# Nothing here\n")
  expect(await sources.cognitionOf(key)).toBeNull()
  expect(await commitCount()).toBe(1)
  // Nothing was admitted, so there is nothing to maintain.
  expect(await sources.pendingMaintenance()).toEqual([])
  expect((await sources.cognitionOf({ document: exception.name, version: 1 }))!.findings).toBeNull()
})

test("only admitted versions of guidance documents are handed to maintenance, until each is acknowledged", async () => {
  const github = new FakeGitHub([fromScenario("webLimit")])
  const { sources } = startProcess(github, [], {
    gateway: routedModel({ "diff --git": [observed()], "Bulk import": [stated()], "Upload rules": [stated(), stated()] }),
  })
  await sources.addRepository(REPOSITORY)
  await sources.backfill(REPOSITORY)
  await sources.addDocument({ name: rule.name, content: rule.text, guidance: true })
  await sources.addDocument({ name: exception.name, content: exception.text })
  expect(await sources.pendingMaintenance()).toEqual([])
  expect(await sources.drain()).toMatchObject({ admitted: 3 })
  expect((await sources.documents()).map(({ name, guidance }) => [name, guidance])).toEqual([[exception.name, false], [rule.name, true]])

  const key = { document: rule.name, version: 1 }
  const [pending, ...others] = await sources.pendingMaintenance()
  const cognition = (await sources.cognitionOf(key))!
  const beliefs = cognition.beliefs.map(refOf)
  expect([pending, others]).toEqual([{ ...key, operationId: cognition.operationId, beliefs }, []])

  // The flag counts when the handoff is read. Off withdraws it, on offers what nobody acknowledged.
  await sources.setGuidance(rule.name, false)
  expect(await sources.pendingMaintenance()).toEqual([])
  await sources.setGuidance(rule.name, true)
  await sources.setGuidance(exception.name, true)
  expect((await sources.pendingMaintenance()).map(({ document }) => document).sort()).toEqual([exception.name, rule.name])

  expect([await sources.acknowledge(key), await sources.acknowledge(key)]).toEqual([true, false])
  await sources.addVersion({ name: rule.name, content: `${rule.text}More.\n` })
  await sources.drain()
  expect((await sources.pendingMaintenance()).map(({ document, version }) => `${document}@${version}`)).toEqual([`${exception.name}@1`, `${rule.name}@2`])

  // A check that ends after a person turned the setting off is done all the same, so nothing pays for it again.
  await sources.setGuidance(exception.name, false)
  expect(await sources.acknowledge({ document: exception.name, version: 1 })).toBe(true)
  await sources.setGuidance(exception.name, true)
  expect((await sources.pendingMaintenance()).map(({ document }) => document)).toEqual([rule.name])
  expect(await sources.acknowledge({ document: rule.name, version: 3 })).toBe(false)
})

test("a stop gives running work back without spending an attempt", async () => {
  const reached = Promise.withResolvers<void>()
  const hanging: ModelGateway = {
    generate: (_, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true })
        reached.resolve()
      }),
  }
  const { sources } = startProcess(new FakeGitHub([]), [], { gateway: hanging })
  await sources.addDocument({ name: rule.name, content: rule.text })
  await sources.poll()
  await reached.promise
  await sources.stop()
  const { processing } = (await sources.documents())[0]!.versions[0]!
  expect(processing).toMatchObject({ state: DeliveryState.Pending, attempts: 0, failure: null })
  const next = startProcess(new FakeGitHub([]), [stated()])
  expect(await next.sources.drain()).toMatchObject({ admitted: 1, pending: 0 })
})

test("the composed application collects on its own once it is started, and stops with the application", async () => {
  const github = new FakeGitHub([fromScenario("webLimit")])
  const config = { databaseUrl: migrated.url, memoryDatabaseUrl: memoryUrlOf(migrated.url), host: "127.0.0.1", port: 0 }
  // Without delivery, so that no model is asked.
  const app = await compose(config, { log: () => {}, github, sourcesPolicy: { concurrentDeliveries: 0 } })
  await app.sources.addRepository(REPOSITORY)
  await app.sources.backfill(REPOSITORY)
  expect(github.calls).toEqual([])
  app.collection.start()
  while (!(await app.sources.repositories())[0]!.lastSyncedAt) await Bun.sleep(5)
  expect((await app.sources.repositories())[0]!.pullRequests).toMatchObject({ pending: 1 })
  await app.close()
  expect(github.calls).toEqual(["list 1", "list 1"])
})

test("an answer to an earlier token ends with that token, and the present one is asked at once", async () => {
  const github = new FakeGitHub([fromScenario("webLimit")])
  const { sources, statesOf } = startProcess(github, [observed()])
  await sources.addRepository(REPOSITORY)
  await sources.backfill(REPOSITORY)
  let isEarlier = true
  github.fail = async () => {
    if (!isEarlier) return
    isEarlier = false
    await sources.tokenChanged()
    throw new AccessRefused(AccessStatus.Denied)
  }
  expect(await sources.drain()).toMatchObject({ admitted: 1, pending: 0 })
  expect((await sources.repositories())[0]).toMatchObject({ access: { status: AccessStatus.Authorized }, failure: null, pausedUntil: null })
  expect(await statesOf()).toEqual({ 41: DeliveryState.Admitted })
})

test("a pause that an earlier token causes just after a change ends at once", async () => {
  const github = new FakeGitHub([fromScenario("webLimit")])
  let version = 1
  const { sources, statesOf } = startProcess(github, [observed()], { credentialVersion: async () => version })
  await sources.addRepository(REPOSITORY)
  await sources.backfill(REPOSITORY)
  // The change ends every pause that is there, and both answers to the earlier token come later.
  const refused = ["read 41", `access ${REPOSITORY}`]
  github.fail = async call => {
    if (call !== refused[0]) return
    refused.shift()
    if (version === 1) {
      version = 2
      await sources.tokenChanged()
    }
    throw new AccessRefused(AccessStatus.Denied)
  }
  expect(await sources.drain()).toMatchObject({ admitted: 1, pending: 0 })
  expect(refused).toEqual([])
  expect((await sources.repositories())[0]).toMatchObject({ failure: null, pausedUntil: null })
  expect(await statesOf()).toEqual({ 41: DeliveryState.Admitted })
})

test("another token keeps the switch of a person: what is disabled or archived is not collected", async () => {
  const github = new FakeGitHub([fromScenario("webLimit")])
  const { sources } = startProcess(github, [])
  github.fail = () => {
    throw new AccessRefused(AccessStatus.Denied)
  }
  for (const name of ["example/off", "example/gone"]) {
    await sources.addRepository(name)
    await sources.checkAccess(name)
  }
  await sources.setEnabled("example/off", false)
  await sources.setArchived("example/gone", true)
  github.calls.length = 0
  await sources.tokenChanged()
  await sources.drain()
  expect(github.calls).toEqual([])
  expect((await sources.repositories()).map(({ repository, enabled, access }) => [repository, enabled, access.status])).toEqual([["example/gone", false, AccessStatus.Denied], ["example/off", false, AccessStatus.Unknown]])
})

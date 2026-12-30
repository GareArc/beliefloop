// What a person selects of the sources: the period of a repository, whether it is followed, one pull request alone, and
// material that is only read. The Sources module, Providers, Lifecycle, handlers and PostgreSQL are real. GitHub is a
// SIMULATED FakeGitHub and the model a SIMULATED ScriptedModel, so nothing here proves extraction quality.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { OperationError, OperationErrorCode } from "@beliefloop/contracts"
import { ApiError, INGESTION_PROGRESS_OPERATIONS, INTAKE_OPERATIONS, IngestionProgress, Material, MATERIAL_OPERATIONS, type MaterialRequest, type OperationInput, type OperationResult, SYNC_HISTORY } from "@beliefloop/contracts/http"
import { DOCUMENTS } from "../../evals/development/scenario"
import { createIngestionProgressHandlers } from "../../src/application/ingestion-progress"
import { createIntakeService } from "../../src/application/intake"
import { audited, intakeRules, operatorSources } from "../../src/application/audit"
import type { Audit } from "../../src/modules/audit"
import { createMaterialHandlers, createMaterialReader } from "../../src/application/materials"
import { createApi } from "../../src/http/api"
import { createGitHubReader } from "../../src/infrastructure/github/reader"
import { createIngestionProgressRecords } from "../../src/infrastructure/postgres/ingestion-progress-records"
import { createIntakeStore } from "../../src/infrastructure/postgres/intake-store"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { AccessRefused, createSources, DEFAULT_SOURCES_POLICY, RateLimited } from "../../src/modules/sources"
import { ControlledClock } from "../clock"
import type { ScriptedStep } from "../doubles/model"
import { FakeGitHub, type FakePullRequest, fromScenario } from "../github"
import { principalOf } from "../identity"
import { answer, extracted, ingestionHarness, routedModel } from "../ingestion-harness"
import { contentsOf, createStoredCore, emptyBeliefSpace } from "./canonical"
import { createMigratedDatabase } from "./support"

const START = Date.parse("2026-03-04T00:00:00.000Z")
const DAY = 24 * 3_600_000
const HARBOR = "example/harbor"
const harbor = { owner: "example", name: "harbor" }
const { rule } = DOCUMENTS
const { syncEveryMs, retryDelayMs, attempts } = DEFAULT_SOURCES_POLICY
const admin = principalOf("alex", "admin")
const member = principalOf("robin")

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
beforeAll(async () => {
  migrated = await createMigratedDatabase()
})
afterAll(() => migrated.drop())
beforeEach(async () => {
  await emptyBeliefSpace(migrated.database)
  await migrated.database.db.execute(
    sql`truncate intake_repositories, intake_pull_requests, intake_documents, intake_document_versions, intake_deliveries, intake_syncs, trace_runs, trace_events cascade`,
  )
})

const day = (daysAgo: number) => new Date(START - daysAgo * DAY).toISOString()
// One merged pull request with its own diff, so that each is a capture of its own.
const merged = (number: number, daysAgo: number, overrides: Partial<FakePullRequest> = {}): FakePullRequest => {
  const mergedAt = day(daysAgo)
  const diff = `diff --git a/limits/${number}.yaml b/limits/${number}.yaml\n--- a/limits/${number}.yaml\n+++ b/limits/${number}.yaml\n@@ -1 +1 @@\n-limit: 1\n+limit: ${number}\n`
  return fromScenario("webLimit", { number, title: `Change ${number}`, headRevision: `a${number}`, mergedAt, updatedAt: mergedAt, diff, ...overrides })
}
const observed = answer(extracted({ kind: "observed", claim: "The change sets a limit", evidence: [{ lines: "L1", quote: "diff --git" }] }))
const stated = answer(extracted({ claim: "Attachments have a limit", evidence: [{ lines: "L1", quote: "#" }] }))
const nothing: ScriptedStep = answer()

type Operations = typeof INTAKE_OPERATIONS
type Name = keyof Operations
type Input<K extends Name> = Partial<OperationInput<Operations[K]>>
const MARKERS = (numbers: number[]) => Object.fromEntries(numbers.map(number => [`limits/${number}.yaml`, [observed]]))

// One server process on the shared database. `gate` is what an Admin and the deployment decide about paid calls.
function startServer(github = new FakeGitHub([]), routes: Record<string, ScriptedStep[]> = MARKERS(github.pullRequests.map(({ number }) => number)), clock = new ControlledClock(START)) {
  const gate = { isPaused: false, reason: null as string | null, hasModel: true }
  const core = createStoredCore(migrated.database)
  const { ingestion } = ingestionHarness({ lifecycle: core, gateway: routedModel(routes), store: createPostgresTraceStore(migrated.database) })
  const paidWork = { isPaused: async () => gate.isPaused, configuration: async () => ({ version: 0, effective: "" }) }
  const sources = createSources({ store: createIntakeStore(migrated.database, SYNC_HISTORY), github, ingestion, canonical: core, clock, log: () => {}, paidWork, findings: { citing: async () => [] } })
  const moment = { sources, hasModelKey: async () => gate.hasModel, paidCalls: async () => gate, now: () => clock.now() }
  const intake = createIntakeService({ ...moment, tickets: { get: async () => null } as never, tokenState: async () => ({ isSet: false, isReadable: true }) })
  const materials = createMaterialReader({ sources, recordOf: intake.recordOf, clock })
  const progress = createIngestionProgressHandlers({ ...moment, records: createIngestionProgressRecords(migrated.database) })

  // As the HTTP layer does it: the input through its schema, and the answer too.
  async function call<K extends Name>(name: K, input: Input<K> = {}): Promise<OperationResult<Operations[K]>> {
    const operation = INTAKE_OPERATIONS[name] as any
    const { params = {}, query = {}, body } = input as { params?: object; query?: object; body?: unknown }
    const parsed = { principal: admin, params: operation.params.parse(params), query: operation.query.parse(query), body: operation.body.parse(body ?? (operation.method === "GET" ? undefined : {})) }
    return operation.response.parse(await (intake.handlers[name] as any)(parsed))
  }
  const refused = async (work: Promise<unknown>) => {
    const error = await work.then(
      () => null,
      thrown => thrown,
    )
    if (error === null) throw new Error("Nothing was refused")
    return { code: (error as ApiError).code as string, message: (error as Error).message }
  }
  const read = async (request: MaterialRequest, who = admin) => Material.parse(await materials.read(who, request))
  const progressNow = async () => INGESTION_PROGRESS_OPERATIONS.getIngestionProgress.response.parse(await progress.getIngestionProgress({ principal: member, params: {}, query: {} } as never)) as IngestionProgress
  const collected = async () => (await sources.pullRequests(HARBOR)).map(({ number }) => number).sort((a, b) => a - b)
  return { sources, clock, gate, call, refused, read, progressNow, collected, intake, materials }
}
// Everything that the collection knows and the Core holds, to show that a reading changed nothing of it.
async function everything() {
  const names = ["intake_repositories", "intake_pull_requests", "intake_documents", "intake_document_versions", "intake_deliveries", "intake_syncs"]
  const rows = await Promise.all(names.map(async name => [name, [...(await migrated.database.db.execute(sql.raw(`select to_jsonb(t) as row from ${name} t order by 1`)))]]))
  return { ...Object.fromEntries(rows), core: await contentsOf(migrated.database) }
}
const cursors = ({ collectFrom, continuousSync, backfill, enabled }: { collectFrom: string; continuousSync: boolean; backfill: unknown; enabled: boolean }) => ({ collectFrom, continuousSync, backfill, enabled })

test("the scope that a person confirms is the scope that is collected", async () => {
  const history = [merged(1, 100), merged(2, 60), merged(3, 20), merged(4, 5)]
  const scopes: [name: string, body: Record<string, unknown>, expected: number[]][] = [
    ["future changes only", {}, [9]],
    ["7 days", { history: { since: day(7) } }, [4, 9]],
    ["30 days", { history: { since: day(30) } }, [3, 4, 9]],
    ["90 days", { history: { since: day(90) } }, [2, 3, 4, 9]],
    ["a range that is over", { history: { since: day(90), until: day(10) } }, [2, 3, 9]],
    ["a range, once", { continuousSync: false, history: { since: day(90), until: day(10) } }, [2, 3]],
    ["30 days, once", { continuousSync: false, history: { since: day(30) } }, [3, 4]],
  ]
  for (const [name, body, expected] of scopes) {
    await migrated.database.db.execute(sql`truncate intake_repositories, intake_pull_requests, intake_deliveries, intake_syncs cascade`)
    await emptyBeliefSpace(migrated.database)
    const github = new FakeGitHub([...history])
    const { sources, clock, call, collected } = startServer(github, MARKERS([1, 2, 3, 4, 9]))
    const added = await call("addRepository", { body: { repository: HARBOR, ...body } } as never)
    expect(added.continuousSync, name).toBe(body.continuousSync !== false)
    await sources.drain()
    // Merged a day later, and read by the next sync if there is one.
    github.pullRequests.push(merged(9, -1))
    clock.advance(2 * DAY)
    await sources.drain()
    expect(await collected(), name).toEqual(expected)
  }
})

test("a repository that is imported once is never read again, and can still be followed from the moment of the switch", async () => {
  const github = new FakeGitHub([merged(3, 20)])
  const { sources, clock, call, collected, refused } = startServer(github, MARKERS([3, 5, 6]))
  await call("addRepository", { body: { repository: HARBOR, continuousSync: false, history: { since: day(30) } } })
  await sources.drain()
  expect(await call("getRepository", { params: harbor })).toMatchObject({ enabled: true, continuousSync: false, nextSyncAt: null, status: { reason: "sync_off" }, backfill: { since: day(30), until: day(0), state: "finished" } })
  expect((await call("getRepository", { params: harbor })).allowedActions).toContain("enable_sync")

  const calls = github.calls.length
  github.pullRequests.push(merged(5, -1))
  clock.advance(5 * syncEveryMs + 2 * DAY)
  await sources.drain()
  expect(github.calls).toHaveLength(calls)
  expect(await refused(call("syncRepository", { params: harbor }))).toMatchObject({ code: "conflict", message: expect.stringContaining("continuous sync") })

  // What was merged in between was never asked for, so it stays out.
  expect(await call("setRepository", { params: harbor, body: { continuousSync: true } })).toMatchObject({ continuousSync: true, collectFrom: clock.now().toISOString() })
  await sources.drain()
  expect(await collected()).toEqual([3])
  const later = new Date(clock.now().getTime() + 1_000).toISOString()
  github.pullRequests.push(merged(6, 0, { mergedAt: later, updatedAt: later }))
  clock.advance(syncEveryMs + 2_000)
  await sources.drain()
  expect(await collected()).toEqual([3, 6])

  // Switched off, it keeps what it has.
  expect(await call("setRepository", { params: harbor, body: { continuousSync: false } })).toMatchObject({ continuousSync: false, status: { reason: "sync_off" }, pullRequests: { admitted: 2 } })
  const after = github.calls.length
  clock.advance(DAY)
  await sources.drain()
  expect(github.calls).toHaveLength(after)
})

test("a second period joins the one that is read if they touch, waits for its end if not, and never widens the sync", async () => {
  const github = new FakeGitHub([merged(1, 100), merged(2, 60), merged(3, 20), merged(4, 5)])
  const { sources, call, collected, refused } = startServer(github)
  await call("addRepository", { body: { repository: HARBOR } })
  const { collectFrom } = await call("backfillRepository", { params: harbor, body: { since: day(30), until: day(10) } })
  expect(collectFrom).toBe(day(0))
  expect(await refused(call("backfillRepository", { params: harbor, body: { since: day(120), until: day(90) } }))).toMatchObject({ code: "conflict", message: expect.stringContaining("still being read") })
  expect((await call("backfillRepository", { params: harbor, body: { since: day(70), until: day(25) } })).backfill).toMatchObject({ since: day(70), until: day(10) })
  await sources.drain()
  expect(await collected()).toEqual([2, 3])
  await call("backfillRepository", { params: harbor, body: { since: day(120), until: day(90) } })
  await sources.drain()
  expect(await collected()).toEqual([1, 2, 3])
  for (const body of [{ since: day(5), until: day(6) }, { since: day(-1) }]) expect((await refused(call("backfillRepository", { params: harbor, body }))).code).toBe("invalid_input")
})

test("a repository that is refused or limited keeps what was selected, and goes on with it", async () => {
  const github = new FakeGitHub([merged(3, 20), merged(4, 5)])
  const { sources, clock, call, collected } = startServer(github)
  github.fail = () => {
    throw new RateLimited(new Date(clock.now().getTime() + 60_000))
  }
  await call("addRepository", { body: { repository: HARBOR, continuousSync: false, history: { since: day(30), until: day(10) } } })
  await sources.drain()
  expect(await call("getRepository", { params: harbor })).toMatchObject({ status: { reason: "rate_limited" }, backfill: { finishedAt: null } })
  github.fail = () => {}
  clock.advance(61_000)
  await sources.drain()
  expect(await collected()).toEqual([3])
  expect((await call("getRepository", { params: harbor })).status.reason).toBe("sync_off")
})

test("a pull request that is updated while a period is read is not lost, also across a rate limit in the middle", async () => {
  for (const scope of [{ continuousSync: false, history: { since: day(30) } }, { history: { since: day(30), until: day(1) } }]) {
    await migrated.database.db.execute(sql`truncate intake_repositories, intake_pull_requests, intake_deliveries, intake_syncs cascade`)
    await emptyBeliefSpace(migrated.database)
    const github = new FakeGitHub([merged(1, 2), merged(2, 3), merged(3, 4), merged(4, 5), merged(5, 6), merged(6, 7)])
    const { sources, clock, call, collected, progressNow } = startServer(github)
    await call("addRepository", { body: { repository: HARBOR, ...scope } } as never)
    let isInterrupted = false
    github.fail = call => {
      if (call !== "list 2" || isInterrupted) return
      isInterrupted = true
      // Somebody comments on the oldest one, so it moves from the last page to the first, which was read already.
      const oldest = github.pullRequests.findIndex(({ number }) => number === 6)
      github.pullRequests[oldest] = { ...github.pullRequests[oldest]!, updatedAt: clock.now().toISOString() }
      throw new RateLimited(new Date(clock.now().getTime() + 60_000))
    }
    await sources.drain()
    expect((await progressNow()).repositories[0]!.backfill!.isTotalKnown).toBe(false)
    clock.advance(61_000)
    await sources.drain()
    expect(await collected()).toEqual([1, 2, 3, 4, 5, 6])
    expect((await progressNow()).repositories[0]!.backfill).toMatchObject({ isTotalKnown: true, counts: { accepted: 6 } })
  }
})

test("a process that dies at the end of an import leaves no sync that never ends", async () => {
  const { sources, clock, call } = startServer(new FakeGitHub([merged(3, 20)]))
  await call("addRepository", { body: { repository: HARBOR, continuousSync: false, history: { since: day(30) } } })
  await sources.drain()
  // The last page was recorded, and the claim was not given back any more.
  const leaseEnd = new Date(clock.now().getTime() + 60_000).toISOString()
  await migrated.database.db.execute(sql`update intake_repositories set claim = ${crypto.randomUUID()}, next_sync_at = ${leaseEnd}::timestamptz`)
  await sources.drain()
  expect((await call("getRepository", { params: harbor })).isSyncing).toBe(true)
  clock.advance(61_000)
  await sources.drain()
  expect(await call("getRepository", { params: harbor })).toMatchObject({ isSyncing: false, status: { reason: "sync_off" } })
  expect((await sources.syncs(HARBOR, { limit: 10, offset: 0 })).total).toBe(1)
})

const url = (number: number, repository = HARBOR) => `https://github.com/${repository}/pull/${number}`

test("one pull request is taken in alone: its repository is not followed, and nothing else of it is read", async () => {
  const github = new FakeGitHub([merged(3, 20), merged(4, 5)])
  const { sources, clock, call, collected, refused } = startServer(github)
  const { pullRequest, isNew } = await call("importPullRequest", { body: { url: url(3) } })
  expect({ isNew, pullRequest }).toMatchObject({ isNew: true, pullRequest: { repository: HARBOR, number: 3, title: "Change 3", headRevision: "a3", requestedAt: day(0), status: { reason: "queued" } } })
  clock.advance(1_000)
  await sources.drain()
  clock.advance(2 * DAY)
  await sources.drain()
  expect(github.calls).toEqual(["describe 3", "read 3"])
  expect(await collected()).toEqual([3])
  expect(await call("getRepository", { params: harbor })).toMatchObject({ continuousSync: false, backfill: null, status: { reason: "sync_off" }, pullRequests: { admitted: 1 } })

  // A head that was read before is refused for a known one too.
  expect(await refused(call("importPullRequest", { body: { url: url(3), headRevision: "a2" } }))).toMatchObject({ code: "conflict", message: expect.stringContaining("has changed") })
  // The same address again, in another spelling, is the same record and costs nothing.
  const again = await call("importPullRequest", { body: { url: "https://github.com/Example/Harbor/pull/3/files#diff-1" } })
  expect(again).toMatchObject({ isNew: false, pullRequest: { requestedAt: day(0), status: { reason: "admitted" }, beliefCount: 1 } })
  await sources.drain()
  expect(github.calls).toHaveLength(2)
  expect((await contentsOf(migrated.database)).commits).toHaveLength(1)
})

test("one pull request of a followed repository moves none of its cursors, and the sync does not take it in twice", async () => {
  const github = new FakeGitHub([merged(1, 100), merged(4, 5)])
  const { sources, clock, call, collected } = startServer(github)
  await call("addRepository", { body: { repository: HARBOR, history: { since: day(7) } } })
  await sources.drain()
  const before = await call("getRepository", { params: harbor })
  await call("importPullRequest", { body: { url: url(1) } })
  await sources.drain()
  const after = await call("getRepository", { params: harbor })
  expect(cursors(after)).toEqual(cursors(before))
  expect(after.lastSyncedAt).toBe(before.lastSyncedAt)
  expect(await collected()).toEqual([1, 4])
  // A period that holds it finds it again.
  await call("backfillRepository", { params: harbor, body: { since: day(120) } })
  clock.advance(syncEveryMs)
  await sources.drain()
  expect((await contentsOf(migrated.database)).commits).toHaveLength(2)
})

test("one pull request is read although its repository is disabled, and waits while it is archived", async () => {
  const github = new FakeGitHub([merged(3, 20), merged(4, 5)])
  const { sources, call, refused } = startServer(github)
  await call("addRepository", { body: { repository: HARBOR } })
  await call("setRepository", { params: harbor, body: { enabled: false } })
  await call("importPullRequest", { body: { url: url(3) } })
  await sources.drain()
  expect((await call("getPullRequest", { params: { ...harbor, number: 3 } })).pullRequest.status.reason).toBe("admitted")

  await call("importPullRequest", { body: { url: url(4) } })
  await call("archiveRepository", { params: harbor })
  await sources.drain()
  expect((await call("getPullRequest", { params: { ...harbor, number: 4 } })).pullRequest.status.reason).toBe("archived")
  expect(await refused(call("importPullRequest", { body: { url: url(4) } }))).toMatchObject({ code: "conflict", message: expect.stringContaining("Restore it") })
  // Restoring only brings it back to the list.
  await call("restoreRepository", { params: harbor })
  await sources.drain()
  expect((await call("getPullRequest", { params: { ...harbor, number: 4 } })).pullRequest.status.reason).toBe("disabled")
  await call("setRepository", { params: harbor, body: { enabled: true } })
  await sources.drain()
  expect((await call("getPullRequest", { params: { ...harbor, number: 4 } })).pullRequest.status.reason).toBe("admitted")
})

// A repository that is known only because one of its pull requests was imported.
async function importedAlone(github: FakeGitHub, numbers: number[]) {
  const server = startServer(github, MARKERS(numbers))
  await server.call("importPullRequest", { body: { url: url(3) } })
  await server.sources.drain()
  return server
}
const at = (milliseconds: number) => new Date(START + 2 * DAY + milliseconds).toISOString()
const mergedAt = (number: number, time: string) => merged(number, 0, { mergedAt: time, updatedAt: time })

test("a period and the sync that are connected together share one moment, so nothing falls between them", async () => {
  const github = new FakeGitHub([merged(3, 20)])
  const { sources, clock, call, collected } = await importedAlone(github, [3, ...Array.from({ length: 20 }, (_, index) => 10 + index)])
  clock.advance(2 * DAY)
  // One merge every 30 seconds, from before the request until long after it.
  for (let index = 0; index < 20; index++) github.pullRequests.push(mergedAt(10 + index, at((index - 2) * 30_000)))
  // Time goes on by a minute whenever somebody looks at it, as it does between two steps of a slow server.
  const now = clock.now.bind(clock)
  clock.now = () => {
    const seen = now()
    clock.advance(60_000)
    return seen
  }
  await call("addRepository", { body: { repository: HARBOR, history: { since: day(30) } } })
  clock.now = now
  clock.advance(2 * DAY)
  await sources.drain()
  expect(await collected()).toEqual([3, ...Array.from({ length: 20 }, (_, index) => 10 + index)])
  expect((await contentsOf(migrated.database)).commits).toHaveLength(21)
})

test("what is merged before, at and after the moment of the connection is collected as it was asked for", async () => {
  for (const [history, expected] of [
    [undefined, [3, 12, 13, 14]],
    [{ since: day(30) }, [3, 10, 11, 12, 13, 14]],
    // A period that is over stays by itself. What lies between it and the sync was not asked for.
    [{ since: day(30), until: day(10) }, [3, 12, 13, 14]],
  ] as const) {
    await migrated.database.db.execute(sql`truncate intake_repositories, intake_pull_requests, intake_deliveries, intake_syncs cascade`)
    await emptyBeliefSpace(migrated.database)
    const github = new FakeGitHub([merged(3, 20)])
    const { sources, clock, call, collected } = await importedAlone(github, [3, 10, 11, 12, 13, 14])
    clock.advance(2 * DAY)
    github.pullRequests.push(mergedAt(10, at(-DAY)), mergedAt(11, at(-1_000)), mergedAt(12, at(0)), mergedAt(13, at(1_000)), mergedAt(14, at(DAY)))
    await call("addRepository", { body: { repository: HARBOR, history } } as never)
    clock.advance(2 * DAY)
    await sources.drain()
    expect(await collected(), JSON.stringify(history)).toEqual([...expected])
  }
})

test("GitHub gives the time of a merge in whole seconds, so what is merged in the second of the connection is collected", async () => {
  for (const isKnown of [false, true]) {
    await migrated.database.db.execute(sql`truncate intake_repositories, intake_pull_requests, intake_deliveries, intake_syncs cascade`)
    await emptyBeliefSpace(migrated.database)
    const github = new FakeGitHub([merged(3, 20)])
    const { sources, clock, call, collected } = isKnown ? await importedAlone(github, [3, 10]) : startServer(github, MARKERS([10]))
    clock.advance(2 * DAY + 400)
    await call("addRepository", { body: { repository: HARBOR } })
    // At 700 ms of this second.
    github.pullRequests.push(mergedAt(10, at(0)))
    clock.advance(DAY)
    await sources.drain()
    expect(await collected()).toEqual(isKnown ? [3, 10] : [10])
  }
})

test("a period and the sync are connected together or not at all", async () => {
  const github = new FakeGitHub([merged(3, 20), merged(4, 5), merged(1, 100)])
  const { sources, call, collected, refused } = await importedAlone(github, [1, 3, 4])
  const connect = (history: object) => call("addRepository", { body: { repository: HARBOR, history } } as never)
  const before = await everything()
  // SIMULATED: the database fails as soon as the sync is switched on.
  await migrated.database.db.execute(sql`create function refuse_sync() returns trigger language plpgsql as $$ begin raise exception 'SIMULATED failure'; end $$`)
  await migrated.database.db.execute(sql`create trigger refuse_sync before update on intake_repositories for each row when (new.continuous_sync and not old.continuous_sync) execute function refuse_sync()`)
  try {
    await refused(connect({ since: day(30) }))
    expect(await everything()).toEqual(before)
  } finally {
    await migrated.database.db.execute(sql`drop trigger refuse_sync on intake_repositories`)
    await migrated.database.db.execute(sql`drop function refuse_sync()`)
  }

  // Another period is still read, and a repository is disabled: neither lets half of it through.
  await call("backfillRepository", { params: harbor, body: { since: day(120), until: day(90) } })
  const reading = await everything()
  expect(await refused(connect({ since: day(30) }))).toMatchObject({ code: "conflict", message: expect.stringContaining("still being read") })
  expect(await everything()).toEqual(reading)
  await sources.drain()
  await call("setRepository", { params: harbor, body: { enabled: false } })
  const disabled = await everything()
  expect(await refused(connect({ since: day(30) }))).toMatchObject({ code: "conflict", message: expect.stringContaining("disabled") })
  expect(await everything()).toEqual(disabled)
  await call("setRepository", { params: harbor, body: { enabled: true } })

  // The same request again and at the same time is one connection.
  await Promise.all([connect({ since: day(30) }), connect({ since: day(30) })])
  await connect({ since: day(30) })
  await sources.drain()
  expect(await collected()).toEqual([1, 3, 4])
  expect((await contentsOf(migrated.database)).commits).toHaveLength(3)
  expect(await call("getRepository", { params: harbor })).toMatchObject({ continuousSync: true, backfill: { since: day(30), until: null, state: "finished" } })
})

test("the same connection that arrives several times, also while it is collected, ends as one", async () => {
  const github = new FakeGitHub([merged(3, 20)])
  const { sources, clock, call, collected } = await importedAlone(github, [3, 10, 11, 12])
  clock.advance(2 * DAY)
  github.pullRequests.push(mergedAt(10, at(-DAY)), mergedAt(11, at(0)))
  const connect = () => call("addRepository", { body: { repository: HARBOR, history: { since: day(30) } } })
  const views = await Promise.all([connect(), connect(), connect()])
  expect(new Set(views.map(view => JSON.stringify(cursors(view)))).size).toBe(1)
  // Two servers collect while it is asked for again and somebody merges.
  const other = startServer(github, MARKERS([3, 10, 11, 12]), clock)
  github.pullRequests.push(mergedAt(12, at(1_000)))
  await Promise.all([sources.drain(), connect(), other.sources.drain(), connect()])
  clock.advance(2 * DAY)
  await sources.drain()
  expect(await collected()).toEqual([3, 10, 11, 12])
  expect((await contentsOf(migrated.database)).commits).toHaveLength(4)
  expect(await call("getRepository", { params: harbor })).toMatchObject({ continuousSync: true, backfill: { state: "finished" } })
})

test("the sync that is switched on while an import reads the listing leaves no gap behind it", async () => {
  const github = new FakeGitHub([merged(1, 2), merged(2, 3), merged(3, 4), merged(4, 5), merged(5, 6)])
  const { sources, clock, call, collected } = startServer(github, MARKERS([1, 2, 3, 4, 5, 6]))
  await call("addRepository", { body: { repository: HARBOR, continuousSync: false, history: { since: day(30) } } })
  let isConnected = false
  github.fail = async name => {
    if (name !== "list 2" || isConnected) return
    isConnected = true
    clock.advance(3_600_000)
    const time = new Date(clock.now().getTime() - 60_000).toISOString()
    github.pullRequests.push(mergedAt(6, time))
    await call("addRepository", { body: { repository: HARBOR, history: { since: day(30) } } })
  }
  await sources.drain()
  expect(isConnected).toBe(true)
  expect(await collected()).toEqual([1, 2, 3, 4, 5, 6])
  expect((await contentsOf(migrated.database)).commits).toHaveLength(6)
})

test("the last thing that a person said about a pull request and its repository decides", async () => {
  const importIt = { importPullRequest: { body: { url: url(3) } } }
  const set = (enabled: boolean) => ({ setRepository: { params: harbor, body: { enabled } } })
  const archive = { archiveRepository: { params: harbor } }
  const restore = { restoreRepository: { params: harbor } }
  const sequences: [name: string, steps: Record<string, object>[], reason: "admitted" | "disabled" | "archived"][] = [
    ["disable, import", [set(false), importIt], "admitted"],
    ["import, disable", [importIt, set(false)], "disabled"],
    ["import, archive", [importIt, archive], "archived"],
    ["import, archive, restore", [importIt, archive, restore], "disabled"],
    ["disable, import, archive, restore", [set(false), importIt, archive, restore], "disabled"],
    ["import, archive, restore, enable", [importIt, archive, restore, set(true)], "admitted"],
    ["import, disable, enable", [importIt, set(false), set(true)], "admitted"],
    ["import, disable, import", [importIt, set(false), importIt], "admitted"],
    ["import, disable, import, enable, disable", [importIt, set(false), importIt, set(true), set(false)], "disabled"],
    ["disable, import, disable", [set(false), importIt, set(false)], "disabled"],
    // To enable what is enabled, or to restore what is not archived, takes nothing back.
    ["disable, import, restore", [set(false), importIt, restore], "admitted"],
  ]
  for (const [name, steps, reason] of sequences) {
    await migrated.database.db.execute(sql`truncate intake_repositories, intake_pull_requests, intake_deliveries, intake_syncs cascade`)
    await emptyBeliefSpace(migrated.database)
    const github = new FakeGitHub([merged(3, 20)])
    const first = startServer(github)
    // Known and enabled before the first step, and nothing is read before the last one.
    await first.call("addRepository", { body: { repository: HARBOR } })
    first.gate.isPaused = true
    let requestedAt: string | null = null
    for (const step of steps) {
      for (const [operation, input] of Object.entries(step)) await first.call(operation as Name, input as never)
      if (step === importIt) requestedAt ??= first.clock.now().toISOString()
      first.clock.advance(1_000)
    }
    // Paid work waits for its release, whatever a person asked for.
    await first.sources.drain()
    expect(github.calls.filter(call => call.startsWith("read")), name).toEqual([])
    const isWaiting = reason === "admitted"
    const shown = async (server: typeof first) => (await server.call("getPullRequest", { params: { ...harbor, number: 3 } })).pullRequest
    expect((await shown(first)).status.reason, name).toBe(isWaiting ? "paid_calls_paused" : reason)

    // It holds after a restart too.
    const second = startServer(github, undefined, first.clock)
    await second.sources.drain()
    expect((await shown(second)).status.reason, name).toBe(reason)
    expect(github.calls.filter(call => call.startsWith("read")), name).toEqual(isWaiting ? ["read 3"] : [])
    // How it came here stays as it was.
    expect((await shown(second)).requestedAt, name).toBe(requestedAt)
    const progress = await second.progressNow()
    expectConsistent(progress)
    if (reason !== "archived") expect(progress.total, name).toMatchObject(isWaiting ? { admitted: 1, held: 0 } : { admitted: 0, held: 1 })
  }
})

test("whatever is decided about a repository while an import still asks GitHub is the later decision", async () => {
  const enable: [Name, object] = ["setRepository", { params: harbor, body: { enabled: true } }]
  const disable: [Name, object] = ["setRepository", { params: harbor, body: { enabled: false } }]
  const archive: [Name, object] = ["archiveRepository", { params: harbor }]
  const restore: [Name, object] = ["restoreRepository", { params: harbor }]
  const add: [Name, object] = ["addRepository", { body: { repository: HARBOR } }]
  const again: [Name, object] = ["importPullRequest", { body: { url: url(3) } }]
  // The clock stands still, so no time tells these apart.
  for (const [name, before, meanwhile, reason] of [
    ["nothing happens to an enabled one", [add], [], "admitted"],
    ["nothing happens to a disabled one", [add, disable], [], "admitted"],
    ["disabled", [add], [disable], "disabled"],
    ["disabled and enabled", [add], [disable, enable], "admitted"],
    ["disabled, enabled and disabled", [add], [disable, enable, disable], "disabled"],
    ["archived and restored", [add], [archive, restore], "disabled"],
    ["a disabled one is enabled", [add, disable], [enable], "admitted"],
    ["a disabled one is enabled and disabled", [add, disable], [enable, disable], "disabled"],
    ["a disabled one is disabled again", [add, disable], [disable], "disabled"],
    ["a disabled one is archived and restored", [add, disable], [archive, restore], "disabled"],
    ["an archived one is restored", [add, archive], [restore], "admitted"],
    ["an unknown one is added", [], [add], "admitted"],
    ["an unknown one is added and disabled", [], [add, disable], "disabled"],
    ["another import comes after the disable", [add, disable], [enable, disable, again], "admitted"],
    ["an enabled one is disabled and another import comes", [add], [disable, again], "admitted"],
    ["another import comes before the disable", [add, disable], [again, disable], "disabled"],
  ] as [string, [Name, object][], [Name, object][], string][]) {
    await migrated.database.db.execute(sql`truncate intake_repositories, intake_pull_requests, intake_deliveries, intake_syncs cascade`)
    await emptyBeliefSpace(migrated.database)
    const github = new FakeGitHub([merged(3, 20)])
    const { sources, call } = startServer(github)
    for (const [operation, input] of before) await call(operation, input as never)
    const describe = github.describePullRequest.bind(github)
    github.describePullRequest = async (...asked) => {
      github.describePullRequest = describe
      for (const [operation, input] of meanwhile) await call(operation, input as never)
      return describe(...asked)
    }
    await call("importPullRequest", { body: { url: url(3) } })
    await sources.drain()
    expect((await call("getPullRequest", { params: { ...harbor, number: 3 } })).pullRequest, name).toMatchObject({ status: { reason }, requestedAt: expect.any(String) })
  }
})

test("an import by the earlier name of a repository is held by a disable of the present one", async () => {
  const github = new FakeGitHub([merged(3, 20)])
  const { sources, call } = startServer(github)
  await call("addRepository", { body: { repository: HARBOR } })
  const describe = github.describePullRequest.bind(github)
  github.describePullRequest = async (_, number) => {
    await call("setRepository", { params: harbor, body: { enabled: false } })
    return describe(HARBOR, number)
  }
  await call("importPullRequest", { body: { url: "https://github.com/earlier/name/pull/3" } })
  await sources.drain()
  expect((await call("getPullRequest", { params: { ...harbor, number: 3 } })).pullRequest.status).toMatchObject({ reason: "disabled" })
})

test("the audit log tells a repeated request that changes something from one that does not, over HTTP and at the command line", async () => {
  const github = new FakeGitHub([merged(3, 20)])
  const { sources, call, intake } = startServer(github)
  await call("addRepository", { body: { repository: HARBOR } })
  const seen: unknown[] = []
  const asked: string[] = []
  const audit = {
    async attempt(entry: { action: string }, work: () => Promise<unknown>, conclude: (result: unknown) => { outcome?: string }) {
      asked.push(entry.action)
      const result = await work()
      seen.push([entry.action, conclude(result).outcome])
      return result
    },
  } as unknown as Audit
  const http = audited(audit, intake.handlers, intakeRules(sources)) as any
  const operator = operatorSources(audit, sources)
  const ways = {
    http: { take: () => http.importPullRequest({ principal: admin, params: {}, body: { url: url(3) } }), disable: () => http.setRepository({ principal: admin, params: harbor, body: { enabled: false } }) },
    operator: { take: () => operator.importPullRequest({ repository: HARBOR, number: 3 }), disable: () => operator.setEnabled(HARBOR, false) },
  }
  await expect(http.importPullRequest({ principal: admin, params: {}, body: { url: "https://example.com/x/y/pull/3" } })).rejects.toThrow("no address")
  expect(asked).toEqual(["pull_request.imported"])
  for (const [name, { take, disable }] of Object.entries(ways)) {
    await migrated.database.db.execute(sql`truncate intake_pull_requests, intake_deliveries cascade`)
    await call("setRepository", { params: harbor, body: { enabled: true } })
    seen.length = 0
    for (const step of [take, take, disable, disable, take, take, disable, disable]) await step()
    const outcomes = ["applied", "unchanged"]
    expect(seen, name).toEqual(["imported", "disabled", "imported", "disabled"].flatMap(what => outcomes.map(outcome => [expect.stringContaining(what), outcome])))
  }
})

test("a failed pull request of a disabled repository can be retried only after it was asked for anew", async () => {
  const github = new FakeGitHub([merged(3, 20)])
  const { sources, call, refused, progressNow } = startServer(github)
  let isDown = true
  github.fail = name => {
    if (isDown && name === "read 3") throw new OperationError(OperationErrorCode.InvalidInput, "SIMULATED refusal")
  }
  await call("importPullRequest", { body: { url: url(3) } })
  await sources.drain()
  isDown = false
  const pull = { params: { ...harbor, number: 3 } }
  await call("setRepository", { params: harbor, body: { enabled: false } })
  expect((await call("getPullRequest", pull)).pullRequest).toMatchObject({ status: { reason: "failed" }, allowedActions: [] })
  expect((await progressNow()).total).toMatchObject({ failed: 1, retryable: 0 })
  expect(await refused(call("retryPullRequest", pull))).toMatchObject({ code: "conflict", message: expect.stringContaining("disabled") })
  expect((await call("importPullRequest", { body: { url: url(3) } })).pullRequest).toMatchObject({ status: { reason: "failed" }, allowedActions: ["retry"] })
  expect((await progressNow()).total).toMatchObject({ failed: 1, retryable: 1 })
  await call("retryPullRequest", pull)
  await sources.drain()
  expect((await call("getPullRequest", pull)).pullRequest.status.reason).toBe("admitted")
})

test("an attempt that runs while its repository is disabled ends, and none follows it", async () => {
  for (const isDown of [false, true]) {
    await migrated.database.db.execute(sql`truncate intake_repositories, intake_pull_requests, intake_deliveries, intake_syncs cascade`)
    await emptyBeliefSpace(migrated.database)
    const github = new FakeGitHub([merged(3, 20)])
    const { sources, clock, call } = startServer(github)
    const pull = { params: { ...harbor, number: 3 } }
    await call("importPullRequest", { body: { url: url(3) } })
    let reason = ""
    github.fail = async name => {
      if (name !== "read 3") return
      await call("setRepository", { params: harbor, body: { enabled: false } })
      reason = (await call("getPullRequest", pull)).pullRequest.status.reason
      if (isDown) throw new OperationError(OperationErrorCode.Unavailable, "SIMULATED outage")
    }
    await sources.drain()
    expect(reason).toBe("processing")
    clock.advance(DAY)
    await sources.drain()
    expect((await call("getPullRequest", pull)).pullRequest.status.reason).toBe(isDown ? "disabled" : "admitted")
    expect(github.calls.filter(name => name === "read 3")).toHaveLength(1)
  }
})

test("a limit or a refusal of a repository that is not followed ends with the next answer of GitHub", async () => {
  for (const problem of [(until: Date) => new RateLimited(until), () => new AccessRefused("denied")]) {
    await migrated.database.db.execute(sql`truncate intake_repositories, intake_pull_requests, intake_deliveries, intake_syncs cascade`)
    await emptyBeliefSpace(migrated.database)
    const github = new FakeGitHub([merged(3, 20)])
    const { sources, clock, call } = startServer(github)
    await call("importPullRequest", { body: { url: url(3) } })
    github.fail = () => {
      throw problem(new Date(clock.now().getTime() + 60_000))
    }
    await sources.drain()
    expect(["rate_limited", "access_refused"]).toContain((await call("getRepository", { params: harbor })).status.reason)
    github.fail = () => {}
    clock.advance(DAY)
    await sources.drain()
    expect(await call("getRepository", { params: harbor })).toMatchObject({ status: { reason: "sync_off" }, access: { status: "authorized" }, failure: null, pullRequests: { admitted: 1 } })
  }
})

test("what cannot be taken in is refused with its reason, and leaves no repository behind", async () => {
  const github = new FakeGitHub([merged(5, 1, { mergedAt: null, state: "open" }), merged(6, 1, { baseBranch: "release" }), merged(7, 1)])
  const { call, refused } = startServer(github)
  const reasonFor = (body: { url: string; headRevision?: string }) => refused(call("importPullRequest", { body }))
  expect(await reasonFor({ url: url(5) })).toMatchObject({ code: "conflict", message: expect.stringContaining("not merged") })
  expect(await reasonFor({ url: url(6) })).toMatchObject({ code: "conflict", message: expect.stringContaining("merged into release") })
  expect(await reasonFor({ url: url(7), headRevision: "another" })).toMatchObject({ code: "conflict", message: expect.stringContaining("has changed") })
  expect(await reasonFor({ url: url(8) })).toMatchObject({ code: "not_found" })
  for (const bad of ["https://github.example.com/example/harbor/pull/7", "http://github.com/example/harbor/pull/7", "https://github.com@127.0.0.1/example/harbor/pull/7", "https://github.com/example/harbor/issues/7", "file:///etc/passwd", "example/harbor#7"]) {
    expect((await reasonFor({ url: bad })).code, bad).toBe("invalid_input")
  }
  github.fail = () => {
    throw new AccessRefused("denied")
  }
  await reasonFor({ url: url(7) })
  expect(await call("listRepositories")).toEqual({ repositories: [] })
})

test("material is read without a trace: no source, no Belief, no repository, no task and no model call", async () => {
  const github = new FakeGitHub([merged(3, 20), merged(5, 1, { mergedAt: null, state: "open", isDraft: true })])
  const { sources, call, read, refused } = startServer(github, { "# Upload rules": [stated] })
  await call("addDocument", { body: { name: rule.name, content: { text: rule.text } } })
  await sources.drain()
  const before = await everything()

  const pull = await read({ type: "pull_request", url: url(3) })
  expect(pull).toMatchObject({
    reference: `pull-request/${HARBOR}/3@a3`,
    title: "Change 3",
    origin: { location: `${HARBOR}/pull/3`, url: url(3), version: "a3" },
    isTakenIn: false,
    sourceId: null,
    isComplete: true,
    limitations: [],
    pullRequest: { state: "merged", importRefusal: null, record: null },
  })
  expect(pull.text).toBe(github.pullRequests[0]!.diff)
  expect(await read({ type: "pull_request", url: url(5) })).toMatchObject({ limitations: [expect.stringContaining("not merged")], pullRequest: { state: "open", isDraft: true, importRefusal: expect.stringContaining("not merged") } })
  const upload = await read({ type: "upload", name: "notes.md", content: { text: "# Notes\nThe limit is 20 MB.\n" } })
  expect(upload).toMatchObject({ reference: `upload/${upload.contentHash}`, isTakenIn: false, origin: { location: "notes.md", url: null, version: null }, lines: 2 })
  const document = await read({ type: "document", document: rule.name })
  expect(document).toMatchObject({ reference: `document/${rule.name}/1`, isTakenIn: true, text: rule.text, origin: { version: "1" } })
  expect(await read({ type: "source", sourceId: document.sourceId! })).toMatchObject({ reference: `source/${document.sourceId}`, isTakenIn: true, contentHash: document.contentHash, text: rule.text })

  for (const request of [{ type: "document", document: "missing.md" }, { type: "document", document: rule.name, version: 2 }, { type: "source", sourceId: "missing" }, { type: "pull_request", url: url(99) }] as MaterialRequest[]) {
    expect((await refused(read(request))).code).toBe("not_found")
  }
  await sources.drain()
  expect(await everything()).toEqual(before)
  // Reading the same again gives the same reference, and nobody remembers the first time.
  expect((await read({ type: "pull_request", url: url(3) })).reference).toBe(pull.reference)
})

test("a pull request that was taken in is read from its capture, and only an Admin reads another one through the token", async () => {
  const github = new FakeGitHub([merged(3, 20), merged(4, 5)])
  const { sources, call, read, refused } = startServer(github)
  await call("importPullRequest", { body: { url: url(3) } })
  await sources.drain()
  const calls = github.calls.length
  const material = await read({ type: "pull_request", url: url(3) }, member)
  expect(material).toMatchObject({ isTakenIn: true, text: github.pullRequests[0]!.diff, pullRequest: { record: { status: { reason: "admitted" }, allowedActions: [] }, importRefusal: null } })
  expect(material.sourceId).toBe((await call("getPullRequest", { params: { ...harbor, number: 3 } })).admitted.sources[0]!.source_id)
  expect((await refused(read({ type: "pull_request", url: url(4) }, member))).code).toBe("forbidden")
  expect(github.calls).toHaveLength(calls)
})

test("material is cut at the end of a line, and says so", async () => {
  const header = "diff --git a/long.md b/long.md\n"
  const diff = header + `${"é".repeat(511)}\n`.repeat(400)
  const { read } = startServer(new FakeGitHub([merged(3, 20, { diff })]))
  const material = await read({ type: "pull_request", url: url(3) })
  const bytes = new TextEncoder().encode(material.text).length
  expect(material).toMatchObject({ isComplete: false, lines: 401, bytes: header.length + 400 * 1_023, shownLines: 257, limitations: ["Only the first 257 of 401 lines are shown."] })
  expect(bytes).toBeLessThanOrEqual(256 * 1024)
  expect(material.text.endsWith("\n")).toBe(true)
})

test("a pull request that changes while it is read is shown as one of its states, and confirming the other one is refused", async () => {
  // The reader is real. GitHub is a SIMULATED local server on which somebody pushes right after the first description.
  let head = "a1"
  let isMerged = false
  const server = Bun.serve({
    port: 0,
    fetch({ headers }) {
      if (headers.get("accept")!.endsWith(".diff")) return new Response(`diff --git a/x b/x\n+${head}\n`)
      const described = Response.json({ number: 3, title: "Raise the limit", base: { ref: "main", sha: "b1" }, head: { sha: head }, merged_at: isMerged ? "2026-03-02T09:00:00Z" : null, updated_at: "2026-03-02T09:00:05Z", changed_files: 1, state: isMerged ? "closed" : "open" })
      head = "a2"
      return described
    },
  })
  try {
    const { read, call, refused } = startServer(createGitHubReader({ apiUrl: server.url.origin }) as unknown as FakeGitHub, {})
    const before = await everything()
    const material = await read({ type: "pull_request", url: url(3) })
    expect(material).toMatchObject({ reference: `pull-request/${HARBOR}/3@a2`, origin: { version: "a2" }, text: "diff --git a/x b/x\n+a2\n", pullRequest: { headRevision: "a2" } })
    expect(material.contentHash).toBe((await read({ type: "upload", name: "same.txt", content: { text: material.text } })).contentHash)
    expect(await everything()).toEqual(before)
    // It is merged with another push, so what the person saw is no longer what would be taken in.
    ;[head, isMerged] = ["a3", true]
    expect(await refused(call("importPullRequest", { body: { url: url(3), headRevision: "a1" } }))).toMatchObject({ code: "conflict", message: expect.stringContaining("has changed") })
    expect(await everything()).toEqual(before)
  } finally {
    await server.stop(true)
  }
})

test("both ways to read material decide alike for each role and kind, and a refusal asks GitHub nothing", async () => {
  const github = new FakeGitHub([merged(3, 20), merged(4, 5)])
  const { sources, gate, call, intake, materials } = startServer(github, { ...MARKERS([3]), "# Upload rules": [stated] })
  await call("importPullRequest", { body: { url: url(3) } })
  await call("addDocument", { body: { name: rule.name, content: { text: rule.text } } })
  await sources.drain()
  gate.isPaused = true
  await call("addDocument", { body: { name: "waiting.md", content: { text: "# Waiting\n" } } })
  const sourceId = (await materials.read(admin, { type: "document", document: rule.name })).sourceId!
  const known = { ...harbor, number: 3 }

  // HTTP is real, and the session SIMULATED.
  const http = (who: typeof admin) =>
    createApi({ ...MATERIAL_OPERATIONS, getDocumentVersion: INTAKE_OPERATIONS.getDocumentVersion }, { ...createMaterialHandlers(materials), getDocumentVersion: intake.handlers.getDocumentVersion }, { mode: "live", publicOrigin: null, log: () => {}, exchanges: { operations: {}, handlers: {} }, authenticate: async () => who } as never)
  const post = async (who: typeof admin, body: MaterialRequest) => {
    const response = await http(who).fetch(new Request("http://local/api/integrations/materials/read", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }))
    return response.ok ? "allowed" : ((await response.json()) as { error: { code: string } }).error.code
  }
  const inProcess = (who: typeof admin, body: MaterialRequest) => materials.read(who, body).then(() => "allowed", ({ code }: { code: string }) => code)

  const matrix: [name: string, request: MaterialRequest, member: string, admin: string][] = [
    ["an admitted source", { type: "source", sourceId }, "allowed", "allowed"],
    ["an admitted document version", { type: "document", document: rule.name }, "allowed", "allowed"],
    // As `getDocumentVersion` shows it to every member. See below.
    ["a document version that waits", { type: "document", document: "waiting.md" }, "allowed", "allowed"],
    ["an admitted pull request", { type: "pull_request", url: url(known.number) }, "allowed", "allowed"],
    ["another pull request", { type: "pull_request", url: url(4) }, "forbidden", "allowed"],
    ["an upload", { type: "upload", name: "notes.md", content: { text: "# Notes" } }, "forbidden", "allowed"],
    // What does not exist is no reason to ask GitHub for a member either.
    ["an unknown pull request", { type: "pull_request", url: url(99) }, "forbidden", "not_found"],
    ["an unknown source", { type: "source", sourceId: "missing" }, "not_found", "not_found"],
  ]
  for (const [name, request, ...expected] of matrix) {
    for (const [who, decision] of [[member, expected[0]!], [admin, expected[1]!]] as const) {
      const calls = github.calls.length
      expect([await inProcess(who, request), await post(who, request)], `${name}, ${who.role}`).toEqual([decision, decision])
      if (who.role === "member") expect(github.calls, name).toHaveLength(calls)
    }
  }
  for (const who of [member, admin]) {
    const shown = await http(who).fetch(new Request("http://local/api/documents/waiting.md/versions/1"))
    expect([shown.status, ((await shown.json()) as { text: string }).text]).toEqual([200, (await materials.read(who, { type: "document", document: "waiting.md" })).text])
  }
  // Taking in stays with an Admin.
  for (const name of ["importPullRequest", "addDocument", "addDocumentVersion", "addRepository"] as const) expect(INTAKE_OPERATIONS[name].access).toBe("admin")
})

const PARTS = ["queued", "retrying", "awaitingModel", "awaitingAuthorization", "held", "processing", "admitted", "empty", "failed"] as const
function expectConsistent({ total, documents, repositories }: IngestionProgress) {
  const all = [documents, ...repositories.map(({ counts }) => counts)]
  for (const counts of [total, ...all, ...repositories.flatMap(({ backfill }) => (backfill ? [backfill.counts] : []))]) expect(PARTS.reduce((sum, part) => sum + counts[part], 0)).toBe(counts.accepted)
  for (const part of [...PARTS, "accepted", "beliefs", "retryable"] as const) expect(total[part]).toBe(all.reduce((sum, counts) => sum + counts[part], 0))
}

test("the progress says what everything waits for, and nothing is read before an Admin allows it", async () => {
  const github = new FakeGitHub([merged(3, 20), merged(4, 5), merged(1, 100)])
  const first = startServer(github, { ...MARKERS([1, 3]), "limits/4.yaml": [nothing], "# Upload rules": [stated] })
  first.gate.isPaused = true
  first.gate.reason = "waiting_for_start"
  await first.call("addRepository", { body: { repository: HARBOR, history: { since: day(30) } } })
  await first.call("importPullRequest", { body: { url: url(1) } })
  await first.call("addDocument", { body: { name: rule.name, content: { text: rule.text } } })
  // Found, but nothing is said about a total before GitHub was read to its end.
  expect((await first.progressNow()).repositories[0]!.backfill).toMatchObject({ isTotalKnown: false, finishedAt: null })
  await first.sources.drain()

  const waiting = await first.progressNow()
  expectConsistent(waiting)
  expect(waiting).toMatchObject({ paidCalls: "awaiting_start", total: { accepted: 4, awaitingAuthorization: 4, admitted: 0 }, documents: { awaitingAuthorization: 1 } })
  expect(waiting.repositories[0]).toMatchObject({ status: { reason: "awaiting_start" }, counts: { accepted: 3 }, backfill: { isTotalKnown: true, counts: { accepted: 2 } } })
  expect((await first.call("getPullRequest", { params: { ...harbor, number: 3 } })).pullRequest.status).toMatchObject({ state: "paused", reason: "awaiting_start" })
  expect((await contentsOf(migrated.database)).commits).toHaveLength(0)

  first.gate.reason = "A review of the costs"
  expect(await first.progressNow()).toMatchObject({ paidCalls: "paused", repositories: [{ status: { reason: "paid_calls_paused" } }] })
  Object.assign(first.gate, { isPaused: false, reason: null, hasModel: false })
  const unconfigured = await first.progressNow()
  expectConsistent(unconfigured)
  expect(unconfigured).toMatchObject({ isModelReady: false, total: { awaitingModel: 4, awaitingAuthorization: 0 } })

  // The page was closed and the server started anew. What was recorded says the rest.
  const second = startServer(github, { ...MARKERS([1, 3]), "limits/4.yaml": [nothing], "# Upload rules": [stated] }, first.clock)
  await second.sources.drain()
  const done = await second.progressNow()
  expectConsistent(done)
  // Without a Belief is no failure.
  expect(done).toMatchObject({ total: { accepted: 4, admitted: 3, empty: 1, failed: 0, beliefs: 3 }, documents: { admitted: 1, beliefs: 1 } })
  expect(done.repositories[0]).toMatchObject({ counts: { admitted: 2, empty: 1, beliefs: 2 }, backfill: { state: "finished", counts: { admitted: 1, empty: 1, beliefs: 1 } } })
})

test("one failed item is retried alone, and what is held counts as held", async () => {
  const github = new FakeGitHub([merged(3, 20), merged(4, 5)])
  const { sources, clock, call, progressNow } = startServer(github, MARKERS([3, 4]))
  let isDown = true
  github.fail = name => {
    if (isDown && name === "read 4") throw new OperationError(OperationErrorCode.Unavailable, "SIMULATED outage")
  }
  await call("addRepository", { body: { repository: HARBOR, history: { since: day(30) } } })
  await sources.drain()
  for (let attempt = 1; attempt < attempts; attempt++) {
    clock.advance(retryDelayMs * 2 ** attempt)
    await sources.drain()
  }
  const failed = await progressNow()
  expectConsistent(failed)
  expect(failed.total).toMatchObject({ accepted: 2, admitted: 1, failed: 1, retryable: 1, beliefs: 1 })

  await call("setRepository", { params: harbor, body: { enabled: false } })
  expect((await progressNow()).total).toMatchObject({ failed: 1, retryable: 0 })
  await call("setRepository", { params: harbor, body: { enabled: true } })
  isDown = false
  const reads = github.calls.filter(name => name === "read 3").length
  await call("retryPullRequest", { params: { ...harbor, number: 4 } })
  await call("setRepository", { params: harbor, body: { enabled: false } })
  const held = await progressNow()
  expectConsistent(held)
  expect(held.total).toMatchObject({ held: 1, failed: 0 })
  await call("setRepository", { params: harbor, body: { enabled: true } })
  await sources.drain()
  expect((await progressNow()).total).toMatchObject({ admitted: 2, held: 0 })
  expect(github.calls.filter(name => name === "read 3")).toHaveLength(reads)
  // What belongs to an archived repository counts nowhere.
  await call("archiveRepository", { params: harbor })
  expect(await progressNow()).toMatchObject({ repositories: [], total: { accepted: 0, beliefs: 0 } })
})

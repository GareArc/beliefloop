// `GET /api/status` over HTTP on the composed application and PostgreSQL. SIMULATED: the model, GitHub, the sign-in and the
// written judgments. Rows stand for what another process left behind.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { z } from "zod"
import { ActorKind, type BeliefRef, type JsonValue, OperationError, OperationErrorCode } from "../../contracts"
import { STATUS_REASONS, type SystemStatus } from "../../contracts/http"
import { dispatches } from "../../src/infrastructure/postgres/schema/dispatch"
import { candidates, seeds } from "../../src/infrastructure/postgres/schema/scheduling"
import { traceEvents, traceRuns } from "../../src/infrastructure/postgres/schema/trace"
import { AccessRefused, AccessStatus, RateLimited } from "../../src/modules/sources"
import { ControlledClock } from "../clock"
import { draft, prepared } from "../contract/examples"
import { FakeGitHub, fromScenario } from "../github"
import { SIMULATED_KEY } from "../simulated-services"
import { historian } from "./evidence-support"
import { conclude, createFinding, publishedBy } from "./interaction-support"
import { documentOf, startProcess, startVendor } from "./operational-support"
import { administer, createEmptyDatabase, memoryUrlOf } from "./support"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

const NOW = Date.parse("2026-12-20T09:00:00.000Z")
const HARBOR = "example/harbor"
const vendor = startVendor()
afterAll(() => vendor.stop())

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let open: Awaited<ReturnType<typeof startProcess>>[] = []
const start = async (options: Parameters<typeof startProcess>[2] = {}, url = database.url) => {
  const started = await startProcess(url, vendor.url, options)
  open.push(started)
  return started
}
beforeEach(async () => {
  Object.assign(vendor, { calls: 0, status: 200, beliefs: [] })
  database = await createEmptyDatabase()
})
afterEach(async () => {
  await Promise.all(open.map(({ app }) => app.close()))
  open = []
  await database.drop()
})

type Started = Awaited<ReturnType<typeof start>>
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString()

// Every part with its state, so that no reason comes with another state than its own.
function checkStates(status: SystemStatus) {
  const { database, pollSeconds: _, beliefs: __, ...parts } = status
  for (const [name, { state, reason }] of Object.entries({ ...parts, ...database })) expect([name, reason, state]).toEqual([name, reason, STATUS_REASONS[reason]])
}
const statusOf = async (started: Started) => {
  const status = await started.status()
  checkStates(status)
  return status
}

async function admit({ app }: Started, name = "rule"): Promise<BeliefRef> {
  const basis = { source_refs: [{ source_id: `S-${name}`, locator: "L1" }], premise_refs: [], reason: "The line says so" }
  const { changes } = await historian(app).commit(ActorKind.Provider, `admit-${name}`, [{ type: "create", draft: draft({ basis }) }], [prepared(`S-${name}`, "Exports are CSV\n")])
  return changes[0]!.belief
}

const task = (taskId: string, fields: Partial<typeof dispatches.$inferInsert> = {}): typeof dispatches.$inferInsert => ({
  taskId,
  seeds: [],
  role: "investigator",
  minWatermark: 1,
  causes: [],
  state: "pending",
  attempts: 1,
  claimableAt: at(0),
  ...fields,
})

test("an empty installation is idle, claims no working model and holds no secret", async () => {
  const started = await start()
  const status = await statusOf(started)
  expect(status).toMatchObject({
    pollSeconds: 15,
    database: { core: { reason: "ready" }, memory: { reason: "ready" } },
    model: { state: "unknown", reason: "never_called", isConfigured: true, providersWithoutKey: [], lastCall: null },
    backgroundWork: { mode: "full", reason: "switched_on" },
    github: { reason: "nothing_added", action: { operation: "addRepository" }, repositories: { total: 0 } },
    documents: { reason: "nothing_added", action: { operation: "addDocument", by: "admin" }, lastActivityAt: null },
    pullRequests: { reason: "nothing_added", action: null },
    conclusions: { reason: "nothing_added" },
    beliefs: { active: 0, retired: 0, lastActivityAt: null },
    investigation: { reason: "nothing_left", lastFinishedAt: null },
    review: { state: "unknown", reason: "withheld", action: null, lastPublishedAt: null },
  })
  expect(await started.status("robin")).toEqual(status)
  const text = JSON.stringify(status)
  for (const secret of ["sk-simulated", "postgres", "127.0.0.1", process.cwd()]) expect(text).not.toContain(secret)
})

test("a provider without a key is named, never the variable, and what waits says so", async () => {
  const started = await start({ key: "ABSENT_MODEL_KEY" })
  await started.app.sources.addDocument(documentOf("rules.md"))
  const status = await statusOf(started)
  expect(status.model).toMatchObject({ state: "unconfigured", reason: "model_key_missing", isConfigured: false, providersWithoutKey: ["deepseek"], action: { by: "operator", operation: null } })
  expect(JSON.stringify(status)).not.toContain("ABSENT_MODEL_KEY")
  expect(status.documents).toMatchObject({ reason: "model_key_missing", counts: { waiting: 1 } })
  expect(status.investigation.reason).toBe("model_key_missing")
  expect(status.review.reason).toBe("model_key_missing")
  // The same moment, by feature: a missing key is a state of what needs it, and counting needs none.
  const { features } = await started.capabilities()
  const of = (id: string) => features.find(feature => feature.id === id)
  expect(of("models")).toMatchObject({ supported: "all", configured: false, permitted: "all", state: "unconfigured", reason: "model_key_missing" })
  expect(of("analytics")).toMatchObject({ supported: "all", permitted: "all", state: "idle", reason: "ready", action: null })
  expect(JSON.stringify(features)).not.toContain("ABSENT_MODEL_KEY")
})

test("a document waits, is read and holds nothing, and the last call is told", async () => {
  const started = await start()
  await started.app.sources.addDocument(documentOf("rules.md"))
  expect(await statusOf(started)).toMatchObject({ pollSeconds: 3, documents: { state: "waiting", reason: "queued", counts: { waiting: 1, retrying: 0 } } })
  await started.app.sources.drain()
  expect(await statusOf(started)).toMatchObject({
    pollSeconds: 15,
    model: { state: "idle", reason: "last_call_succeeded", lastCall: { succeeded: true, failureCode: null } },
    documents: { reason: "nothing_left", lastActivityAt: at(0), counts: { waiting: 0, empty: 1 } },
  })
})

test("a refused key stops the reading until an operator acts, and a restart makes it unknown again", async () => {
  const started = await start()
  await started.app.sources.addDocument(documentOf("rules.md"))
  vendor.status = 401
  await started.app.sources.drain()
  const status = await statusOf(started)
  expect(status.model).toMatchObject({ state: "unconfigured", reason: "model_rejected", isConfigured: true, lastCall: { succeeded: false, failureCode: "misconfigured" }, action: { code: "correct_model_configuration" } })
  expect(status.documents).toMatchObject({ reason: "model_rejected", counts: { waiting: 1 } })
  expect(JSON.stringify(status)).not.toContain("kestrel")

  const later = await start({ clock: new ControlledClock(NOW + 60_000) })
  expect(await statusOf(later)).toMatchObject({ model: { state: "unknown", reason: "not_called_since_restart" }, documents: { reason: "queued" } })
})

describe("inputs that another process left behind", () => {
  test("running, scheduled again, given up, and replaced by a newer version", async () => {
    const started = await start()
    const { sources, database: core } = started.app
    await sources.addDocument(documentOf("rules.md"))
    const change = (set: ReturnType<typeof sql>) => core.db.execute(sql`update intake_deliveries set ${set}`)
    const documents = async () => (await statusOf(started)).documents

    await change(sql`claim = 'other', claimable_at = ${at(2)}`)
    expect(await documents()).toMatchObject({ state: "running", counts: { running: 1, waiting: 0 } })
    // The process died, and its lease is over.
    await change(sql`claimable_at = ${at(-1)}`)
    expect(await documents()).toMatchObject({ reason: "queued", counts: { running: 0, waiting: 1 } })

    const failure = JSON.stringify({ code: "unavailable", message: "kestrel", retryable: true })
    await change(sql`claim = null, failure = ${failure}::jsonb, claimable_at = ${at(4)}`)
    expect(await documents()).toMatchObject({ reason: "retry_scheduled", until: at(4), action: { code: "wait", by: "nobody" }, counts: { waiting: 1, retrying: 1 } })

    await change(sql`state = 'failed', settled_at = ${at(5)}`)
    expect(await documents()).toMatchObject({ reason: "some_failed", lastActivityAt: at(5), action: { operation: "retryDocumentVersion" }, counts: { failed: 1 } })
    expect(JSON.stringify(await started.status())).not.toContain("kestrel")

    await sources.addVersion(documentOf("rules.md", "# Rules\nExports are written as JSON.\n"))
    await sources.drain()
    expect(await documents()).toMatchObject({ reason: "nothing_left", counts: { empty: 1, failed: 1 } })
  })

  test("a repository is rate limited, refused, disabled and archived", async () => {
    const github = new FakeGitHub([fromScenario("webLimit"), fromScenario("importLimit")])
    const started = await start({ github })
    const { sources } = started.app
    await sources.addRepository(HARBOR)
    await sources.backfill(HARBOR)
    github.fail = call => {
      if (call.startsWith("read")) throw new RateLimited(new Date(NOW + 30 * 60_000))
    }
    await sources.drain()
    expect(await statusOf(started)).toMatchObject({
      github: { state: "waiting", reason: "rate_limited", until: at(30), repositories: { total: 1, enabled: 1, connected: 1, paused: 1, refused: 0 } },
      pullRequests: { reason: "repository_paused", until: at(30), counts: { held: 2, waiting: 0 } },
    })

    await sources.setEnabled(HARBOR, false)
    expect(await statusOf(started)).toMatchObject({
      github: { state: "disabled", reason: "repositories_disabled", action: { operation: "setRepository" }, repositories: { enabled: 0, connected: 0 } },
      pullRequests: { state: "disabled", counts: { held: 2 } },
    })
    await sources.setEnabled(HARBOR, true)
    github.fail = () => {
      throw new AccessRefused(AccessStatus.Denied)
    }
    await sources.checkAccess(HARBOR)
    expect((await statusOf(started)).github).toMatchObject({ state: "unconfigured", reason: "access_refused", action: { operation: "checkRepository" }, repositories: { connected: 0, refused: 1 } })

    await started.app.database.db.execute(sql`update intake_repositories set enabled = false, archived_at = now()`)
    expect(await statusOf(started)).toMatchObject({ github: { reason: "nothing_added", repositories: { total: 0 } }, pullRequests: { reason: "nothing_added", counts: { held: 0 } } })
  })
})

describe("investigation", () => {
  test("Beliefs wait, tasks run, are tried again and fail", async () => {
    const started = await start()
    const { db } = started.app.database
    const ref = await admit(started)
    // The commit was not looked at yet.
    expect((await statusOf(started)).investigation).toMatchObject({ reason: "queued", counts: { waitingBeliefs: 0 } })
    await db.execute(sql`update dispatch_cursor set watermark = (select watermark from belief_space)`)
    expect((await statusOf(started)).investigation.reason).toBe("nothing_left")
    const seed = { beliefId: ref.belief_id, role: ActorKind.Investigator, origin: "evidence" as const }
    // The Skeptic takes the same Belief a second time.
    await db.insert(seeds).values([seed, { ...seed, role: ActorKind.Skeptic }])
    expect((await statusOf(started)).investigation).toMatchObject({ reason: "queued", counts: { waitingBeliefs: 1 } })

    // A process that investigates nothing does not promise that it starts.
    const replay = await start({ backgroundWork: undefined })
    expect(await statusOf(replay)).toMatchObject({ backgroundWork: { state: "unknown", mode: "unknown" }, investigation: { state: "unknown", reason: "not_run_here" } })
    const off = await start({ backgroundWork: "off" })
    expect(await statusOf(off)).toMatchObject({ backgroundWork: { state: "disabled", action: { by: "operator" } }, investigation: { state: "disabled" }, review: { state: "disabled", reason: "background_off" } })

    // The allowance of this hour is used up.
    await db.execute(sql`insert into seeds (belief_id, role, origin, started_at) select 'B-' || n, 'investigator', 'evidence', ${at(0)} from generate_series(1, 2000) n`)
    expect((await statusOf(started)).investigation).toMatchObject({ state: "waiting", reason: "allowance_used", until: at(60) })
    await db.delete(seeds)

    const { investigation } = await statusOf(started)
    expect(investigation.reason).toBe("nothing_left")
    const failure = { code: "unavailable" as const, message: "kestrel", retryable: true }
    await db.insert(dispatches).values(task("investigate-1", { claim: "other", claimableAt: at(5) }))
    expect(await statusOf(started)).toMatchObject({ pollSeconds: 3, investigation: { state: "running", counts: { running: 1 } } })
    await db.update(dispatches).set({ claim: null, failure })
    expect((await statusOf(started)).investigation).toMatchObject({ reason: "retry_scheduled", until: at(5), counts: { waiting: 1, retrying: 1 } })

    await historian(started.app).run(ActorKind.Investigator, "investigate-1", async () => Promise.reject(new Error("kestrel"))).catch(() => {})
    await db.update(dispatches).set({ state: "failed" })
    expect((await statusOf(started)).investigation).toMatchObject({ state: "failed", reason: "last_task_failed", action: null, counts: { failed: 1 } })
  })

  test("a finished one without a finding is idle, and says when it finished", async () => {
    const started = await start()
    const ref = await admit(started)
    await started.app.database.db.execute(sql`update dispatch_cursor set watermark = 1`)
    await started.app.database.db.insert(dispatches).values(task("investigate-1", { state: "completed" }))
    await historian(started.app).judge("investigate-1", [ref], () => ({ results: [{ seed: ref, status: "covered", outputs: [] }] }))
    const { investigation, review, beliefs } = await statusOf(started)
    expect(investigation).toMatchObject({ state: "idle", reason: "nothing_left", lastFinishedAt: expect.any(String), counts: { completed: 1 } })
    expect(review).toMatchObject({ reason: "withheld", lastPublishedAt: null })
    expect(beliefs).toMatchObject({ active: 1, retired: 0, lastActivityAt: expect.any(String) })
  })
})

test("a published finding and its conclusion are told", async () => {
  const started = await start()
  const { interaction, database: core } = started.app
  const ticket = await publishedBy(interaction, await (await createFinding(core)).approve())
  expect((await statusOf(started)).review).toMatchObject({ reason: "withheld", lastPublishedAt: ticket.publishedAt })
  await conclude(interaction, ticket.id)
  expect((await statusOf(started)).conclusions).toMatchObject({ reason: "queued", counts: { waiting: 1 } })
  await interaction.processResolutions()
  expect((await statusOf(started)).conclusions).toMatchObject({ reason: "nothing_left", counts: { waiting: 0, empty: 1 }, lastActivityAt: expect.any(String) })
})

describe("privacy", () => {
  const ask = (ref: BeliefRef) => ({ target: { ref }, question: "Who owns the kestrel export?", reason: "Nobody says", delivery: "board" as const })

  test("nothing about a candidate, its reviews or their model calls changes the answer", async () => {
    const started = await start()
    const { app } = started
    const { db } = app.database
    const history = historian(app)
    const ref = await admit(started)
    await history.judge("investigate-1", [ref], reads => ({
      results: [{ seed: ref, status: "covered", outputs: [{ type: "review", classification: "open_question", intent: ask(ref), basis: { source_refs: [], premise_refs: [ref], reason: "kestrel" }, reads: reads(ref) }] }],
    }))
    await db.execute(sql`update dispatch_cursor set watermark = (select watermark from belief_space)`)
    expect(await db.select().from(candidates)).toHaveLength(1)
    const [before, session] = [await statusOf(started), await started.setup()]
    const unchanged = async (step: string) => {
      expect([step, await started.status()]).toEqual([step, before])
      expect([step, await started.setup()]).toEqual([step, session])
    }

    const candidate = { operationId: "investigate-1", output: { resultIndex: 0, outputIndex: 0 } }
    const review = { candidate, round: 1 } as never
    const failure = { code: "misconfigured" as const, message: "kestrel", retryable: false }
    await db.insert(dispatches).values(task("review-investigate-1-0-0-1", { role: ActorKind.Skeptic, review, attempts: 0 }))
    await unchanged("a review waits")
    await db.update(dispatches).set({ claim: "other", claimableAt: at(5) })
    await unchanged("a review runs")
    vendor.status = 401
    const request = { instructions: "Answer in JSON", messages: [{ role: "user" as const, content: "Simulated" }], tools: [], output: z.object({ answer: z.string() }), maxOutputTokens: 100 }
    const failed = history.run(ActorKind.Skeptic, "review-investigate-1-0-0-1", context => app.models.generation(ActorKind.Skeptic).generate(request, context))
    expect(await failed.then(() => null, error => error)).not.toBeNull()
    expect(vendor.calls).toBe(1)
    expect(Array.from(await db.execute(sql`select 1 from trace_events where name = 'call.ended' and data -> 'model' is not null`))).toHaveLength(1)
    await unchanged("the model refused the call of a review")
    await db.update(dispatches).set({ claim: null, failure, claimableAt: at(7) })
    await unchanged("a review is tried again")
    await db.update(dispatches).set({ state: "failed" })
    await unchanged("a review failed")
    await db.update(dispatches).set({ state: "completed", failure: null })
    await history.review(candidate.operationId, candidate.output, [ref], "suppress", "kestrel explains it")
    await db.update(candidates).set({ state: "suppressed" as never })
    await unchanged("the question was dropped")
    await db.delete(candidates)
    await db.delete(dispatches)
    await unchanged("there never was one")
  })

  test("a judgment that withholds a question leaves the same answer as one that found nothing", async () => {
    const other = await createEmptyDatabase()
    try {
      const answers = []
      for (const [url, isWithheld] of [[database.url, true], [other.url, false]] as const) {
        const started = await start({}, url)
        const ref = await admit(started)
        const outputs = (reads: any) => (isWithheld ? [{ type: "review" as const, classification: "open_question" as const, intent: ask(ref), basis: { source_refs: [], premise_refs: [ref], reason: "kestrel" }, reads: reads(ref) }] : [])
        await historian(started.app).judge("investigate-1", [ref], reads => ({ results: [{ seed: ref, status: "covered", outputs: outputs(reads) }] }))
        // The two were written at different moments, and nothing else may differ.
        const { investigation, beliefs, ...rest } = await statusOf(started)
        expect([investigation.lastFinishedAt, beliefs.lastActivityAt]).toEqual([expect.any(String), expect.any(String)])
        answers.push({ ...rest, investigation: { ...investigation, lastFinishedAt: null }, beliefs: { ...beliefs, lastActivityAt: null } })
      }
      expect(answers[0]).toEqual(answers[1]!)
    } finally {
      await Promise.all(open.map(({ app }) => app.close()))
      open = []
      await other.drop()
    }
  })
})

test("a recorded text that PostgreSQL cannot take apart hides no model call", async () => {
  const started = await start()
  const { db } = started.app.database
  const nul = String.fromCharCode(0)
  const model = { model: "deepseek/simulated", usage: null }
  const calls: { output: JsonValue; failure: JsonValue; model?: JsonValue }[] = [
    { output: `An answer with ${nul}`, failure: null, model },
    { output: { text: `The result of a tool, with "model":{ and ${nul}` }, failure: null },
    { output: null, failure: { code: "cancelled", message: "Stopped", retryable: false }, model },
  ]
  await db.insert(traceRuns).values({ runId: "run-nul", taskId: "investigate-nul", nextSequence: calls.length })
  await db.insert(traceEvents).values(calls.map((call, sequence) => ({ runId: "run-nul", sequence, timestamp: at(sequence), name: "call.ended" as const, links: [], data: { callId: `call-${sequence}`, ...call } as JsonValue })))
  expect((await started.status()).model).toMatchObject({ reason: "last_call_succeeded", lastCall: { at: at(0), succeeded: true } })
})

test("asking costs no model call, no request to GitHub and no scan of Trace", async () => {
  const started = await start()
  const { db } = started.app.database
  await started.app.sources.addRepository(HARBOR)
  const requests = started.github.calls.length
  // Enough other events that PostgreSQL has a reason to use the indexes.
  await db.execute(sql`insert into trace_runs (run_id, task_id, next_sequence) select 'run-' || n, 'investigate-' || n, 50 from generate_series(1, 400) n`)
  await db.execute(sql`insert into trace_events (run_id, sequence, timestamp, name, links, data) select 'run-' || n, m, now(), 'run.noted', '[]', '{}' from generate_series(1, 400) n, generate_series(0, 49) m`)
  await db.insert(dispatches).values(task("investigate-1", { state: "failed" }))
  await db.execute(sql`analyze`)
  const scans = async () => {
    const [row] = await db.execute<{ all: string; calls: string; judgments: string }>(sql`
      select (select seq_scan from pg_stat_user_tables where relname = 'trace_events') as all,
        (select idx_scan from pg_stat_user_indexes where indexrelname = 'trace_events_calls') as calls,
        (select idx_scan from pg_stat_user_indexes where indexrelname = 'trace_events_judgments') as judgments`)
    return { all: Number(row!.all), calls: Number(row!.calls), judgments: Number(row!.judgments) }
  }
  // Each connection reports what it did about once a second.
  await Bun.sleep(1_500)
  const before = await scans()
  let after = before
  for (let i = 0; i < 20 && (after.calls === before.calls || after.judgments === before.judgments); i++) {
    await Promise.all([started.status(), started.status("robin"), started.setup(), started.onboarding(), started.session()])
    await Bun.sleep(300)
    after = await scans()
  }
  expect([after.calls > before.calls, after.judgments > before.judgments, after.all - before.all]).toEqual([true, true, 0])
  expect([vendor.calls, started.github.calls.length]).toEqual([0, requests])
})

test("a lost Memory database is told, and everything else still answers", async () => {
  const started = await start()
  await administer(`alter database ${new URL(memoryUrlOf(database.url)).pathname.slice(1)} with allow_connections false`)
  await administer(`select pg_terminate_backend(pid) from pg_stat_activity where datname = '${new URL(memoryUrlOf(database.url)).pathname.slice(1)}'`)
  expect((await statusOf(started)).database).toMatchObject({ core: { state: "idle" }, memory: { state: "failed", reason: "unreachable", action: { by: "operator" } } })
})

test("one failed pull request of a hundred leaves its repository degraded, and nothing of it stays after the retry", async () => {
  const path = "/api/integrations/github/repositories"
  const pulls = Array.from({ length: 100 }, (_, index) => fromScenario("webLimit", { number: index + 1 }))
  const github = new FakeGitHub(pulls, 100)
  const started = await start({ github })
  const { app, clock, send } = started
  const seen = async (member = "robin") => {
    const [list, one, history, failed, system] = await Promise.all(["", `/${HARBOR}`, `/${HARBOR}/pull-requests?limit=1`, `/${HARBOR}/pull-requests?state=failed`].map(async rest => (await send("GET", path + rest, member)).body).concat(started.status(member)))
    expect(list.repositories).toEqual([one])
    return { repository: one, total: history.total, failed, system }
  }
  await app.sources.addRepository(HARBOR)
  await app.sources.backfill(HARBOR)
  github.fail = call => {
    if (call === "read 57") throw new OperationError(OperationErrorCode.UnsupportedCapability, "The diff is larger than GitHub returns")
  }
  await app.sources.drain()

  const partly = await seen()
  expect(partly).toMatchObject({
    repository: { status: { state: "degraded", reason: "pull_requests_failed", until: partly.repository.nextSyncAt }, access: { status: "authorized" }, failure: null, pullRequests: { pending: 0, admitted: 0, empty: 99, failed: 1 }, allowedActions: [] },
    total: 100,
    failed: { total: 1, items: [{ number: 57, status: { state: "failed", reason: "failed" }, processing: { failure: { code: "unsupported_capability" } }, allowedActions: [] }] },
    system: { github: { state: "idle" }, pullRequests: { state: "degraded", reason: "some_failed", action: { by: "admin", operation: "retryPullRequest" }, counts: { empty: 99, failed: 1 } } },
  })
  expect(partly.repository.nextSyncAt).not.toBeNull()
  // An Admin can do everything that a healthy repository allows, and retry the one that failed.
  const asAdmin = await seen("alex")
  expect(asAdmin.repository.allowedActions).toEqual(["disable", "check_access", "sync", "backfill", "archive"])
  expect(asAdmin.failed.items[0].allowedActions).toEqual(["retry"])

  // The next sync goes on as usual, and does not hide the failure.
  const merged = clock.now().toISOString()
  pulls.push(fromScenario("webLimit", { number: 101, mergedAt: merged, updatedAt: merged }))
  clock.advance(10 * 60_000)
  await app.sources.drain()
  expect((await seen()).repository).toMatchObject({ status: { state: "degraded" }, pullRequests: { empty: 100, failed: 1 }, lastSyncedAt: clock.now().toISOString() })

  // A listing that fails is a failure of the repository, whatever its pull requests did.
  const reads = github.fail
  github.fail = call => {
    if (call.startsWith("list")) throw new OperationError(OperationErrorCode.Unavailable, "GitHub could not be reached")
  }
  clock.advance(10 * 60_000)
  await app.sources.drain()
  expect(await seen()).toMatchObject({ repository: { status: { state: "failed", reason: "sync_failed" }, failure: { code: "unavailable" } }, system: { github: { state: "failed" }, pullRequests: { state: "degraded" } } })
  github.fail = reads
  clock.advance(10 * 60_000)
  await app.sources.drain()
  expect((await seen()).repository.status.state).toBe("degraded")

  github.fail = () => {}
  const retry = `${path}/${HARBOR}/pull-requests/57/retry`
  expect((await send("POST", retry, "robin")).status).toBe(403)
  expect((await send("POST", retry)).body).toMatchObject({ status: { state: "waiting", reason: "queued" } })
  await app.sources.drain()
  const recovered = await seen()
  expect(recovered).toMatchObject({
    repository: { status: { state: "idle", reason: "up_to_date" }, failure: null, pullRequests: { empty: 101, failed: 0 } },
    failed: { total: 0, items: [] },
    system: { pullRequests: { state: "idle", reason: "nothing_left", action: null, counts: { empty: 101, failed: 0 } } },
  })
  expect((await send("GET", `${path}/${HARBOR}/pull-requests/57`)).body.pullRequest).toMatchObject({ status: { state: "idle" }, processing: { failure: null } })
})

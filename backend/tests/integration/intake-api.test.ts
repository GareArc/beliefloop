// The HTTP operations of the data sources over the real Sources module, Providers, Lifecycle, Tickets and PostgreSQL.
// GitHub is a SIMULATED FakeGitHub and the model a SIMULATED ScriptedModel, so nothing here proves extraction quality.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { ActorKind, type BeliefRef, MutationStatus, OperationError, OperationErrorCode } from "@beliefloop/contracts"
import { SYNC_HISTORY, ActivityEvent, HttpMethod, INTAKE_OPERATIONS, type OperationInput, type OperationResult, type RepositoryView, SIMULATED_MEMBER_HEADER } from "@beliefloop/contracts/http"
import { DOCUMENTS } from "../../evals/development/scenario"
import { createIntakeActivity, createIntakeService } from "../../src/application/intake"
import { compose } from "../../src/composition"
import { createApi } from "../../src/http/api"
import { createHttpApp } from "../../src/infrastructure/http/app"
import { createIntakeStore } from "../../src/infrastructure/postgres/intake-store"
import { createInteractionStore } from "../../src/infrastructure/postgres/interaction-store"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { createInteraction } from "../../src/modules/interaction"
import { AccessRefused, AccessStatus, createSources, DEFAULT_SOURCES_POLICY, RateLimited, SUPPORTED_DOCUMENTS } from "../../src/modules/sources"
import { ControlledClock } from "../clock"
import type { ScriptedStep } from "../doubles/model"
import { FakeGitHub, fromScenario } from "../github"
import { answer, extracted, ingestionHarness, routedModel } from "../ingestion-harness"
import { contentsOf, createStoredCore, emptyBeliefSpace } from "./canonical"
import { createMigratedDatabase, memoryUrlOf } from "./support"
import { principalOf, SIMULATED_IDENTITY, simulatedApi } from "../identity"
import { LOCAL_EMBEDDING } from "../../src/infrastructure/models"

const START = Date.parse("2026-03-04T00:00:00.000Z")
const SINCE = "2026-01-01T00:00:00.000Z"
const harbor = { owner: "example", name: "harbor" }
const { retryDelayMs, accessCheckMs, syncEveryMs } = DEFAULT_SOURCES_POLICY
const { rule } = DOCUMENTS

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
beforeAll(async () => {
  migrated = await createMigratedDatabase()
})
afterAll(() => migrated.drop())
beforeEach(async () => {
  await emptyBeliefSpace(migrated.database)
  await migrated.database.db.execute(
    sql`truncate intake_repositories, intake_pull_requests, intake_documents, intake_document_versions, intake_deliveries,
      trace_runs, trace_events, ticket_receipts, ticket_resolutions, ticket_turns, tickets cascade`,
  )
})

type Name = keyof typeof INTAKE_OPERATIONS
type Input<K extends Name> = Partial<OperationInput<(typeof INTAKE_OPERATIONS)[K]>>
type Refusal = { status: number; code: string; message: string; retryable: boolean }

// One server process on the shared database. `routes` gives the model its answers by a marker in the request.
function startServer(github = new FakeGitHub([]), routes: Record<string, ScriptedStep[]> = {}, clock = new ControlledClock(START), hasModelKey?: boolean) {
  const core = createStoredCore(migrated.database)
  const { ingestion } = ingestionHarness({ lifecycle: core, gateway: routedModel(routes), store: createPostgresTraceStore(migrated.database) })
  const store = createInteractionStore(migrated.database)
  const interaction = createInteraction({ store, beliefs: core, deliver: ingestion.human.deliver, clock, attempts: 1, retryDelayMs: 1, leaseMs: 1_000 })
  const sources = createSources({ store: createIntakeStore(migrated.database, SYNC_HISTORY), github, ingestion, canonical: core, clock, log: () => {}, findings: interaction })
  const now = () => clock.now()
  const logged: unknown[] = []
  const service = createIntakeService({ sources, tickets: interaction, tokenState: async () => ({ isSet: false, isReadable: true }), hasModelKey, now }).handlers
  const api = createApi(INTAKE_OPERATIONS, service, {
    log: (...entry) => void logged.push(entry),
    ...simulatedApi(),
  })
  const http = createHttpApp(async () => ({ ready: true }), { api })

  async function send(name: Name, input: { params?: object; query?: object; body?: unknown } = {}, member = "alex"): Promise<Response> {
    const { params = {}, query = {}, body } = input
    const { method, path } = INTAKE_OPERATIONS[name]
    const url = Object.entries(params).reduce((text, [key, value]) => text.replace(`:${key}`, encodeURIComponent(String(value))), path as string)
    const headers = { [SIMULATED_MEMBER_HEADER]: member, "Content-Type": "application/json" }
    const init = method === "GET" ? { headers } : { body: JSON.stringify(body ?? {}), headers }
    return http.fetch(new Request(`http://local${url}?${new URLSearchParams(query as Record<string, string>)}`, { method, ...init }))
  }
  async function call<K extends Name>(name: K, input?: Input<K>, member?: string): Promise<OperationResult<(typeof INTAKE_OPERATIONS)[K]>> {
    const response = await send(name, input, member)
    const answer = await response.json()
    if (response.status !== 200) throw new Error(JSON.stringify({ name, answer, logged }))
    return answer as never
  }
  async function refused<K extends Name>(name: K, input?: Input<K>, member?: string): Promise<Refusal> {
    const response = await send(name, input, member)
    const { error } = (await response.json()) as { error: Omit<Refusal, "status"> }
    // The contract names every error that an operation gives.
    expect(logged.flat()).not.toContain("api_error_undeclared")
    return { status: response.status, ...error }
  }
  // Publishes a finding that rests on this Belief. SIMULATED: no judgment and no review stand behind it.
  async function publish(id: string, target: BeliefRef) {
    const basis = { source_refs: [], premise_refs: [target], reason: "It states a limit" }
    const candidate = { operationId: `investigate-${id}`, output: { resultIndex: 0, outputIndex: 0 } }
    const content = { question: `Is ${id} intended?`, reason: "It differs", classification: "difference" as const, delivery: "board" as const, tags: [], reads: [], approval: { runId: `review-${id}`, sequence: 0 } }
    await store.publish({ id, candidate, proposer: { kind: ActorKind.Investigator, id: "investigator" }, target, basis, publishedAt: clock.now().toISOString(), ...content }, [target])
  }
  return { http, sources, service, interaction, core, clock, call, refused, publish }
}

const change = (claim = "The change sets a limit") =>
  answer(extracted({ kind: "observed", claim, evidence: [{ lines: "L1", quote: "diff --git" }] }))
const stated = (lines: string, quote: string) => answer(extracted({ claim: quote, evidence: [{ lines, quote }] }))
const base64 = (bytes: Uint8Array | string) => Buffer.from(bytes as Uint8Array).toString("base64")
const NONE = { operationId: null, sources: [], beliefs: [], linkedFindings: [] }

test("the capabilities are what the module supports, with its present policy", async () => {
  const { sources, call } = startServer()
  const { github, documents } = await call("getIntakeCapabilities")
  const { collection } = sources.supported()
  expect(github).toEqual({ ...collection, syncEverySeconds: syncEveryMs / 1_000, hasToken: false })
  expect(github).toMatchObject({ branch: "main", mergedPullRequests: true, openPullRequests: false, webhooks: false, relevanceFilter: false })
  expect(documents).toEqual(SUPPORTED_DOCUMENTS as never)
})

test("the capabilities say what is set up, also for a member, and an archived repository does not count", async () => {
  const { call } = startServer()
  const integrations = async () => (await call("getIntakeCapabilities", {}, "robin")).integrations.map(({ id, isConfigured, reason }) => [id, isConfigured, reason])
  expect(await integrations()).toEqual([["github", false, "nothing_added"], ["documents", false, "nothing_added"]])
  await call("addRepository", { body: { repository: "example/harbor" } })
  await call("addDocument", { body: { name: rule.name, content: { text: rule.text } } })
  expect(await integrations()).toEqual([["github", true, "available"], ["documents", true, "available"]])
  await call("archiveRepository", { params: harbor })
  expect(await integrations()).toEqual([["github", false, "nothing_added"], ["documents", true, "available"]])
})

test("what is not configured is not found by any operation", async () => {
  const { refused } = startServer()
  const [pullRequest, version] = [{ ...harbor, number: 41 }, { document: "a.md", version: 1 }]
  const missing = [
    await refused("getRepository", { params: harbor }),
    await refused("setRepository", { params: harbor, body: { enabled: true } }),
    await refused("checkRepository", { params: harbor }),
    await refused("syncRepository", { params: harbor }),
    await refused("backfillRepository", { params: harbor, body: { since: SINCE } }),
    await refused("listPullRequests", { params: harbor }),
    await refused("getPullRequest", { params: pullRequest }),
    await refused("retryPullRequest", { params: pullRequest }),
    await refused("getDocument", { params: { document: "a.md" } }),
    await refused("setDocument", { params: { document: "a.md" }, body: { guidance: true } }),
    await refused("addDocumentVersion", { params: { document: "a.md" }, body: { content: { text: "A" } } }),
    await refused("getDocumentVersion", { params: version }),
    await refused("retryDocumentVersion", { params: version }),
  ]
  expect(missing.map(({ status, code }) => [status, code])).toEqual(missing.map(() => [404, "not_found"]))
})

test("a repository is added, collected in the background and read back with what each pull request brought in", async () => {
  const github = new FakeGitHub([
    fromScenario("webLimit"),
    fromScenario("importLimit"),
    fromScenario("uncovered"),
    fromScenario("webFix", { baseBranch: "release" }),
    fromScenario("liteRetention", { mergedAt: null }),
  ])
  const { sources, clock, core, call, publish } = startServer(github, { "web-editor": [change("Sets 50 MB")], "bulk-import": [change()], thumbnails: [answer()] })
  const added = await call("addRepository", { body: { repository: "Example/Harbor" } })
  expect(added).toMatchObject({ repository: "example/harbor", branch: "main", enabled: true, access: { status: "authorized", checkedAt: expect.any(String) } })
  expect(added).toMatchObject({ lastSyncedAt: null, isSyncing: false, backfill: null, failure: null, pullRequests: { pending: 0, admitted: 0, empty: 0, failed: 0 } })
  // Adding it again changes nothing.
  expect(await call("addRepository", { body: { repository: "example/harbor" } })).toEqual(added)

  const asked = await call("backfillRepository", { params: harbor, body: { since: SINCE } })
  expect(asked.backfill).toMatchObject({ since: SINCE, reachedBackTo: null, finishedAt: null })
  // Only the access checks have asked GitHub so far.
  expect(github.calls.filter(call => !call.startsWith("access"))).toEqual([])
  await sources.drain()

  const collected = await call("getRepository", { params: harbor })
  const counts = { pending: 0, admitted: 2, empty: 1, failed: 0 }
  expect(collected).toMatchObject({ pullRequests: counts, backfill: { finishedAt: expect.any(String), pullRequests: counts } })
  expect(collected.nextSyncAt).toBe(new Date(START + syncEveryMs).toISOString())
  expect(await call("listRepositories")).toEqual({ repositories: [collected] })

  const all = await call("listPullRequests", { params: harbor })
  expect(all.items.map(({ number, processing, beliefCount }) => [number, processing.state, beliefCount])).toEqual([[45, "empty", 0], [42, "admitted", 1], [41, "admitted", 1]])
  expect(all.total).toBe(3)
  const page = await call("listPullRequests", { params: harbor, query: { state: "admitted", limit: "1", offset: "1" } as never })
  expect([page.total, page.limit, page.offset, page.items]).toEqual([2, 1, 1, [all.items[2]!]])
  expect((await call("listPullRequests", { params: harbor, query: { state: "failed" } })).items).toEqual([])

  const params = { ...harbor, number: 41 }
  const { pullRequest, admitted } = await call("getPullRequest", { params })
  expect(pullRequest).toEqual(all.items[2]!)
  expect(pullRequest).toMatchObject({ url: "https://github.com/example/harbor/pull/41", processing: { state: "admitted", attempts: 1, canRetry: false } })
  const [belief] = admitted.beliefs
  expect(admitted).toEqual({ operationId: expect.any(String), sources: [{ source_id: expect.any(String) }], beliefs: [belief!], linkedFindings: [] })
  expect(belief).toMatchObject({ claim: "Sets 50 MB", kind: "observed", locators: ["L1"], isActive: true })
  expect((await call("getPullRequest", { params: { ...harbor, number: 45 } })).admitted).toEqual(NONE)

  // The link stays after the finding is resolved, and the Belief after its retirement. Neither says that there is a
  // conflict now.
  await publish("ticket-1", belief!.ref)
  const linked = async () => (await call("getPullRequest", { params })).admitted
  expect((await linked()).linkedFindings).toMatchObject([{ ticketId: "ticket-1", question: "Is ticket-1 intended?", isResolved: false }])
  clock.advance(1)
  await sources.setEnabled("example/harbor", false)
  const dream = { actor: { kind: ActorKind.Dream, id: "dream" } }
  const retired = await core.commit({ operation_id: "retire-1", ...dream, causes: [], mutations: [{ type: "retire", target: belief!.ref, reason: "Outdated" }] }, dream)
  expect(retired.status).toBe(MutationStatus.Committed)
  expect(await linked()).toMatchObject({ beliefs: [{ ref: belief!.ref, isActive: false }], linkedFindings: [{ ticketId: "ticket-1" }] })
})

test("adding a repository that GitHub refuses or does not answer for keeps it and says what is known", async () => {
  const github = new FakeGitHub([])
  const { clock, call, refused } = startServer(github)
  const add = (repository: string) => call("addRepository", { body: { repository } })
  github.fail = () => {
    throw new AccessRefused(AccessStatus.NotFound)
  }
  expect(await add("example/unknown")).toMatchObject({ enabled: true, access: { status: "not_found" } })
  const resumeAt = new Date(START + 600_000)
  github.fail = () => {
    throw new RateLimited(resumeAt)
  }
  expect(await add("example/limited")).toMatchObject({
    access: { status: "unknown", checkedAt: null },
    pausedUntil: resumeAt.toISOString(),
    // Nothing is read before the pause ends.
    nextSyncAt: resumeAt.toISOString(),
    failure: { code: "unavailable" },
  })
  expect(await refused("checkRepository", { params: { owner: "example", name: "limited" } })).toMatchObject({ status: 503, retryable: true, message: expect.stringContaining(resumeAt.toISOString()) })
  clock.advance(600_000)
  expect(await call("getRepository", { params: { owner: "example", name: "limited" } })).toMatchObject({ pausedUntil: null })

  // GitHub accepts the connection and never answers.
  github.fail = () => new Promise(() => {})
  const adding = add("example/slow")
  await clock.untilWaitingFor(accessCheckMs)
  clock.advance(accessCheckMs)
  expect(await adding).toMatchObject({ enabled: true, access: { status: "unknown" } })
  const checking = refused("checkRepository", { params: { owner: "example", name: "slow" } })
  await clock.untilWaitingFor(accessCheckMs)
  clock.advance(accessCheckMs)
  expect(await checking).toMatchObject({ status: 503, code: "unavailable", retryable: true })

  expect(await refused("addRepository", { body: { repository: "example/.." } })).toMatchObject({ status: 400 })
  expect(await refused("backfillRepository", { params: { owner: "example", name: "slow" }, body: { since: "2030-01-01T00:00:00.000Z" } })).toMatchObject({ status: 400, code: "invalid_input" })
})

test("a collection that hangs holds up no request and no document, and disabling ends it", async () => {
  const github = new FakeGitHub([fromScenario("webLimit"), fromScenario("importLimit")], 1)
  const { sources, call, refused } = startServer(github, { "Upload rules": [stated("L2", "limited to 20 MB.")], "diff --git": [change()] })
  await call("addRepository", { body: { repository: "example/harbor" } })
  const reached = Promise.withResolvers<void>()
  const released = Promise.withResolvers<void>()
  let lists = 0
  github.fail = async call => {
    // The sync reads one page and the backfill hangs on its second.
    if (!call.startsWith("list") || ++lists < 3) return
    reached.resolve()
    await released.promise
  }
  await call("backfillRepository", { params: harbor, body: { since: SINCE } })
  await sources.poll()
  await reached.promise
  expect(await call("getRepository", { params: harbor })).toMatchObject({ isSyncing: true, nextSyncAt: null })
  await call("addDocument", { body: { name: rule.name, content: { text: rule.text } } })
  expect(await call("syncRepository", { params: harbor })).toMatchObject({ repository: "example/harbor" })
  await sources.poll()
  while ((await call("getDocument", { params: { document: rule.name } })).versions[0]!.processing.state === "pending") await Bun.sleep(5)

  const before = await call("listPullRequests", { params: harbor })
  expect(await call("setRepository", { params: harbor, body: { enabled: false } })).toMatchObject({ enabled: false, isSyncing: false, nextSyncAt: null })
  released.resolve()
  await sources.stop()
  const after = await call("listPullRequests", { params: harbor })
  expect(after.items.map(({ number }) => number)).toEqual(before.items.map(({ number }) => number))
  for (const name of ["syncRepository", "backfillRepository", "retryPullRequest"] as const) {
    const input = { params: { ...harbor, ...(name === "retryPullRequest" && { number: before.items[0]!.number }) }, body: name === "backfillRepository" ? { since: SINCE } : {} }
    expect(await refused(name, input as never)).toMatchObject({ status: 409, code: "conflict" })
  }
})

test("a pull request that waits or failed can be tried again, and nothing else can", async () => {
  const github = new FakeGitHub([fromScenario("webLimit"), fromScenario("importLimit")])
  const { sources, clock, call, refused } = startServer(github, { "web-editor": [change()], "bulk-import": [change()] })
  await call("addRepository", { body: { repository: "example/harbor" } })
  github.fail = call => {
    if (call === "read 41") throw new OperationError(OperationErrorCode.Unavailable, "GitHub could not be reached")
  }
  await call("backfillRepository", { params: harbor, body: { since: SINCE } })
  await sources.drain()
  const params = { ...harbor, number: 41 }
  const processing = async () => (await call("getPullRequest", { params })).pullRequest.processing
  expect(await processing()).toMatchObject({ state: "pending", attempts: 1, failure: { code: "unavailable" }, settledAt: null, canRetry: true })
  for (const delay of [retryDelayMs, 2 * retryDelayMs]) {
    clock.advance(delay)
    await sources.drain()
  }
  expect(await processing()).toMatchObject({ state: "failed", attempts: 3, failure: { message: "GitHub could not be reached" }, canRetry: true })

  github.fail = () => {}
  const retried = await call("retryPullRequest", { params })
  expect(retried.processing).toEqual({ state: "pending", attempts: 0, failure: null, settledAt: null, canRetry: false })
  expect(await refused("retryPullRequest", { params })).toMatchObject({ status: 409, code: "conflict", retryable: false })
  await sources.drain()
  expect(await processing()).toMatchObject({ state: "admitted", canRetry: false })
  expect(await refused("retryPullRequest", { params })).toMatchObject({ status: 409 })

  // Another sync finds the same pull requests and neither reads nor admits one again.
  const reads = github.calls.filter(call => call.startsWith("read")).length
  await call("syncRepository", { params: harbor })
  await sources.drain()
  expect(github.calls.filter(call => call.startsWith("read"))).toHaveLength(reads)
  expect((await call("getRepository", { params: harbor })).pullRequests).toEqual({ pending: 0, admitted: 2, empty: 0, failed: 0 })
})

test("a wrong model configuration is visible, and a retry says that it waits for the correction", async () => {
  const { sources, call, refused } = startServer(undefined, { "Upload rules": [{ error: OperationErrorCode.Misconfigured }] })
  await call("addDocument", { body: { name: rule.name, content: { text: rule.text } } })
  await sources.drain()
  const params = { document: rule.name, version: 1 }
  expect((await call("getDocumentVersion", { params })).version.processing).toMatchObject({ state: "pending", attempts: 0, failure: { code: "misconfigured" }, canRetry: false })
  expect(await refused("retryDocumentVersion", { params })).toMatchObject({ status: 409, message: expect.stringContaining("until the model configuration is corrected") })
  // The next process goes on with it.
  const next = startServer(undefined, { "Upload rules": [stated("L2", "limited to 20 MB.")] })
  await next.sources.drain()
  expect((await next.call("getDocumentVersion", { params })).version).toMatchObject({ processing: { state: "admitted", failure: null }, beliefCount: 1 })
})

test("an answer that nobody accepted is not quoted to the members", async () => {
  const secretive = stated("lines the model made up", "limited to 20 MB.")
  const { sources, call } = startServer(undefined, { "Upload rules": Array(8).fill(secretive) })
  await call("addDocument", { body: { name: rule.name, content: { text: rule.text } } })
  await sources.drain()
  const { version } = await call("getDocumentVersion", { params: { document: rule.name, version: 1 } })
  expect(version.processing.failure).toMatchObject({ code: "malformed_output", message: "The model gave no answer that could be used" })
  expect(JSON.stringify(await call("listDocuments"))).not.toContain("made up")
})

test("each version keeps its own text, citations and findings, also after an update that drops a clause", async () => {
  const [first, second] = [rule.text, rule.text.replace(/^Attachments sent from the mobile app.*\n/m, "")]
  expect(second.length).toBeLessThan(first.length)
  const mobile = "Attachments sent from the mobile app are limited to 20 MB."
  const web = "Attachments sent from the web editor are limited to 20 MB."
  const { sources, core, call, refused, publish } = startServer(undefined, { "Upload rules": [stated("L3", mobile), stated("L2", web)] })
  const preview = await call("previewDocument", { body: { name: rule.name, content: { text: first } } })
  expect((await call("listDocuments")).documents).toEqual([])
  const added = await call("addDocument", { body: { name: rule.name, content: { base64: base64(first) } } })
  expect(added).toMatchObject({ guidance: false, versions: [{ version: 1, processing: { state: "pending", attempts: 0, canRetry: false }, beliefCount: 0, maintenance: null }] })
  const { name: _, text, omissions: __, ...captured } = preview
  expect([text, added.versions[0]!]).toEqual([first, expect.objectContaining(captured)])
  await sources.drain()
  const document = { document: rule.name }
  const read = (version: number) => call("getDocumentVersion", { params: { ...document, version } })
  const original = await read(1)
  await publish("ticket-1", original.admitted.beliefs[0]!.ref)

  // The same content is no new version, however it is sent, and other content needs an explicit one.
  expect((await call("addDocument", { body: { name: rule.name, content: { text: first } } })).versions).toHaveLength(1)
  expect((await call("addDocumentVersion", { params: document, body: { content: { base64: base64(first) } } })).versions).toHaveLength(1)
  expect(await refused("addDocument", { body: { name: rule.name, content: { text: second } } })).toMatchObject({ status: 409, code: "conflict" })
  const updated = await call("addDocumentVersion", { params: document, body: { content: { text: second } } })
  expect(updated.versions.map(({ version, processing }) => [version, processing.state])).toEqual([[2, "pending"], [1, "admitted"]])
  await sources.drain()

  const [old, recent] = [await read(1), await read(2)]
  expect([old.text, recent.text]).toEqual([first, second])
  // Nothing was repealed because the new version leaves it out.
  expect(old.version).toEqual(original.version)
  expect(old.admitted.beliefs).toMatchObject([{ claim: mobile, locators: ["L3"], isActive: true }])
  expect(old.admitted.linkedFindings.map(({ ticketId }) => ticketId)).toEqual(["ticket-1"])
  expect(recent.admitted).toMatchObject({ beliefs: [{ claim: web, locators: ["L2"] }], linkedFindings: [] })
  expect(recent.admitted.sources).not.toEqual(old.admitted.sources)
  const source = await core.readSource({ ...old.admitted.sources[0]!, locator: "L3" })
  expect(source.status === "ok" && new TextDecoder().decode(source.value.bytes)).toBe(mobile)
  expect(await refused("getDocumentVersion", { params: { ...document, version: 3 } })).toMatchObject({ status: 404 })
})

test("a file is checked by its bytes, and a refusal says what is wrong", async () => {
  const { call, refused } = startServer()
  const preview = (name: string, content: { text: string } | { base64: string }) => refused("previewDocument", { body: { name, content } })
  expect(await preview("a.md", { base64: base64(new Uint8Array([0x23, 0xff, 0xfe])) })).toMatchObject({ status: 422, message: "The file is not UTF-8 text" })
  expect(await preview("a.md", { base64: base64("a\0b") })).toMatchObject({ status: 422 })
  expect(await preview("a.pdf", { base64: base64("%PDF") })).toMatchObject({ status: 422, message: expect.stringContaining(".md, .markdown, .txt") })
  expect(await preview("a.md", { base64: "no base64!" })).toMatchObject({ status: 400 })
  for (const blank of ["", " \n\t"]) expect(await preview("a.md", { base64: base64(blank) })).toMatchObject({ status: 400, message: "The document holds no text" })
  const { maxBytes } = SUPPORTED_DOCUMENTS
  const tooLarge = await preview("a.md", { base64: base64("x".repeat(maxBytes + 1)) })
  expect(tooLarge).toMatchObject({ status: 400, message: `The document has ${maxBytes + 1} bytes. The limit is ${maxBytes}.` })
  expect(await preview("a.md", { base64: base64("x".repeat(1024 * 1024)) })).toMatchObject({ status: 400, message: expect.stringContaining("A document has a lower limit") })
  // Characters are no measure of bytes, and a byte order mark and Windows line ends stay.
  const exact = `\uFEFF# Größe\r\n![plan](plan.png)\r\n`
  expect(await call("previewDocument", { body: { name: "größe.md", content: { base64: base64(exact) } } })).toMatchObject({
    text: exact,
    bytes: new TextEncoder().encode(exact).length,
    omissions: ["Images were not opened (1 referenced)."],
  })
  expect((await call("previewDocument", { body: { name: "a.md", content: { text: "ä".repeat(maxBytes / 2) } } })).bytes).toBe(maxBytes)
})

test("a document name survives the URL of a real server", async () => {
  const { http, call, refused } = startServer()
  const server = Bun.serve({ port: 0, fetch: http.fetch })
  try {
    const names = ["docs/team rules.md", "100% sure? #1 & more.md", "%2F.txt", "上传规则 – Größe.md", "../secret.md", "a+b;c.md", "preview"]
    for (const [index, name] of names.entries()) {
      await call("addDocument", { body: { name, format: "text", content: { text: `Text ${index}` } } })
      const response = await fetch(`${server.url.origin}/api/documents/${encodeURIComponent(name)}/versions/1`)
      expect([name, response.status, await response.json()]).toEqual([name, 200, expect.objectContaining({ text: `Text ${index}`, version: expect.objectContaining({ document: name }) })])
    }
    expect((await call("listDocuments")).documents).toHaveLength(names.length)
  } finally {
    await server.stop(true)
  }
  for (const name of [".", "..", " a.md", "a\nb.md"]) expect(await refused("addDocument", { body: { name, content: { text: "A" } } })).toMatchObject({ status: 400, code: "invalid_input" })
})

test("a version keeps the format of the document unless it names another one", async () => {
  const { call } = startServer()
  await call("addDocument", { body: { name: "Notes", format: "markdown", content: { text: "# One" } } })
  const add = (body: Input<"addDocumentVersion">["body"]) => call("addDocumentVersion", { params: { document: "Notes" }, body })
  expect((await add({ content: { text: "# One" } })).versions).toHaveLength(1)
  expect((await add({ content: { text: "# Two" } })).versions[0]).toMatchObject({ version: 2, format: "markdown" })
  expect((await add({ format: "text", content: { text: "# Two" } })).versions[0]).toMatchObject({ version: 3, format: "text" })
})

test("guidance is off by default, and maintenance is asked for only by admitted versions", async () => {
  const { sources, call } = startServer(undefined, { "Upload rules": [stated("L1", "# Upload rules"), stated("L1", "# Upload rules")], Nothing: [answer()] })
  const params = { document: rule.name }
  const maintenance = async (document: string = rule.name) => (await call("getDocument", { params: { document } })).versions.map(version => version.maintenance)
  await call("addDocument", { body: { name: rule.name, content: { text: rule.text } } })
  await call("addDocument", { body: { name: "empty.md", guidance: true, content: { text: "Nothing here" } } })
  await sources.drain()
  expect([await maintenance(), await maintenance("empty.md")]).toEqual([[null], [null]])
  // The history of a version without Beliefs is complete.
  expect(await call("getDocumentVersion", { params: { document: "empty.md", version: 1 } })).toMatchObject({ text: "Nothing here", version: { processing: { state: "empty", attempts: 1, settledAt: expect.any(String) } }, admitted: NONE })

  // Switched on after the admission, the version that is there asks for its check.
  expect(await call("setDocument", { params, body: { guidance: true } })).toMatchObject({ guidance: true, versions: [{ maintenance: "pending" }] })
  await sources.acknowledge({ ...params, version: 1 })
  await call("addDocumentVersion", { params, body: { content: { text: `${rule.text}More.\n` } } })
  expect(await maintenance()).toEqual([null, "done"])
  await sources.drain()
  expect(await maintenance()).toEqual(["pending", "done"])
  // Switched off, nothing is asked for any more, and what was done stays done.
  await call("setDocument", { params, body: { guidance: false } })
  expect(await maintenance()).toEqual([null, "done"])
})

test("another process shows the same state, and the activity holds what is over", async () => {
  const github = new FakeGitHub([fromScenario("webLimit"), fromScenario("importLimit")])
  github.fail = call => {
    if (call === "read 42") throw new OperationError(OperationErrorCode.UnsupportedCapability, "The diff is larger than GitHub returns")
  }
  const first = startServer(github, { "web-editor": [change()], Nothing: [answer()] })
  await first.call("addRepository", { body: { repository: "example/harbor" } })
  await first.call("backfillRepository", { params: harbor, body: { since: SINCE } })
  await first.sources.drain()
  first.clock.advance(1_000)
  await first.call("addDocument", { body: { name: "empty notes.md", content: { text: "Nothing here" } } })
  await first.sources.drain()
  await first.call("addDocument", { body: { name: "waiting.md", content: { text: "Later" } } })
  await first.call("setRepository", { params: harbor, body: { enabled: false } })

  const next = startServer(github, {}, first.clock)
  const stateOf = async ({ call }: typeof first) => [await call("listRepositories"), await call("listPullRequests", { params: harbor }), await call("listDocuments")]
  expect(await stateOf(next)).toEqual(await stateOf(first))

  const activity = createIntakeActivity(next.sources)
  expect(await activity.count()).toBe(3)
  const events = await activity.latest(10)
  expect(events.map(event => ActivityEvent.parse(event))).toEqual(events)
  const { beliefs } = (await next.call("getPullRequest", { params: { ...harbor, number: 41 } })).admitted
  expect(events).toMatchObject([
    { id: "intake:document/empty%20notes.md/1", outcome: "empty", headline: "empty notes.md", beliefs: [], intake: { document: "empty notes.md", version: 1 } },
    { id: "intake:pull-request/example/harbor/42", outcome: "failed", beliefs: [], intake: { repository: "example/harbor", number: 42 } },
    { id: "intake:pull-request/example/harbor/41", outcome: "admitted", beliefs: beliefs.map(({ ref }) => ref), actor: { kind: "provider" } },
  ])
  expect(await activity.latest(1)).toEqual([events[0]!])
})

const commitCount = async () => (await contentsOf(migrated.database)).commits!.length
const readsOf = (github: FakeGitHub) => github.calls.filter(call => call.startsWith("read"))
const pier = { owner: "example", name: "pier" }

// SIMULATED. Fails only for one repository.
class PartlyFailingGitHub extends FakeGitHub {
  failing: { repository: string; error: Error } | null = null
  private check(repository: string) {
    if (this.failing?.repository === repository) throw this.failing.error
  }
  override checkAccess = async (repository: string) => this.check(repository)
  override async listPullRequests(repository: string, page: number) {
    this.check(repository)
    return super.listPullRequests(repository, page)
  }
}

test("two repositories are independent: a limit, a refusal or a switch of one leaves the other alone", async () => {
  const github = new PartlyFailingGitHub([fromScenario("webLimit"), fromScenario("importLimit", { repository: "example/pier", number: 7 })])
  const { sources, clock, call } = startServer(github, { "web-editor": [change()], "bulk-import": [change()] })
  for (const repository of ["example/harbor", "example/pier"]) await call("addRepository", { body: { repository } })
  for (const params of [harbor, pier]) await call("backfillRepository", { params, body: { since: SINCE } })
  const resumeAt = new Date(START + 600_000)
  github.failing = { repository: "example/pier", error: new RateLimited(resumeAt) }
  await sources.drain()
  const states = async () => (await call("listRepositories")).repositories.map(({ repository, status }) => [repository, status.reason, status.until])
  const next = () => new Date(clock.now().getTime() + syncEveryMs).toISOString()
  expect(await states()).toEqual([["example/harbor", "up_to_date", next()], ["example/pier", "rate_limited", resumeAt.toISOString()]])

  clock.advance(600_000)
  github.failing = { repository: "example/pier", error: new AccessRefused(AccessStatus.Denied) }
  await sources.drain()
  expect(await states()).toEqual([["example/harbor", "up_to_date", next()], ["example/pier", "access_refused", next()]])

  github.failing = null
  await call("setRepository", { params: harbor, body: { enabled: false } })
  clock.advance(syncEveryMs)
  await sources.drain()
  expect(await states()).toEqual([["example/harbor", "disabled", null], ["example/pier", "up_to_date", next()]])
  expect((await call("listPullRequests", { params: pier })).items.map(({ number, status }) => [number, status.reason])).toEqual([[7, "admitted"]])
  expect((await call("getPullRequest", { params: { ...harbor, number: 41 } })).admitted.beliefs).toHaveLength(1)
})

test("archiving hides a repository and ends its collection, its evidence stays, and restoring collects nothing by itself", async () => {
  const github = new FakeGitHub([fromScenario("webLimit")])
  const { sources, clock, core, call, refused, publish } = startServer(github, { "web-editor": [change("Sets 50 MB")], "bulk-import": [change()] })
  await call("addRepository", { body: { repository: "example/harbor" } })
  await call("backfillRepository", { params: harbor, body: { since: SINCE } })
  await sources.drain()
  const read = async () => {
    const { pullRequest: { processing, title }, admitted } = await call("getPullRequest", { params: { ...harbor, number: 41 } })
    return { processing, title, admitted }
  }
  const before = await read()
  const [belief] = before.admitted.beliefs
  await publish("ticket-1", belief!.ref)
  const linked = await read()
  const events = await createIntakeActivity(sources).latest(10)

  const archived = await call("archiveRepository", { params: harbor })
  expect(archived).toMatchObject({ enabled: false, archivedAt: clock.now().toISOString(), nextSyncAt: null, status: { state: "disabled", reason: "archived" }, allowedActions: ["restore"], pullRequests: { admitted: 1 } })
  clock.advance(1_000)
  expect(await call("archiveRepository", { params: harbor })).toEqual(archived)
  expect(await call("listRepositories")).toEqual({ repositories: [] })
  expect(await call("listRepositories", { query: { archived: "false" } })).toEqual({ repositories: [] })
  expect(await call("listRepositories", { query: { archived: "true" } })).toEqual({ repositories: [archived] })
  expect(await call("getRepository", { params: harbor })).toEqual(archived)

  // Everything opens as before, down to the cited line.
  expect(await read()).toEqual(linked)
  expect(linked.admitted.linkedFindings).toMatchObject([{ ticketId: "ticket-1" }])
  expect((await call("listPullRequests", { params: harbor })).total).toBe(1)
  expect(await createIntakeActivity(sources).latest(10)).toEqual(events)
  const source = await core.readSource({ ...linked.admitted.sources[0]!, locator: belief!.locators[0]! })
  expect(source.status === "ok" && new TextDecoder().decode(source.value.bytes)).toStartWith("diff --git")

  // Merged while it is archived. Nothing asks GitHub, and nothing can start a collection.
  const meanwhile = clock.now().toISOString()
  github.pullRequests.push(fromScenario("importLimit", { mergedAt: meanwhile, updatedAt: meanwhile }))
  const calls = github.calls.length
  clock.advance(24 * 3_600_000)
  await sources.drain()
  for (const [name, body] of [["setRepository", { enabled: true }], ["checkRepository", {}], ["syncRepository", {}], ["backfillRepository", { since: SINCE }]] as const) {
    expect(await refused(name, { params: harbor, body } as never)).toMatchObject({ status: 409, code: "conflict", message: expect.stringContaining("Restore it") })
  }
  expect(await refused("addRepository", { body: { repository: "Example/HARBOR" } })).toMatchObject({ status: 409, message: expect.stringContaining("Restore it instead") })
  expect(github.calls).toHaveLength(calls)

  const restored = await call("restoreRepository", { params: harbor })
  expect(restored).toMatchObject({ enabled: false, archivedAt: null, status: { reason: "disabled" }, allowedActions: ["enable", "check_access", "disable_sync", "archive"] })
  expect(await call("restoreRepository", { params: harbor })).toEqual(restored)
  await sources.drain()
  expect(github.calls).toHaveLength(calls)
  // Enabling is the separate step. It catches up, and what was collected before is not delivered again.
  await call("setRepository", { params: harbor, body: { enabled: true } })
  await sources.drain()
  expect((await call("listRepositories")).repositories).toMatchObject([{ collectFrom: SINCE, pullRequests: { admitted: 2 } }])
  expect(readsOf(github)).toEqual(["read 41", "read 42"])
  expect(await read()).toEqual(linked)
})

test("archiving ends a running collection", async () => {
  const github = new FakeGitHub([fromScenario("webLimit"), fromScenario("importLimit"), fromScenario("uncovered")], 1)
  const { sources, call } = startServer(github)
  await call("addRepository", { body: { repository: "example/harbor" } })
  await call("backfillRepository", { params: harbor, body: { since: SINCE } })
  github.fail = async asked => {
    if (asked === "list 2") await call("archiveRepository", { params: harbor })
  }
  await sources.drain()
  expect(github.calls).not.toContain("list 3")
  expect(await call("getRepository", { params: harbor })).toMatchObject({ isSyncing: false, status: { reason: "archived" } })
})

test("no pull request is delivered twice, whatever is added, synced, backfilled or switched again", async () => {
  const github = new FakeGitHub([fromScenario("webLimit"), fromScenario("importLimit"), fromScenario("uncovered"), fromScenario("webFix")])
  // Each diff has exactly one answer, so a second call of a Provider would fail its delivery.
  const { sources, clock, call } = startServer(github, { "diff --git": [change(), change(), change(), change()] })
  const add = (repository: string) => call("addRepository", { body: { repository } })
  await add("Example/Harbor")
  const backfill = (since: string) => call("backfillRepository", { params: harbor, body: { since } })
  await backfill("2026-03-03T00:00:00.000Z")
  await sources.drain()
  expect((await call("getRepository", { params: harbor })).pullRequests.admitted).toBe(2)
  const known = await add("EXAMPLE/harbor")
  expect(known).toMatchObject({ repository: "example/harbor", collectFrom: "2026-03-03T00:00:00.000Z", pullRequests: { admitted: 2 } })

  const steps = [
    () => backfill(SINCE),
    () => backfill(SINCE),
    () => backfill("2026-03-03T00:00:00.000Z"),
    () => call("syncRepository", { params: harbor }),
    () => call("setRepository", { params: harbor, body: { enabled: false } }),
    () => call("setRepository", { params: harbor, body: { enabled: true } }),
    () => call("archiveRepository", { params: harbor }),
    () => call("restoreRepository", { params: harbor }),
    () => call("setRepository", { params: harbor, body: { enabled: true } }),
    () => add("example/harbor"),
  ]
  for (const step of steps) {
    await step()
    await sources.drain()
    clock.advance(syncEveryMs)
  }
  expect((await call("listRepositories")).repositories).toMatchObject([{ collectFrom: SINCE, pullRequests: { pending: 0, admitted: 4, empty: 0, failed: 0 } }])
  expect(readsOf(github)).toHaveLength(4)
  expect(new Set(readsOf(github)).size).toBe(4)
  expect(await commitCount()).toBe(4)
})

test("a backfill that is asked for before an earlier one ended leaves out nothing of either period", async () => {
  const github = new FakeGitHub([fromScenario("webLimit"), fromScenario("importLimit"), fromScenario("uncovered")], 1)
  const { sources, clock, call } = startServer(github, { "diff --git": [change(), change(), change()] })
  await call("addRepository", { body: { repository: "example/harbor" } })
  await call("backfillRepository", { params: harbor, body: { since: SINCE } })
  const resumeAt = new Date(START + 60_000)
  github.fail = asked => {
    if (asked === "list 2") throw new RateLimited(resumeAt)
  }
  await sources.drain()
  github.fail = () => {}
  const later = "2026-03-03T12:00:00.000Z"
  expect((await call("backfillRepository", { params: harbor, body: { since: later } })).backfill).toMatchObject({ since: SINCE, finishedAt: null })
  clock.advance(60_000)
  await sources.drain()
  expect(await call("getRepository", { params: harbor })).toMatchObject({ backfill: { since: SINCE, finishedAt: expect.any(String), pullRequests: { admitted: 3 } } })
  // A finished one hands nothing over.
  expect((await call("backfillRepository", { params: harbor, body: { since: later } })).backfill).toMatchObject({ since: later })
})

test("a member reads everything, is offered nothing and is refused every write, also behind the HTTP layer", async () => {
  const github = new FakeGitHub([fromScenario("webLimit")])
  const { sources, service, call, refused } = startServer(github, { "web-editor": [change()], "Upload rules": [stated("L2", "limited to 20 MB.")] })
  await call("addRepository", { body: { repository: "example/harbor" } })
  await call("backfillRepository", { params: harbor, body: { since: SINCE } })
  await call("addDocument", { body: { name: rule.name, content: { text: rule.text } } })
  await sources.drain()
  const everything = async (member: string) => [
    await call("listRepositories", {}, member),
    await call("getRepository", { params: harbor }, member),
    await call("listPullRequests", { params: harbor }, member),
    await call("getPullRequest", { params: { ...harbor, number: 41 } }, member),
    await call("listDocuments", {}, member),
    await call("getDocumentVersion", { params: { document: rule.name, version: 1 } }, member),
  ]
  const before = await everything("alex")
  const seen = JSON.stringify(await everything("robin"))
  expect(seen).toContain("allowedActions")
  expect(seen).not.toMatch(/"allowedActions":\["/)

  const inputs: Partial<Record<Name, Input<Name>>> = {
    addRepository: { body: { repository: "example/pier" } },
    setRepository: { params: harbor, body: { enabled: false } },
    backfillRepository: { params: harbor, body: { since: SINCE } },
    retryPullRequest: { params: { ...harbor, number: 41 } },
    importPullRequest: { body: { url: "https://github.com/example/harbor/pull/41" } },
    previewDocument: { body: { name: "a.md", content: { text: "A" } } },
    addDocument: { body: { name: "a.md", content: { text: "A" } } },
    setDocument: { params: { document: rule.name }, body: { guidance: true } },
    addDocumentVersion: { params: { document: rule.name }, body: { content: { text: "A" } } },
    retryDocumentVersion: { params: { document: rule.name, version: 1 } },
  }
  const writes = (Object.keys(INTAKE_OPERATIONS) as Name[]).filter(name => INTAKE_OPERATIONS[name].method !== HttpMethod.Get)
  expect(writes).toHaveLength(14)
  for (const name of writes) {
    const input = inputs[name] ?? { params: harbor }
    expect([name, await refused(name, input as never, "robin")]).toEqual([name, expect.objectContaining({ status: 403, code: "forbidden" })])
    const direct = (service[name] as (input: object) => Promise<unknown>)({ query: {}, body: {}, ...input, principal: principalOf("robin"), viewerId: "robin" })
    await expect(direct).rejects.toMatchObject({ code: "forbidden" })
  }
  expect(await everything("alex")).toEqual(before)
})

test("the state of a repository and of its pull requests says what happens now, and offers what is accepted", async () => {
  const github = new FakeGitHub([fromScenario("webLimit"), fromScenario("importLimit"), fromScenario("uncovered")])
  const asked = Promise.withResolvers<void>()
  const answered = Promise.withResolvers<void>()
  const { sources, clock, call, refused } = startServer(github, { "web-editor": [change()], "bulk-import": [answer()], thumbnails: [change()] })
  type Reasons = { repository: RepositoryView["status"]; running: number; [number: number]: string }
  const reasons = async (): Promise<Reasons> => {
    const { status, runningPullRequests } = await call("getRepository", { params: harbor })
    const { items } = await call("listPullRequests", { params: harbor })
    return { repository: status, running: runningPullRequests, ...Object.fromEntries(items.map(({ number, status }) => [number, status.reason])) }
  }
  await call("addRepository", { body: { repository: "example/harbor" } })
  expect(await reasons()).toEqual({ repository: { state: "waiting", reason: "sync_due", until: null }, running: 0 })
  await sources.drain()
  const next = (ms = 0) => new Date(START + syncEveryMs + ms).toISOString()
  expect(await reasons()).toEqual({ repository: { state: "idle", reason: "nothing_collected", until: next() }, running: 0 })

  github.fail = async name => {
    if (name === "read 41") throw new OperationError(OperationErrorCode.Unavailable, "GitHub could not be reached")
    if (name === "read 45") {
      asked.resolve()
      await answered.promise
    }
  }
  await call("backfillRepository", { params: harbor, body: { since: SINCE } })
  const working = sources.drain()
  await asked.promise
  while ((await call("getRepository", { params: harbor })).pullRequests.empty === 0) await Bun.sleep(5)
  expect(await reasons()).toEqual({ repository: { state: "running", reason: "processing", until: null }, running: 1, 41: "retry_scheduled", 42: "empty", 45: "processing" })
  answered.resolve()
  await working
  expect(await reasons()).toMatchObject({ repository: { state: "waiting", reason: "processing_queued" }, 45: "admitted" })
  const params = { ...harbor, number: 41 }
  expect((await call("getPullRequest", { params })).pullRequest).toMatchObject({ status: { until: new Date(START + retryDelayMs).toISOString() }, allowedActions: ["retry"] })

  for (const delay of [retryDelayMs, 2 * retryDelayMs]) {
    clock.advance(delay)
    await sources.drain()
  }
  expect(await reasons()).toMatchObject({ repository: { state: "degraded", reason: "pull_requests_failed" }, 41: "failed" })
  github.fail = () => {}
  expect(await call("retryPullRequest", { params })).toMatchObject({ status: { state: "waiting", reason: "queued" }, allowedActions: [] })
  await sources.drain()
  expect(await reasons()).toMatchObject({ repository: { state: "idle", reason: "up_to_date" }, 41: "admitted" })

  // A listing that fails is repeated, and a limit names its end. Then a sync is neither offered nor accepted.
  github.fail = () => {
    throw new OperationError(OperationErrorCode.Unavailable, "GitHub could not be reached")
  }
  await call("syncRepository", { params: harbor })
  await sources.drain()
  expect((await reasons()).repository).toEqual({ state: "failed", reason: "sync_failed", until: new Date(clock.now().getTime() + retryDelayMs).toISOString() })
  const resumeAt = new Date(clock.now().getTime() + 600_000)
  github.fail = () => {
    throw new RateLimited(resumeAt)
  }
  clock.advance(retryDelayMs)
  await sources.drain()
  const limited = await call("getRepository", { params: harbor })
  expect(limited).toMatchObject({ status: { state: "waiting", reason: "rate_limited", until: resumeAt.toISOString() }, failure: { retryable: true } })
  expect(limited.allowedActions).not.toContain("sync")
  expect(await refused("syncRepository", { params: harbor })).toMatchObject({ status: 409, message: expect.stringContaining(resumeAt.toISOString()) })
  expect(limited.allowedActions).toContain("backfill")
  await call("backfillRepository", { params: harbor, body: { since: SINCE } })
})

test("a missing model key is known before the first attempt, and is no queue", async () => {
  const github = new FakeGitHub([fromScenario("webLimit")])
  const { sources, call } = startServer(github, {}, undefined, false)
  await call("addRepository", { body: { repository: "example/harbor" } })
  const params = { document: rule.name, version: 1 }
  const added = await call("addDocument", { body: { name: rule.name, content: { text: rule.text } } })
  expect(added.versions).toMatchObject([{ status: { state: "unconfigured", reason: "model_unconfigured", until: null }, processing: { state: "pending", attempts: 0 }, allowedActions: [] }])
  expect(await call("getRepository", { params: harbor })).toMatchObject({ status: { reason: "sync_due" } })
  // With the key, the same record waits for its turn.
  expect((await startServer(github).call("getDocumentVersion", { params })).version.status).toEqual({ state: "waiting", reason: "queued", until: null })
  await sources.stop()
})

test("a document shows its state from the upload to the result, and a failure can be tried again", async () => {
  const { sources, clock, call, refused } = startServer(undefined, { "Upload rules": [{ error: OperationErrorCode.Unavailable }, { error: OperationErrorCode.Refused }, stated("L2", "limited to 20 MB.")], Nothing: [answer()] })
  const params = { document: rule.name, version: 1 }
  const version = async () => (await call("getDocumentVersion", { params })).version
  const added = await call("addDocument", { body: { name: rule.name, content: { text: rule.text } } })
  expect(added).toMatchObject({ allowedActions: ["add_version", "set_guidance"], versions: [{ status: { reason: "queued" }, allowedActions: [] }] })
  expect(await refused("retryDocumentVersion", { params })).toMatchObject({ status: 409, message: "There is nothing to retry" })
  await sources.drain()
  expect(await version()).toMatchObject({ status: { state: "waiting", reason: "retry_scheduled", until: new Date(START + retryDelayMs).toISOString() }, allowedActions: ["retry"], processing: { failure: { code: "unavailable" } } })
  await call("retryDocumentVersion", { params })
  await sources.drain()
  expect(await version()).toMatchObject({ status: { state: "failed", reason: "failed", until: null }, allowedActions: ["retry"], processing: { failure: { code: "refused", retryable: false } } })
  expect((await call("retryDocumentVersion", { params })).status.reason).toBe("queued")
  await sources.drain()
  expect(await version()).toMatchObject({ status: { state: "idle", reason: "admitted" }, allowedActions: [], beliefCount: 1 })
  clock.advance(1)
  const updated = await call("addDocumentVersion", { params: { document: rule.name }, body: { content: { text: "Nothing here" } } })
  expect(updated.versions.map(({ version, status }) => [version, status.reason])).toEqual([[2, "queued"], [1, "admitted"]])
  await sources.drain()
  expect((await call("getDocument", { params: { document: rule.name } })).versions.map(({ status }) => status.reason)).toEqual(["empty", "admitted"])
  expect((await call("getDocumentVersion", { params })).text).toBe(rule.text)
})

test("the composed server knows from its settings that no model can read anything", async () => {
  const config = { databaseUrl: migrated.url, memoryDatabaseUrl: memoryUrlOf(migrated.url), host: "127.0.0.1", port: 0 }
  // The Provider has a profile of its own, and only that one counts.
  const profile = (keyEnv: string) => ({ adapter: "deepseek", model: "simulated", keyEnv })
  const modelDefaults = { profiles: { standard: profile("PATH"), extraction: profile("NO_SUCH_KEY") }, generation: "standard", embedding: LOCAL_EMBEDDING, roles: { provider: "extraction" } }
  const app = await compose(config, { log: () => {}, github: new FakeGitHub([]), identity: SIMULATED_IDENTITY, modelDefaults })
  try {
    await app.sources.addDocument({ name: rule.name, content: rule.text })
    const response = await app.api.fetch(new Request("http://local/api/documents"))
    expect(await response.json()).toMatchObject({ documents: [{ versions: [{ status: { state: "unconfigured", reason: "model_unconfigured" } }] }] })
  } finally {
    await app.close()
  }
})

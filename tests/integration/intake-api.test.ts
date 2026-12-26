// The HTTP operations of the data sources over the real Sources module, Providers, Lifecycle, Tickets and PostgreSQL.
// GitHub is a SIMULATED FakeGitHub and the model a SIMULATED ScriptedModel, so nothing here proves extraction quality.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { ActorKind, type BeliefRef, MutationStatus, OperationError, OperationErrorCode } from "../../contracts"
import { ActivityEvent, INTAKE_OPERATIONS, type OperationInput, type OperationResult } from "../../contracts/http"
import { DOCUMENTS } from "../../evals/development/scenario"
import { createIntakeActivity, createIntakeService } from "../../src/application/intake"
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
import { createStoredCore, emptyBeliefSpace } from "./canonical"
import { createMigratedDatabase } from "./support"
import { simulatedApi } from "../identity"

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
function startServer(github = new FakeGitHub([]), routes: Record<string, ScriptedStep[]> = {}, clock = new ControlledClock(START)) {
  const core = createStoredCore(migrated.database)
  const { ingestion } = ingestionHarness({ lifecycle: core, gateway: routedModel(routes), store: createPostgresTraceStore(migrated.database) })
  const store = createInteractionStore(migrated.database)
  const interaction = createInteraction({ store, beliefs: core, deliver: ingestion.human.deliver, clock, attempts: 1, retryDelayMs: 1, leaseMs: 1_000 })
  const sources = createSources({ store: createIntakeStore(migrated.database), github, ingestion, canonical: core, clock, log: () => {}, findings: interaction })
  const now = () => clock.now()
  const logged: unknown[] = []
  const api = createApi(INTAKE_OPERATIONS, createIntakeService({ sources, tickets: interaction, hasToken: false, now }), {
    log: (...entry) => void logged.push(entry),
    ...simulatedApi(),
  })
  const http = createHttpApp(async () => ({ ready: true }), { api })

  async function send(name: Name, input: { params?: object; query?: object; body?: unknown } = {}): Promise<Response> {
    const { params = {}, query = {}, body } = input
    const { method, path } = INTAKE_OPERATIONS[name]
    const url = Object.entries(params).reduce((text, [key, value]) => text.replace(`:${key}`, encodeURIComponent(String(value))), path as string)
    const init = method === "GET" ? {} : { body: JSON.stringify(body ?? {}), headers: { "Content-Type": "application/json" } }
    return http.fetch(new Request(`http://local${url}?${new URLSearchParams(query as Record<string, string>)}`, { method, ...init }))
  }
  async function call<K extends Name>(name: K, input?: Input<K>): Promise<OperationResult<(typeof INTAKE_OPERATIONS)[K]>> {
    const response = await send(name, input)
    const answer = await response.json()
    if (response.status !== 200) throw new Error(JSON.stringify({ name, answer, logged }))
    return answer as never
  }
  async function refused<K extends Name>(name: K, input?: Input<K>): Promise<Refusal> {
    const response = await send(name, input)
    const { error } = (await response.json()) as { error: Omit<Refusal, "status"> }
    return { status: response.status, ...error }
  }
  // Publishes a finding that rests on this Belief. SIMULATED: no judgment and no review stand behind it.
  async function publish(id: string, target: BeliefRef) {
    const basis = { source_refs: [], premise_refs: [target], reason: "It states a limit" }
    const candidate = { operationId: `investigate-${id}`, output: { resultIndex: 0, outputIndex: 0 } }
    const content = { question: `Is ${id} intended?`, reason: "It differs", classification: "difference" as const, delivery: "board" as const, tags: [], reads: [], approval: { runId: `review-${id}`, sequence: 0 } }
    await store.publish({ id, candidate, proposer: { kind: ActorKind.Investigator, id: "investigator" }, target, basis, publishedAt: clock.now().toISOString(), ...content }, [target])
  }
  return { http, sources, interaction, core, clock, call, refused, publish }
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

test("a wrong model configuration is visible, and a retry says that it needs a restart", async () => {
  const { sources, call, refused } = startServer(undefined, { "Upload rules": [{ error: OperationErrorCode.Misconfigured }] })
  await call("addDocument", { body: { name: rule.name, content: { text: rule.text } } })
  await sources.drain()
  const params = { document: rule.name, version: 1 }
  expect((await call("getDocumentVersion", { params })).version.processing).toMatchObject({ state: "pending", attempts: 0, failure: { code: "misconfigured" }, canRetry: false })
  expect(await refused("retryDocumentVersion", { params })).toMatchObject({ status: 409, message: expect.stringContaining("restarts") })
  // The next process goes on with it.
  const next = startServer(undefined, { "Upload rules": [stated("L2", "limited to 20 MB.")] })
  await next.sources.drain()
  expect((await next.call("getDocumentVersion", { params })).version).toMatchObject({ processing: { state: "admitted", failure: null }, beliefCount: 1 })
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

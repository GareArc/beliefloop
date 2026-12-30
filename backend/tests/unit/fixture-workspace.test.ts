import { expect, test } from "bun:test"
import { beliefKey } from "@beliefloop/contracts"
import { API_OPERATIONS, type ApiOperations, SIMULATED_MEMBER_HEADER, type OperationResult } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"
import { createApi } from "../../src/http/api"
import { createFixtureWorkspace } from "../../src/http/fixture-workspace"
import { exampleApi } from "../identity"

type Result<K extends keyof ApiOperations> = OperationResult<ApiOperations[K]>

function open() {
  const clock = { now: Date.UTC(2026, 11, 21) }
  const api = createApi(API_OPERATIONS, createFixtureWorkspace({ now: () => clock.now, processingMs: 1000 }), {
    log: () => undefined,
    mode: "fixture",
    ...exampleApi(),
  })
  const send = async (method: string, path: string, body?: object, member = "alex") => {
    const init = { method, headers: { [SIMULATED_MEMBER_HEADER]: member, "Content-Type": "application/json" }, ...(body && { body: JSON.stringify(body) }) }
    const response = await api.fetch(new Request(`http://local${path}`, init))
    return { status: response.status, body: (await response.json()) as any }
  }
  const get = async <K extends keyof ApiOperations>(_: K, path: string, member?: string) => {
    const { status, body } = await send("GET", path, undefined, member)
    expect({ path, status, body }).toMatchObject({ path, status: 200 })
    return body as Result<K>
  }
  return { clock, send, get }
}

// Every record that an answer names, as the path that opens it.
function linksOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(linksOf)
  if (typeof value !== "object" || value === null) return []
  const record = value as Record<string, unknown>
  const text = (key: string) => (typeof record[key] === "string" ? [encodeURIComponent(record[key])] : [])
  return [
    ...(text("belief_id").length > 0 ? [`/api/beliefs/${encodeURIComponent(beliefKey(record as never))}`] : []),
    ...text("source_id").flatMap(id => [`/api/sources/${id}`, `/api/sources/${id}/fragment${record.locator ? `?locator=${record.locator}` : ""}`]),
    ...[...text("ticketId"), ...((record.ticketIds as string[] | undefined) ?? [])].flatMap(id => [`/api/tickets/${id}`, `/api/tickets/${id}/trace`]),
    ...text("judgmentId").map(id => `/api/judgments/${id}`),
    // A judgment names itself `operationId` beside its display ID, and so does whatever refers to one.
    ...("displayId" in record || "judgmentDisplayId" in record ? text("operationId").map(id => `/api/judgments/${id}`) : []),
    ...("isPinned" in record ? text("id").map(id => `/api/topics/${id}`) : []),
    ...("question" in record && "id" in record ? text("id").map(id => `/api/tickets/${id}`) : []),
    ...("repository" in record && "number" in record ? [`/api/integrations/github/repositories/${record.repository}/pull-requests/${record.number}`] : []),
    ...("document" in record && "version" in record ? [`/api/documents/${text("document")[0]}/versions/${record.version}`] : []),
    ...Object.values(record).flatMap(linksOf),
  ]
}

test("every link in an answer opens a record, also after a resolution", async () => {
  const { clock, send, get } = open()
  await send("POST", "/api/tickets/ticket-1/resolution", { conclusion: "The web gateway takes 50 MB." })
  clock.now += 1000
  const visited = new Set<string>()
  const waiting = ["/api/findings", "/api/beliefs", "/api/judgments", "/api/activity", "/api/topics", ...["gateway", "billing", "mobile", "legacy"].map(name => `/api/integrations/github/repositories/acme/${name}/pull-requests`), "/api/documents", "/api/search?q=a"]
  while (waiting.length > 0) {
    const path = waiting.pop()!
    if (visited.has(path)) continue
    visited.add(path)
    waiting.push(...linksOf(await get("getSession", path)))
  }
  for (const path of ["/api/tickets/ticket-3/trace", "/api/beliefs/belief-answer-ticket-1", "/api/beliefs/belief-guess", "/api/judgments/investigate-7-1", "/api/documents/upload-rules.md/versions/1"]) {
    expect([...visited]).toContain(path)
  }
})

test("read state and pins belong to one member", async () => {
  const { send, get } = open()
  const unread = async (member: string) => (await get("countFindings", "/api/findings/counts?delivery=notify", member)).unread
  expect([await unread("alex"), await unread("robin")]).toEqual([1, 1])
  await send("PUT", "/api/findings/read", { ticketIds: ["ticket-1", "unknown"], read: true })
  await send("PUT", "/api/topics/topic-upload-limits/pin", { pinned: true }, "robin")
  await send("PUT", "/api/topics/topic-upload-limits/pin", { pinned: false })
  expect([await unread("alex"), await unread("robin")]).toEqual([0, 1])
  expect((await get("getTopic", "/api/topics/topic-upload-limits")).isPinned).toBe(false)
  expect((await get("getTopic", "/api/topics/topic-upload-limits", "robin")).isPinned).toBe(true)
})

test("a resolution freezes the discussion, refuses another one and becomes a Belief", async () => {
  const { clock, send, get } = open()
  const path = "/api/tickets/ticket-1"
  expect((await send("POST", `${path}/comments`, { text: "I will ask.", mentions: ["alex"] }, "robin")).body.discussion).toHaveLength(2)
  expect((await send("POST", `${path}/resolution`, { conclusion: "50 MB" })).body).toMatchObject({ canComment: false, resolution: { processing: { state: "pending", attempts: 0 } } })
  expect((await send("POST", `${path}/resolution`, { conclusion: "50 MB" })).status).toBe(200)
  expect(await send("POST", `${path}/resolution`, { conclusion: "50 MB" }, "robin")).toMatchObject({ status: 409, body: { error: { code: "conflict" } } })
  expect((await send("POST", `${path}/comments`, { text: "Too late" }, "robin")).status).toBe(409)
  clock.now += 1000
  expect((await get("getTicket", path)).resolution).toMatchObject({ processing: { state: "admitted", attempts: 1, beliefs: [{ belief: { claim: "50 MB", kind: "asserted" } }] } })
})

test("a conclusion can fail until somebody retries, or hold no assertion", async () => {
  const { clock, send, get } = open()
  const processing = async (id: string) => (await get("getTicket", `/api/tickets/${id}`)).resolution!.processing
  await send("POST", "/api/tickets/ticket-1/resolution", { conclusion: "Yes #fail" })
  await send("POST", "/api/tickets/ticket-2/resolution", { conclusion: "Thanks #empty" })
  clock.now += 1000
  expect(await processing("ticket-1")).toMatchObject({ state: "failed", canRetry: true, beliefs: [] })
  expect(await processing("ticket-2")).toMatchObject({ state: "empty", canRetry: false, beliefs: [] })
  await send("POST", "/api/tickets/ticket-1/resolution/retry", {})
  expect(await processing("ticket-1")).toMatchObject({ state: "pending", attempts: 1 })
  clock.now += 1000
  expect(await processing("ticket-1")).toMatchObject({ state: "admitted", attempts: 2, canRetry: false })
})

test("the data sources show every state, and a repository can be switched, archived and restored", async () => {
  const { send, get } = open()
  const path = "/api/integrations/github/repositories"
  const reasons = async (query = "") => Object.fromEntries((await get("listRepositories", `${path}${query}`)).repositories.map(({ repository, status }) => [repository.slice("acme/".length), status.reason]))
  expect(await reasons()).toEqual({ billing: "pull_requests_failed", docs: "disabled", gateway: "up_to_date", mobile: "syncing", payments: "access_refused", scanner: "rate_limited", toolkit: "sync_off", website: "nothing_collected" })
  expect(await reasons("?archived=true")).toEqual({ legacy: "archived" })
  expect(await send("POST", `${path}/acme/scanner/sync`, {})).toMatchObject({ status: 409, body: { error: { code: "conflict" } } })

  expect((await send("POST", `${path}/acme/scanner/archive`, {})).body).toMatchObject({ enabled: false, allowedActions: ["restore"] })
  expect((await send("PATCH", `${path}/acme/scanner`, { enabled: true })).status).toBe(409)
  expect((await send("POST", path, { repository: "Acme/Scanner" })).status).toBe(409)
  expect((await send("POST", `${path}/acme/scanner/restore`, {})).body).toMatchObject({ enabled: false, status: { reason: "disabled" } })
  expect((await send("PATCH", `${path}/acme/scanner`, { enabled: true })).body).toMatchObject({ enabled: true, status: { reason: "rate_limited" } })
  expect((await send("POST", path, { repository: "acme/new" })).body).toMatchObject({ repository: "acme/new", status: { reason: "nothing_collected" } })
  expect((await send("PATCH", `${path}/acme/new`, { enabled: false })).body).toMatchObject({ repository: "acme/new", status: { reason: "disabled" } })

  const documents = (await get("listDocuments", "/api/documents")).documents.map(({ name, versions }) => [name, versions[0]!.status.reason])
  expect(documents).toEqual([["faq.txt", "failed"], ["greeting.txt", "empty"], ["upload-rules.md", "admitted"]])
  expect((await send("POST", "/api/documents/faq.txt/versions/1/retry", {})).body).toMatchObject({ status: { reason: "queued" } })
  // An ordinary member sees the same and is offered nothing.
  expect(JSON.stringify([await get("listRepositories", path, "robin"), await get("listDocuments", "/api/documents", "robin")])).not.toMatch(/"allowedActions":\["|"canRetry":true/)
})

test("the setup is completed once by an Admin, and each member has a welcome of their own", async () => {
  const { clock, send, get } = open()
  expect(await get("getSetup", "/api/setup")).toMatchObject({ completedAt: null, canComplete: true })
  expect(await get("getSetup", "/api/setup", "robin")).toMatchObject({ canComplete: false, completionBlock: "not_admin" })
  expect((await send("POST", "/api/setup/completion", {}, "robin")).status).toBe(403)
  const { completedAt } = (await send("POST", "/api/setup/completion", {})).body
  await send("POST", "/api/me/onboarding/acknowledgement", {}, "robin")
  clock.now += 1000
  expect((await send("POST", "/api/setup/completion", {})).body).toMatchObject({ completedAt, completedBy: "alex", completionBlock: "completed" })
  expect((await send("POST", "/api/me/onboarding/acknowledgement", {}, "robin")).body.acknowledgedAt).toBe(completedAt)
  expect(await get("getSession", "/api/session", "robin")).toMatchObject({ setupCompletedAt: completedAt, onboardedAt: completedAt })
  expect(await get("getSession", "/api/session")).toMatchObject({ setupCompletedAt: completedAt, onboardedAt: null })
  expect(await get("getOnboarding", "/api/me/onboarding")).toMatchObject({ isFirstVisit: true })
})

test("a pause shows in the status, the components and the tasks until somebody resumes, and the settings keep what was stored", async () => {
  const { send, get } = open()
  expect((await send("POST", "/api/runtime/paid-calls/pause", {}, "robin")).status).toBe(403)
  const paused = { isPaused: true, changedAt: "2026-12-21T00:00:00.000Z", changedBy: "alex", reason: "The bill" }
  expect((await send("POST", "/api/runtime/paid-calls/pause", { reason: "The bill" })).body).toEqual(paused)
  expect((await send("POST", "/api/runtime/paid-calls/pause", { reason: "Again" })).body).toEqual(paused)
  const seen = async () => ({ status: await get("getStatus", "/api/status", "robin"), runtime: await get("getRuntime", "/api/runtime"), tasks: await get("listTasks", "/api/runtime/tasks") })
  const during = await seen()
  expect(during).toMatchObject({ status: { model: { state: "paused" }, investigation: { state: "paused" } }, runtime: { paidCalls: paused }, tasks: { counts: { pending: 2, running: 0 } } })
  expect(during.runtime.components.filter(({ state }) => state === "paused")).toHaveLength(6)
  expect(during.tasks.items.filter(({ state }) => state === "pending").map(({ waitsFor }) => waitsFor)).toEqual(["paused", "paused"])
  expect((await send("POST", "/api/runtime/work", { kind: "maintenance" })).status).toBe(409)
  expect((await send("POST", "/api/runtime/work", { kind: "collection" })).status).toBe(200)
  await send("POST", "/api/runtime/paid-calls/resume", {})
  expect(await seen()).toMatchObject({ status: { model: { state: "idle" } }, runtime: { paidCalls: { isPaused: false } }, tasks: { counts: { pending: 1, running: 1 } } })

  const { values } = await get("getRuntimeSettings", "/api/settings/runtime")
  const slower = { ...values, collection: { everyMinutes: 60 } }
  expect((await send("PUT", "/api/settings/runtime", { expectedVersion: 0, values: slower, validateOnly: true })).body).toMatchObject({ version: 0, values: slower })
  expect((await send("PUT", "/api/settings/runtime", { expectedVersion: 0, values: slower })).body).toMatchObject({ version: 1, updatedBy: "alex" })
  expect((await send("PUT", "/api/settings/runtime", { expectedVersion: 0, values })).status).toBe(409)
  expect((await get("getRuntimeSettings", "/api/settings/runtime")).values).toEqual(slower)
  expect((await send("POST", "/api/settings/runtime/reset", { expectedVersion: 1 })).body).toMatchObject({ version: 2, values })
})

test("every task of the list opens, follows a pause, and any other ID is unknown", async () => {
  const { send, get } = open()
  const look = async () => {
    for (const task of (await get("listTasks", "/api/runtime/tasks")).items) expect((await get("getTask", `/api/runtime/tasks/${encodeURIComponent(task.id)}`)).task).toEqual(task)
    return (await get("getRuntimeDiagnostics", "/api/runtime/diagnostics")).schedule.filter(({ heldBy }) => heldBy === "paused").length
  }
  expect(await look()).toBe(0)
  await send("POST", "/api/runtime/paid-calls/pause", {})
  expect(await look()).toBe(4)
  for (const id of ["review-investigate-1-0-0-1", "document/none.md/1"]) expect((await send("GET", `/api/runtime/tasks/${encodeURIComponent(id)}`)).status).toBe(404)
  expect((await send("GET", "/api/runtime/diagnostics", undefined, "robin")).status).toBe(403)
})

test("what GitHub shows needs a token, and names what was added", async () => {
  const { send, get } = open()
  const path = "/api/settings/github"
  const visible = async () => (await get("discoverRepositories", `${path}/repositories`)).items
  const free = (await visible()).find(({ subscription }) => subscription === null)!
  await send("POST", "/api/integrations/github/repositories", { repository: free.repository })
  expect((await visible()).find(({ repository }) => repository === free.repository)!.subscription).toEqual({ enabled: true, continuousSync: true, archivedAt: null })
  expect((await get("inspectRepository", `${path}/repositories/${free.repository}`)).remote?.defaultBranch).toBe(free.defaultBranch)
  expect((await get("listRepositorySyncs", `/api/integrations/github/repositories/${free.repository}/syncs`, "robin")).items).toEqual([])
  expect((await get("listRepositorySyncs", "/api/integrations/github/repositories/acme/gateway/syncs?limit=1&offset=1")).items).toHaveLength(1)
  await send("PATCH", path, { expectedVersion: 1, token: { action: "clear" } })
  expect(await get("discoverRepositories", `${path}/repositories`)).toMatchObject({ reason: "credential_missing", items: [], reach: null })
  expect(await get("getGitHubConnection", `${path}/connection`)).toMatchObject({ reason: "credential_missing", account: null, credential: { isSet: false } })
})

test("every Ticket has a graph and every Belief its replacements, also after a resolution", async () => {
  const { clock, send, get } = open()
  await send("POST", "/api/tickets/ticket-1/resolution", { conclusion: "The web gateway takes 50 MB." })
  clock.now += 1000
  for (const { id } of (await get("listFindings", "/api/findings")).items) {
    const { root, graph } = await get("getTicketGraph", `/api/tickets/${id}/graph`)
    expect(graph.nodes[0]!.id).toBe(root)
    expect([id, graph.gaps]).toEqual([id, []])
  }
  const answered = await get("getTicketGraph", "/api/tickets/ticket-1/graph")
  expect(answered.graph.edges.some(({ type, to }) => type === "answered_in" && to === answered.root)).toBe(true)
  const { items } = await get("listBeliefs", "/api/beliefs")
  for (const { ref } of items) await get("getBeliefReplacements", `/api/beliefs/${beliefKey(ref)}/replacements`)
  expect(await get("getBeliefReplacements", "/api/beliefs/belief-guess/replacements")).toMatchObject({ current: { ref: { belief_id: "belief-gateway" } }, steps: [{ reason: "The same pull request sets a limit further down." }] })
  expect((await get("getBeliefReplacements", "/api/beliefs/belief-rule/replacements")).steps).toEqual([])
})

test("the provenance of the pull request is found by number and by capture, and no other subject gets it", async () => {
  const { send, get } = open()
  const byNumber = await get("getProvenance", "/api/provenance?repository=acme/gateway&number=412")
  expect(await get("getProvenance", `/api/provenance?sourceId=${byNumber.capture!.ref.source_id}`)).toEqual(byNumber)
  expect((await send("GET", "/api/provenance?repository=acme/web&number=87")).status).toBe(404)
})

test("the next steps follow what the member did", async () => {
  const { send, get } = open()
  const codes = async (member?: string) => (await get("listNextSteps", "/api/me/next-steps", member)).steps.map(({ code }) => code)
  expect(await codes()).toContain("complete_setup")
  expect(await codes("robin")).not.toContain("complete_setup")
  await send("POST", "/api/me/onboarding/acknowledgement", {})
  await send("POST", "/api/setup/completion", {})
  expect(await codes()).toEqual(["read_priority_findings"])
})

test("a token can be replaced, cleared and tested, and what is written is seen afterwards", async () => {
  const { send, get } = open()
  const path = "/api/settings/github"
  const hasToken = async () => (await get("getIntakeCapabilities", "/api/integrations/capabilities", "robin")).github.hasToken
  expect([(await get("getGitHubSettings", path)).version, await hasToken()]).toEqual([1, true])
  expect((await send("GET", path, undefined, "robin")).status).toBe(403)
  const clear = { expectedVersion: 1, token: { action: "clear" } }
  expect((await send("PATCH", path, { ...clear, validateOnly: true })).body).toMatchObject({ version: 2, token: { isSet: false } })
  expect((await get("getGitHubSettings", path)).version).toBe(1)
  expect((await send("PATCH", path, clear)).body).toMatchObject({ version: 2, origin: "stored", updatedBy: "alex", token: { isSet: false } })
  expect((await send("PATCH", path, clear)).status).toBe(409)
  expect(await hasToken()).toBe(false)
  const outcomes = [{}, { token: "good" }, { token: "refused" }].map(async body => (await send("POST", `${path}/test`, body)).body.outcome)
  expect(await Promise.all(outcomes)).toEqual(["not_set", "accepted", "refused"])
  expect((await send("PATCH", path, { expectedVersion: 2, token: { action: "replace", value: "simulated" } })).body).toMatchObject({ version: 3, token: { isSet: true } })
  expect((await send("POST", `${path}/reset`, { expectedVersion: 3 })).body).toMatchObject({ version: 4, token: { isSet: true } })
})

test("two versions are compared, and a source leads to its record and from there to the Beliefs that cite it", async () => {
  const { send, get } = open()
  const compare = (query: string) => get("compareDocumentVersions", `/api/documents/greeting.txt/comparison?${query}`)
  expect(await compare("from=1&to=2")).toMatchObject({ isIdentical: false, added: 1, removed: 1, hunks: [{ lines: [{ change: "removed", text: "Welcome!" }, { change: "added", text: "Welcome to the team!" }] }] })
  expect(await compare("from=2&to=2")).toMatchObject({ isIdentical: true, hunks: [] })
  expect((await send("GET", "/api/documents/greeting.txt/comparison?from=1&to=3")).status).toBe(404)

  const names = async (query: string) => (await get("listBeliefs", `/api/beliefs?${query}`)).items.map(({ ref }) => ref.belief_id).toSorted()
  const [{ source_id }] = (await get("getPullRequest", "/api/integrations/github/repositories/acme/gateway/pull-requests/412")).admitted.sources as [{ source_id: string }]
  expect((await get("getSource", `/api/sources/${source_id}`)).intake).toEqual({ repository: "acme/gateway", number: 412 })
  const cited = await names(`sourceId=${source_id}`)
  expect(cited.length).toBeGreaterThan(1)
  for (const query of ["repository=Acme/Gateway", "repository=acme/gateway&number=412"]) expect(await names(query)).toEqual(cited)
  expect(await names("repository=acme/billing")).toEqual([])
  expect(await names("document=upload-rules.md&version=1")).toHaveLength(1)
  expect((await send("GET", "/api/beliefs?number=412")).status).toBe(400)
})

test("findings are filtered by who asked and by what became of the conclusion, and sorted by the last resolution", async () => {
  const { clock, send, get } = open()
  await send("POST", "/api/tickets/ticket-2/resolution", { conclusion: "No #fail" })
  clock.now += 1000
  const list = async (query: string) => (await get("listFindings", `/api/findings?${query}`)).items.map(({ id }) => id)
  expect(await list("sort=last_resolved")).toEqual(["ticket-2", "ticket-3", "ticket-1"])
  expect([await list("processing=failed"), await list("processing=admitted")]).toEqual([["ticket-2"], ["ticket-3"]])
  const all = (await get("countFindings", "/api/findings/counts")).total
  const [investigator, skeptic] = await Promise.all(["investigator", "skeptic"].map(async kind => (await get("countFindings", `/api/findings/counts?proposer=${kind}`)).total))
  expect(investigator! + skeptic!).toBe(all)
})

test("a change of the models is visible, a stale one conflicts, and no key comes back", async () => {
  const { send, get } = open()
  const PATH = "/api/settings/models"
  const before = await get("getModelSettings", PATH)
  const cleared = await send("PUT", `${PATH}/providers/acme/credential`, { expectedVersion: before.version, credential: { action: "clear" } })
  expect(cleared.body.roles.find(({ role }: { role: string }) => role === "skeptic")).toMatchObject({ provider: "acme", problem: "key_missing" })
  const model = async () => (await get("getStatus", "/api/status")).model
  expect(await model()).toMatchObject({ isConfigured: false, reason: "model_key_missing", providersWithoutKey: ["acme"], action: { operation: "setModelCredential" } })
  expect((await send("POST", `${PATH}/providers/acme/test`, {})).body).toMatchObject({ outcome: "key_missing", key: "none" })
  expect((await send("PATCH", PATH, { expectedVersion: before.version, concurrentCalls: 2 })).status).toBe(409)
  const changed = await send("PATCH", PATH, { expectedVersion: before.version + 1, roles: { skeptic: null }, profiles: { "second-opinion": null }, credentials: { acme: { action: "replace", value: "sk-invented" } } })
  expect(changed).toMatchObject({ status: 200, body: { version: before.version + 2, updatedBy: "alex" } })
  const after = await get("getModelSettings", PATH)
  expect(after).toEqual(changed.body)
  expect(await model()).toEqual(EXAMPLES.getStatus.response.model)
  expect(after.profiles.map(({ name }) => name)).not.toContain("second-opinion")
  expect(JSON.stringify(after)).not.toContain("sk-invented")
  const { areas } = await get("listSettings", "/api/settings")
  expect(areas.find(({ area }) => area === "models")).toMatchObject({ version: after.version, secrets: { acme: { isSet: true } } })
  expect((await send("PATCH", PATH, { expectedVersion: after.version, validateOnly: true, generation: "nothing" })).status).toBe(400)
  const moveTo = (baseUrl: string) => send("PATCH", PATH, { expectedVersion: after.version, validateOnly: true, providers: { acme: { baseUrl, keepKey: true } } })
  expect([(await moveTo("http://localhost:8080/v1")).status, (await moveTo("https://eu.models.example.com/v1")).status]).toEqual([400, 200])
  expect(after.approvedBaseUrls).toContain("https://eu.models.example.com/v1")
  expect(await get("getModelSettings", PATH)).toEqual(after)
  expect((await send("GET", PATH, undefined, "robin")).status).toBe(403)
})

test("the overview of the settings names the version of every area as it is now", async () => {
  const { send, get } = open()
  const overview = async () => Object.fromEntries((await get("listSettings", "/api/settings")).areas.map(({ area, version, updatedBy, secrets }) => [area, { version, updatedBy, secrets }]))
  const before = await overview()
  expect(before).toEqual(Object.fromEntries(EXAMPLES.listSettings.response.areas.map(({ area, version, updatedBy, secrets }) => [area, { version, updatedBy, secrets }])))
  const runtime = await get("getRuntimeSettings", "/api/settings/runtime")
  await send("PUT", "/api/settings/runtime", { expectedVersion: runtime.version, values: runtime.values })
  await send("PATCH", "/api/settings/github", { expectedVersion: before.github!.version, token: { action: "clear" } })
  await send("PATCH", "/api/workspace", { expectedVersion: before.workspace!.version, name: "Harbor" })
  const after = await overview()
  const raised = (area: string) => ({ version: before[area]!.version + 1, updatedBy: "alex" })
  expect(after).toMatchObject({ runtime: raised("runtime"), github: { ...raised("github"), secrets: { token: { isSet: false } } }, workspace: raised("workspace") })
  expect([after.models, after.sign_in]).toEqual([before.models, before.sign_in])
})

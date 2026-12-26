import { expect, test } from "bun:test"
import { beliefKey } from "../../contracts"
import { API_OPERATIONS, type ApiOperations, SIMULATED_MEMBER_HEADER, type OperationResult } from "../../contracts/http"
import { createApi } from "../../src/http/api"
import { createFixtureWorkspace } from "../../src/http/fixture-workspace"
import { exampleApi } from "../identity"

type Result<K extends keyof ApiOperations> = OperationResult<ApiOperations[K]>

function open() {
  const clock = { now: Date.UTC(2026, 11, 21) }
  const api = createApi(API_OPERATIONS, createFixtureWorkspace({ now: () => clock.now, processingMs: 1000 }), {
    log: () => undefined,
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
  for (const path of ["/api/tickets/ticket-3/trace", "/api/beliefs/belief-answer-ticket-1%401", "/api/beliefs/belief-guess%402", "/api/judgments/investigate-7-1", "/api/documents/upload-rules.md/versions/1"]) {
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
  expect(await reasons()).toEqual({ billing: "pull_requests_failed", docs: "disabled", gateway: "up_to_date", mobile: "syncing", payments: "access_refused", scanner: "rate_limited", website: "nothing_collected" })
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

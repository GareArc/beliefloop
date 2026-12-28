import { expect, test } from "bun:test"
import { beliefKey } from "@beliefloop/contracts"
import { API_OPERATIONS, type ApiOperations, type NotificationTarget, type OperationResult, SIMULATED_MEMBER_HEADER } from "@beliefloop/contracts/http"
import { createApi } from "../../src/http/api"
import { createFixtureWorkspace } from "../../src/http/fixture-workspace"
import { simulatedApi } from "../identity"

type Result<K extends keyof ApiOperations> = OperationResult<ApiOperations[K]>

// As `scripts/serve-fixtures.ts` serves it: who a member is follows what was changed.
function open() {
  const clock = { now: Date.UTC(2026, 11, 21) }
  const handlers = createFixtureWorkspace({ now: () => clock.now })
  const directory = () => handlers.listMembers({} as never)
  const find = async (id: string) => (await directory()).members.find(member => member.id === id) ?? null
  const api = createApi(API_OPERATIONS, handlers, { log: () => undefined, mode: "fixture", ...simulatedApi({ find, directory }) })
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

test("groups can be made, filled, renamed and deleted, and every answer shows it", async () => {
  const { send, get } = open()
  const { id } = (await send("POST", "/api/groups", { name: "Support" })).body
  expect((await send("POST", "/api/groups", { name: "sUPPORT" })).status).toBe(409)
  for (let times = 0; times < 2; times++) expect((await send("PUT", `/api/groups/${id}/members/robin`, {})).body).toMatchObject({ memberCount: 1, members: [{ id: "robin", groupIds: ["engineering", id] }] })
  await send("PATCH", `/api/groups/${id}`, { name: "Care", description: "Answers customers" })
  expect((await get("getMember", "/api/members/robin")).groups.map(({ name }) => name)).toEqual(["Care", "Engineering"])
  expect((await get("listMembers", "/api/members")).groups.map(({ name }) => name)).toEqual(["Care", "Engineering", "Product"])
  expect((await get("searchMembers", `/api/members/search?group=${id}`)).items.map(member => member.id)).toEqual(["robin"])
  await send("DELETE", "/api/groups/engineering", {})
  expect((await get("getSession", "/api/session", "robin")).member.groupIds).toEqual([id])
  expect((await get("listGroups", "/api/groups?text=customers")).items).toMatchObject([{ name: "Care", memberCount: 1 }])
  for (const path of ["/api/groups/engineering", "/api/members/sam"]) expect((await send("GET", path)).status).toBe(404)
  expect((await send("POST", "/api/groups", { name: "Mine" }, "robin")).status).toBe(403)
})

test("a new name of the Workspace, a profile and a role are there for the next request", async () => {
  const { send, get } = open()
  const { version } = await get("getWorkspace", "/api/workspace")
  expect((await send("PATCH", "/api/workspace", { expectedVersion: version, name: "Harbor", validateOnly: true })).body).toMatchObject({ name: "Harbor", version: version + 1 })
  expect((await get("getSession", "/api/session")).workspace.name).toBe("BeliefLoop")
  await send("PATCH", "/api/workspace", { expectedVersion: version, name: "Harbor" })
  expect((await send("PATCH", "/api/workspace", { expectedVersion: version, name: "Late" })).status).toBe(409)
  expect((await get("getSession", "/api/session", "robin")).workspace).toEqual({ id: "default", name: "Harbor" })
  expect((await send("POST", "/api/workspace/reset", { expectedVersion: version + 1 })).body).toMatchObject({ name: "BeliefLoop", version: version + 2 })

  await send("PATCH", "/api/me", { displayName: "Rob", title: null }, "robin")
  expect(await get("getProfile", "/api/me", "robin")).toMatchObject({ member: { name: "Rob", title: null }, googleName: "Robin Park" })
  expect((await get("getOnboarding", "/api/me/onboarding", "robin")).missingProfileFields).toEqual(["title"])
  expect((await send("PATCH", "/api/members/alex", { isActive: false })).status).toBe(409)
  await send("PATCH", "/api/members/robin", { role: "admin" })
  expect((await get("getSession", "/api/session", "robin")).permissions).toContain("manage_members")
  await send("PATCH", "/api/members/alex", { isActive: false }, "robin")
  expect((await send("GET", "/api/session")).status).toBe(401)
})

const pathOf = (target: NotificationTarget): string => {
  if (target.type === "ticket") return `/api/tickets/${target.ticketId}`
  if (target.type === "belief") return `/api/beliefs/${encodeURIComponent(beliefKey(target.belief))}`
  if (target.type === "source") return `/api/sources/${target.sourceId}`
  if (target.type === "document") return `/api/documents/${target.document}`
  if (target.type === "topic") return `/api/topics/${target.topicId}`
  if (target.type === "member") return `/api/members/${target.memberId}`
  return `/api/integrations/github/repositories/${target.repository}/pull-requests/${target.number}`
}

test("a notification opens what it names, or says that it cannot", async () => {
  const { send, get } = open()
  for (const member of ["alex", "robin"]) {
    const { items } = await get("listNotifications", "/api/me/notifications", member)
    for (const { target } of items) {
      const { status, body } = await send("GET", pathOf(target), undefined, member)
      expect([target.label, status]).toEqual([target.label, target.canOpen ? 200 : 404])
      if (target.type === "ticket") expect(target.label).toBe(body.finding.question)
    }
  }
})

test("two members have inboxes of their own, and reading one changes no Ticket and nobody else", async () => {
  const { clock, send, get } = open()
  const inboxOf = (member: string) => get("listNotifications", "/api/me/notifications", member)
  const unreadOf = async (member: string) => (await get("countUnreadNotifications", "/api/me/notifications/counts", member)).unread
  const [alex, robin] = [await inboxOf("alex"), await inboxOf("robin")]
  expect(alex.items.filter(({ id }) => robin.items.some(other => other.id === id))).toEqual([])
  expect([await unreadOf("alex"), await unreadOf("robin")]).toEqual([3, 2])
  const findings = [await get("listFindings", "/api/findings"), await get("listFindings", "/api/findings", "robin")]
  const about = alex.items.find(({ target, isRead }) => target.type === "ticket" && !isRead)!

  const mark = (member: string, read = true) => send("PUT", `/api/me/notifications/${about.id}/read`, { read }, member)
  expect((await mark("robin")).status).toBe(404)
  for (let times = 0; times < 2; times++) expect(await mark("alex")).toMatchObject({ status: 200, body: { id: about.id, isRead: true } })
  expect([await unreadOf("alex"), await unreadOf("robin")]).toEqual([2, 2])
  expect((await get("listNotifications", "/api/me/notifications?unread=true")).total).toBe(2)

  // Only what was made before the list that the member saw.
  const all = (before: string) => send("PUT", "/api/me/notifications/read", { before })
  const newest = alex.items.find(({ isRead }) => !isRead)!
  expect((await all(newest.at)).body).toMatchObject({ marked: 1, counts: { unread: 1, byKind: { [newest.kind]: 1 } } })
  expect((await all(new Date(clock.now + 1).toISOString())).status).toBe(400)
  expect((await all(alex.asOf)).body).toMatchObject({ marked: 1, counts: { unread: 0 } })
  expect((await all(alex.asOf)).body).toMatchObject({ marked: 0, counts: { unread: 0 } })
  expect(await inboxOf("robin")).toEqual(robin)
  expect([await get("listFindings", "/api/findings"), await get("listFindings", "/api/findings", "robin")]).toEqual(findings)

  // And the other way round.
  await send("PUT", "/api/findings/read", { ticketIds: ["ticket-1"], read: true }, "robin")
  expect(await unreadOf("robin")).toBe(2)
})

test("preferences and saved filters belong to one member, and a saved filter fits its list", async () => {
  const { send, get } = open()
  await send("PATCH", "/api/me/preferences", { timeZone: "Asia/Shanghai" })
  expect((await send("PATCH", "/api/me/preferences", { language: "zh-CN" })).body).toEqual({ language: "zh-CN", timeZone: "Asia/Shanghai" })
  expect(await get("getPreferences", "/api/me/preferences", "robin")).toEqual({ language: null, timeZone: null })
  expect((await send("PATCH", "/api/me/preferences", { language: null })).body).toEqual({ language: null, timeZone: "Asia/Shanghai" })
  expect((await send("PATCH", "/api/me/notification-preferences", { inApp: { mentioned: false } })).body.inApp).toMatchObject({ mentioned: false, role_changed: true })
  expect((await get("getNotificationPreferences", "/api/me/notification-preferences", "robin")).inApp.mentioned).toBe(true)

  const filtersOf = (member: string, query = "") => get("listSavedFilters", `/api/me/filters${query}`, member).then(({ filters }) => filters)
  expect(await filtersOf("robin")).toEqual([])
  const query = { list: "findings", filters: { status: "open", unread: "true" } }
  const { status, body: saved } = await send("POST", "/api/me/filters", { name: "Mine", query }, "robin")
  expect([status, saved.query]).toEqual([200, query])
  expect((await get("listFindings", `/api/findings?${new URLSearchParams(saved.query.filters)}`, "robin")).total).toBe(2)
  expect((await send("POST", "/api/me/filters", { name: "mINE", query }, "robin")).status).toBe(409)
  expect((await send("PATCH", `/api/me/filters/${saved.id}`, { query: { list: "beliefs", filters: {} } }, "robin")).status).toBe(400)
  expect((await send("PATCH", `/api/me/filters/${saved.id}`, { name: "Yours" }, "robin")).body).toMatchObject({ name: "Yours", query })
  // Somebody else can neither see, change nor delete it.
  for (const [method, body] of [["PATCH", { name: "x" }], ["DELETE", {}]] as const) expect((await send(method, `/api/me/filters/${saved.id}`, body)).status).toBe(404)
  expect((await filtersOf("alex", "?list=beliefs")).map(({ name }) => name)).toEqual(["What we agreed on"])
  expect((await send("DELETE", `/api/me/filters/${saved.id}`, {}, "robin")).body).toEqual({ deleted: saved.id })
  expect([await filtersOf("robin"), (await filtersOf("alex")).length]).toEqual([[], 2])
})

test("the own sessions can be ended, one or all others, and somebody else has their own", async () => {
  const { send, get } = open()
  const { items } = await get("listSessions", "/api/me/sessions")
  expect(items.map(({ isCurrent }) => isCurrent)).toEqual([true, false])
  expect((await send("DELETE", `/api/me/sessions/${items[1]!.id}`, {}, "robin")).status).toBe(404)
  for (let times = 0; times < 2; times++) expect((await send("DELETE", `/api/me/sessions/${items[1]!.id}`, {})).body).toEqual({ ended: items[1]!.id })
  expect((await send("POST", "/api/me/sessions/end-others", {})).body).toEqual({ ended: 0 })
  expect((await get("listSessions", "/api/me/sessions")).items).toEqual([items[0]!])
  expect((await get("listSessions", "/api/me/sessions", "robin")).total).toBe(1)
})

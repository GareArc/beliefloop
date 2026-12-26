import { expect, test } from "bun:test"
import { API_OPERATIONS, type ApiOperations, type OperationResult, SIMULATED_MEMBER_HEADER } from "../../contracts/http"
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

// The Workspace, members and groups over HTTP. The members and settings modules, the HTTP layer, M6, Topics and PostgreSQL
// are real. The sign-in is SIMULATED, and so are the models of the composed application at the end.
import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import type { HumanSignal } from "@beliefloop/contracts"
import { SIMULATED_MEMBER_HEADER } from "@beliefloop/contracts/http"
import { openDatabase } from "../../src/infrastructure/postgres/database"
import { ControlledClock } from "../clock"
import { createFinding, emptyEverything, NOTIFIED, ON_THE_BOARD, publishedBy } from "./interaction-support"
import { ADA, BEN, CLEO, errorOf, identityOf, type Person, serveMembers } from "./member-support"
import { startProcess, startVendor } from "./operational-support"
import { createEmptyDatabase, createMigratedDatabase } from "./support"

setDefaultTimeout(60_000)

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
beforeAll(async () => {
  migrated = await createMigratedDatabase()
})
afterAll(() => migrated.drop())
beforeEach(async () => {
  await emptyEverything(migrated.database)
  await migrated.database.db.execute(sql`truncate members, member_sessions, groups, group_members, settings, settings_changes`)
})

const ok = async (answer: Promise<{ status: number; body: any }>) => {
  const { status, body } = await answer
  expect({ status, body }).toMatchObject({ status: 200 })
  return body
}
async function serve(options?: Parameters<typeof serveMembers>[1]) {
  const server = serveMembers(migrated.database, options)
  return { ...server, ada: await server.signIn(ADA), ben: await server.signIn(BEN), cleo: await server.signIn(CLEO) }
}
const make = async (person: Person, name: string, description: string | null = null) => (await ok(person.call("POST", "/api/groups", { name, description }))).id as string
const namesOf = ({ items }: { items: { name: string }[] }) => items.map(({ name }) => name)

describe("the Workspace", () => {
  test("has the name of the installation until an Admin gives another one, which every process and every session tells at once", async () => {
    const { ada, ben, clock } = await serve({ clock: new ControlledClock() })
    const other = openDatabase(migrated.url)
    try {
      const elsewhere = await serveMembers(other).signIn(BEN)
      const initial = { id: "default", name: "BeliefLoop", description: null }
      expect(await ben.get("/api/workspace")).toEqual({ ...initial, defaults: { name: "BeliefLoop", description: null }, version: 0, origin: "default", updatedAt: null, updatedBy: null })
      const change = (body: object) => ada.call("PATCH", "/api/workspace", body)

      const checked = await ok(change({ expectedVersion: 0, name: " Harbor ", validateOnly: true }))
      expect(checked).toMatchObject({ name: "Harbor", version: 1, updatedBy: ada.id })
      expect(await ben.get("/api/workspace")).toMatchObject({ name: "BeliefLoop", version: 0 })

      expect(await ok(change({ expectedVersion: 0, name: " Harbor " }))).toEqual({ ...checked, updatedAt: clock.now().toISOString() })
      expect(await ok(change({ expectedVersion: 1, description: "Boats" }))).toMatchObject({ name: "Harbor", description: "Boats", version: 2, origin: "stored" })
      expect((await elsewhere.get("/api/session")).workspace).toEqual({ id: "default", name: "Harbor" })
      expect(await elsewhere.get("/api/workspace")).toEqual(await ada.get("/api/workspace"))

      expect(await ok(ada.call("POST", "/api/workspace/reset", { expectedVersion: 2 }))).toMatchObject({ ...initial, version: 3, updatedBy: ada.id })
      expect((await ben.get("/api/session")).workspace.name).toBe("BeliefLoop")
      expect(Array.from(await migrated.database.db.execute(sql`select action, outcome, keys from settings_changes order by id`))).toEqual([
        { action: "updated", outcome: "applied", keys: ["name"] },
        { action: "updated", outcome: "applied", keys: ["description"] },
        { action: "reset", outcome: "applied", keys: ["description", "name"] },
      ])
    } finally {
      await other.close()
    }
  })

  test("of two Admins at once one wins, and a stale, invalid or unauthorized change does nothing", async () => {
    const { ada, ben, logged } = await serve()
    const change = (person: Person, body: object) => person.call("PATCH", "/api/workspace", body)
    const answers = await Promise.all(["One", "Two", "Three"].map(name => change(ada, { expectedVersion: 0, name })))
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409, 409])
    const before = await ada.get("/api/workspace")
    expect(before).toMatchObject({ name: answers.find(({ status }) => status === 200)!.body.name, version: 1 })
    for (const validateOnly of [true, false]) {
      expect(errorOf(await change(ada, { expectedVersion: 0, name: "Late", validateOnly }))).toEqual([409, "conflict"])
      expect(errorOf(await ada.call("POST", "/api/workspace/reset", { expectedVersion: 7, validateOnly }))).toEqual([409, "conflict"])
    }
    for (const body of [{ name: "x" }, { expectedVersion: 1, name: "  " }, { expectedVersion: 1, name: "x".repeat(81) }, { expectedVersion: 1, id: "other" }]) expect(errorOf(await change(ada, body))).toEqual([400, "invalid_input"])
    expect(errorOf(await change(ben, { expectedVersion: 1, name: "Mine" }))).toEqual([403, "forbidden"])
    expect(errorOf(await ben.call("POST", "/api/workspace/reset", { expectedVersion: 1 }))).toEqual([403, "forbidden"])
    expect(await ada.get("/api/workspace")).toEqual(before)
    expect(logged).toEqual([])
  })
})

describe("finding members", () => {
  test("text, filters, order and pages narrow the accounts, and nobody is invented", async () => {
    const clock = new ControlledClock()
    const { ada, ben, cleo, signIn } = await serve({ clock })
    clock.advance(60_000)
    const dan = await signIn(identityOf("Dan 100% Ruiz", "dan@example.com"))
    await ben.call("PATCH", "/api/me", { title: "Support engineer" })
    await ada.call("PATCH", `/api/members/${cleo.id}`, { role: "admin" })
    await ada.call("PATCH", `/api/members/${dan.id}`, { isActive: false })
    const [support, sales] = [await make(ada, "Support"), await make(ada, "Sales")]
    for (const id of [ben.id, dan.id]) await ok(ada.call("PUT", `/api/groups/${support}/members/${id}`))
    const search = async (query: string, person = ada) => namesOf(await person.get(`/api/members/search?${query}`))

    expect(await search("")).toEqual(["Ada Osei", "Ben Ruiz", "Cleo Maas", "Dan 100% Ruiz"])
    expect([await search("text=RUIZ"), await search("text=engineer+ben"), await search("text=cleo@example"), await search("text=100%25"), await search("text=_")]).toEqual([["Ben Ruiz", "Dan 100% Ruiz"], ["Ben Ruiz"], ["Cleo Maas"], ["Dan 100% Ruiz"], []])
    expect([await search("role=admin"), await search("status=disabled"), await search("status=active&role=member")]).toEqual([["Ada Osei", "Cleo Maas"], ["Dan 100% Ruiz"], ["Ben Ruiz"]])
    expect([await search(`group=${support}`), await search(`group=${support}&status=active`), await search(`group=${sales}`), await search("group=unknown")]).toEqual([["Ben Ruiz", "Dan 100% Ruiz"], ["Ben Ruiz"], [], []])
    expect([await search("sort=role"), await search("sort=last_sign_in")]).toEqual([["Ada Osei", "Cleo Maas", "Ben Ruiz", "Dan 100% Ruiz"], ["Dan 100% Ruiz", "Ada Osei", "Ben Ruiz", "Cleo Maas"]])
    const page = await ada.get("/api/members/search?limit=2&offset=1")
    expect([namesOf(page), page.total, page.limit, page.offset]).toEqual([["Ben Ruiz", "Cleo Maas"], 4, 2, 1])
    for (const query of ["role=owner", "status=gone", "limit=0", "name=Ada"]) expect(errorOf(await ada.call("GET", `/api/members/search?${query}`))).toEqual([400, "invalid_input"])
    // The whole directory is what it was.
    expect((await ada.get("/api/members")).members.map(({ name }: { name: string }) => name)).toEqual(["Ada Osei", "Ben Ruiz", "Cleo Maas", "Dan 100% Ruiz"])
  })

  test("only an Admin and the member see the sign-ins", async () => {
    const { ada, ben, cleo } = await serve()
    const signIns = { firstAt: "2026-01-01T00:00:00.000Z", lastAt: "2026-01-01T00:00:00.000Z" }
    const group = await make(ada, "Support", "Answers")
    await ok(ada.call("PUT", `/api/groups/${group}/members/${ben.id}`))
    expect(await cleo.get(`/api/members/${ben.id}`)).toEqual({ id: ben.id, name: "Ben Ruiz", title: null, email: BEN.email, avatarUrl: BEN.avatarUrl, role: "member", isActive: true, groupIds: [group], signIns: null, groups: [{ id: group, name: "Support", description: "Answers" }] })
    for (const person of [ada, ben]) expect((await person.get(`/api/members/${ben.id}`)).signIns).toEqual(signIns)
    const shown = async (person: Person) => (await person.get("/api/members/search")).items.map((member: { signIns: object | null }) => member.signIns !== null)
    expect([await shown(ada), await shown(ben)]).toEqual([[true, true, true], [false, true, false]])
    expect(errorOf(await ben.call("GET", "/api/members/search?sort=last_sign_in"))).toEqual([403, "forbidden"])
    // A preset member of workspace.yaml is nobody here.
    for (const id of ["alex", "member-unknown"]) expect(errorOf(await ada.call("GET", `/api/members/${id}`))).toEqual([404, "not_found"])
  })
})

describe("groups", () => {
  test("an installation has none until an Admin makes one, and one member can be in two", async () => {
    const { ada, ben, cleo, logged } = await serve()
    expect(await ben.get("/api/groups")).toEqual({ items: [], total: 0, limit: 50, offset: 0 })
    expect((await ben.get("/api/members")).groups).toEqual([])
    const [support, sales] = [await make(ada, " Support ", "Answers customers"), await make(ada, "Sales")]
    const put = (group: string, member: string, method = "PUT") => ada.call(method, `/api/groups/${group}/members/${member}`)
    for (const [group, member] of [[support, ben.id], [sales, ben.id], [support, cleo.id], [support, ben.id]] as const) await ok(put(group, member))

    expect(await ben.get(`/api/groups/${support}`)).toMatchObject({ id: support, name: "Support", description: "Answers customers", memberCount: 2, members: [{ id: ben.id, groupIds: [sales, support] }, { id: cleo.id }] })
    expect((await ben.get("/api/groups")).items).toMatchObject([{ name: "Sales", memberCount: 1 }, { name: "Support", memberCount: 2 }])
    expect([namesOf(await ben.get("/api/groups?text=customers")), (await ben.get("/api/groups?limit=1&offset=1")).items.map(({ id }: { id: string }) => id)]).toEqual([["Support"], [support]])
    // Every answer that shows a member tells the same.
    expect([(await ben.get("/api/me")).member.groupIds, (await ben.get("/api/session")).member.groupIds, (await ok(ben.call("PATCH", "/api/me", { title: "Lead" }))).member.groupIds]).toEqual([[sales, support], [sales, support], [sales, support]])
    expect((await ok(ada.call("PATCH", `/api/members/${ben.id}`, { role: "admin" }))).groupIds).toEqual([sales, support])

    for (let times = 0; times < 2; times++) expect((await ok(put(support, cleo.id, "DELETE"))).members.map(({ id }: { id: string }) => id)).toEqual([ben.id])
    for (const method of ["PUT", "DELETE"]) for (const [group, member] of [["unknown", ben.id], [support, "alex"]] as const) expect(errorOf(await put(group, member, method))).toEqual([404, "not_found"])
    // A disabled account stays where it was.
    await ok(ada.call("PATCH", `/api/members/${ben.id}`, { isActive: false }))
    expect(await ada.get(`/api/groups/${sales}`)).toMatchObject({ memberCount: 1, members: [{ id: ben.id, isActive: false }] })
    expect(logged).toEqual([])
  })

  test("a name is taken in every letter case, also when two Admins are equally fast", async () => {
    const { ada } = await serve()
    const support = await make(ada, "Support")
    const sales = await make(ada, "Sales")
    const rename = (id: string, body: object) => ada.call("PATCH", `/api/groups/${id}`, body)
    for (const name of ["support", " SUPPORT ", "Ｓupport"]) {
      expect(errorOf(await ada.call("POST", "/api/groups", { name }))).toEqual([409, "conflict"])
      expect(errorOf(await rename(sales, { name }))).toEqual([409, "conflict"])
    }
    expect(await ok(rename(support, { name: "SUPPORT" }))).toMatchObject({ name: "SUPPORT", description: null })
    expect(await ok(rename(support, { description: "Answers" }))).toMatchObject({ name: "SUPPORT", description: "Answers" })
    expect(await ok(rename(support, {}))).toMatchObject({ name: "SUPPORT", description: "Answers" })
    expect(await ok(rename(support, { description: null }))).toMatchObject({ description: null })
    const rivals = await Promise.all(["Legal", "legal", "LEGAL", "leGal"].map(name => ada.call("POST", "/api/groups", { name })))
    expect(rivals.map(({ status }) => status).sort()).toEqual([200, 409, 409, 409])
    for (const body of [{ name: " " }, { name: "x".repeat(81) }, { name: "Ops", members: ["x"] }]) expect(errorOf(await ada.call("POST", "/api/groups", body))).toEqual([400, "invalid_input"])
  })

  test("only an Admin changes one", async () => {
    const { ada, ben, send } = await serve()
    const id = await make(ada, "Support")
    const writes = [["POST", "/api/groups", { name: "Mine" }], ["PATCH", `/api/groups/${id}`, { name: "Mine" }], ["DELETE", `/api/groups/${id}`, {}], ["PUT", `/api/groups/${id}/members/${ben.id}`, {}], ["DELETE", `/api/groups/${id}/members/${ben.id}`, {}]] as const
    for (const [method, path, body] of writes) {
      expect(errorOf(await ben.call(method, path, body))).toEqual([403, "forbidden"])
      expect(errorOf(await send(null, method, path, body))).toEqual([401, "unauthenticated"])
    }
    expect(await ben.get("/api/groups")).toMatchObject({ total: 1, items: [{ name: "Support", memberCount: 0 }] })
  })

  test("deleting one beside a new membership leaves neither, and the member stays", async () => {
    const { ada, ben } = await serve()
    for (let round = 0; round < 8; round++) {
      const id = await make(ada, "Support")
      const [added, removed] = await Promise.all([ada.call("PUT", `/api/groups/${id}/members/${ben.id}`), ada.call("DELETE", `/api/groups/${id}`)])
      // Whoever comes second finds no group. The answer to the first one can already miss it.
      expect([[200, 404].includes(added.status), removed.status, removed.body]).toEqual([true, 200, { deleted: id }])
      expect(errorOf(await ada.call("DELETE", `/api/groups/${id}`))).toEqual([404, "not_found"])
    }
    expect(Array.from(await migrated.database.db.execute(sql`select * from group_members`))).toEqual([])
    expect(await ada.get(`/api/members/${ben.id}`)).toMatchObject({ name: "Ben Ruiz", isActive: true, groupIds: [], groups: [] })
  })
})

// Every row of every table but the two of the groups.
async function everythingElse(): Promise<Record<string, unknown>> {
  const tables = Array.from(await migrated.database.db.execute(sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`)) as { table_name: string }[]
  const kept = tables.map(({ table_name }) => table_name).filter(name => name !== "groups" && name !== "group_members")
  const rows = await Promise.all(kept.map(async name => [name, Array.from(await migrated.database.db.execute(sql`select t::text as row from ${sql.identifier(name)} t order by 1`))]))
  return Object.fromEntries(rows)
}

test("a group changes no Belief, Ticket, source, permission or attribution, and nothing that cognition reads", async () => {
  const finding = await createFinding(migrated.database)
  const delivered: HumanSignal[] = []
  const { interaction, sources, ada, ben, cleo } = await serve({
    deliver: async signal => {
      delivered.push(signal)
      return { status: "failed", failure: { code: "refused", message: "Not today", retryable: false } }
    },
  })
  const [first, second] = [await publishedBy(interaction, await finding.approve(NOTIFIED)), await publishedBy(interaction, await finding.approve(ON_THE_BOARD))]
  await sources.addDocument({ name: "rules.md", content: "# Rules\n" })
  await ok(ben.call("POST", `/api/tickets/${first.id}/comments`, { text: "Is it?", mentions: [cleo.id] }))
  await ok(ben.call("PUT", "/api/findings/read", { ticketIds: [second.id], read: true }))

  // What two members see and may do, without the groups that stand beside their own names.
  const seen = async () => {
    const answers = [ben, cleo].flatMap(person =>
      ["/api/findings", "/api/findings/counts", `/api/tickets/${first.id}`, "/api/topics", "/api/documents", "/api/integrations/github/repositories", "/api/session"].map(async path => {
        const { member, serverTime, ...answer } = await person.get(path)
        return [path, answer]
      }),
    )
    return Promise.all(answers)
  }
  const refused = async () => errorOf(await ben.call("POST", "/api/documents", { name: "x.md", content: { text: "x" } }))
  const before = { rows: await everythingElse(), seen: await seen(), refused: await refused() }
  expect(Object.values(before.rows).flat().length).toBeGreaterThan(20)
  const unchanged = async () => expect({ rows: await everythingElse(), seen: await seen(), refused: await refused() }).toEqual(before)

  const [admins, support] = [await make(ada, "Admins"), await make(ada, "Attachment limit")]
  for (const id of [admins, support]) await ok(ada.call("PUT", `/api/groups/${id}/members/${ben.id}`))
  await unchanged()
  await ok(ada.call("PATCH", `/api/groups/${support}`, { name: "Web editor", description: "Owns the web editor" }))
  await ok(ada.call("DELETE", `/api/groups/${support}/members/${ben.id}`))
  await unchanged()

  // What the Human Provider reads names people and no group.
  await ok(ben.call("POST", `/api/tickets/${first.id}/resolution`, { conclusion: "It is intended" }))
  const resolved = { rows: await everythingElse(), seen: await seen(), refused: await refused() }
  await ok(ada.call("DELETE", `/api/groups/${admins}`))
  expect({ rows: await everythingElse(), seen: await seen(), refused: await refused() }).toEqual(resolved)
  await interaction.processResolutions()
  expect(delivered).toHaveLength(1)
  for (const name of ["Admins", "Web editor", admins, support]) expect(JSON.stringify(delivered)).not.toContain(name)
  expect((await ada.get(`/api/tickets/${first.id}`)).resolution.resolver).toEqual({ kind: "human", id: ben.id })
})

test("the composed application keeps the Workspace across processes, and the preset groups of a simulated identity can only be read", async () => {
  const vendor = startVendor()
  const database = await createEmptyDatabase()
  const [one, other] = [await startProcess(database.url, vendor.url), await startProcess(database.url, vendor.url)]
  try {
    const send = async (method: string, path: string, body: object, member = "alex") => {
      const response = await one.app.api.request(path, { method, headers: { [SIMULATED_MEMBER_HEADER]: member, "Content-Type": "application/json" }, body: JSON.stringify(body) })
      return { status: response.status, body: (await response.json()) as any }
    }
    await ok(send("PATCH", "/api/workspace", { expectedVersion: 0, name: "Harbor" }))
    expect([(await one.session()).workspace, (await other.session("robin")).workspace]).toEqual([{ id: "default", name: "Harbor" }, { id: "default", name: "Harbor" }])
    const { body } = await other.send("GET", "/api/settings")
    expect(body.areas.find(({ area }: { area: string }) => area === "workspace")).toMatchObject({ version: 1, origin: "stored", updatedBy: "alex", secrets: {} })

    expect((await other.send("GET", "/api/groups")).body).toMatchObject({ total: 2, items: [{ id: "engineering", memberCount: 2 }, { id: "product", memberCount: 2 }] })
    expect((await other.send("GET", "/api/members/search?group=engineering")).body.items).toMatchObject([{ id: "robin", signIns: null }, { id: "sam" }])
    for (const [method, path] of [["POST", "/api/groups"], ["PATCH", "/api/groups/product"], ["DELETE", "/api/groups/product"], ["PUT", "/api/groups/product/members/robin"]] as const) {
      expect(errorOf(await send(method, path, method === "POST" || method === "PATCH" ? { name: "Ops" } : {}))).toEqual([422, "unsupported"])
    }
  } finally {
    await Promise.all([one.app.close(), other.app.close()])
    await database.drop()
    vendor.stop()
  }
})

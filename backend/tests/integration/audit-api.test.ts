// `/api/settings/audit-events` on the composed application and PostgreSQL: who signed in and who did what to the administration.
// SIMULATED: Google and every person, the model and GitHub.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { AuditActionName, type AuditEvent, REQUEST_HEADER } from "@beliefloop/contracts/http"
import { operatorSources } from "../../src/application/audit"
import type { Application } from "../../src/composition"
import { openDatabase } from "../../src/infrastructure/postgres/database"
import { auditEvents } from "../../db/core/schema/audit"
import { REFUSALS_PER_MINUTE } from "../../src/modules/audit"
import { parseSourcesCommand } from "../../src/sources-command"
import { ControlledClock } from "../clock"
import { SIMULATED_KEY } from "../simulated-services"
import { startProcess, startVendor } from "./operational-support"
import { CLIENT, createInstallation, errorOf, type Installation, KEY, NEXT, setUp, STAGED, startGoogle, Visitor } from "./sign-in-support"
import { createEmptyDatabase } from "./support"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"
// Whoever runs this can have one, and a server would take it over.
delete process.env.GITHUB_TOKEN
const google = startGoogle()
const vendor = startVendor()
afterAll(() => {
  google.stop()
  vendor.stop()
})

const EVENTS = "/api/settings/audit-events"
type Page = { items: AuditEvent[]; limit: number; nextAfter: string | null }
type Ask = (method: string, path: string, body?: object) => Promise<{ status: number; body: any }>
const askAs = ({ send }: Awaited<ReturnType<typeof startProcess>>, member = "alex"): Ask => (method, path, body) => send(method, path, member, body)

async function pageOf(ask: Ask, query: Record<string, string> = {}): Promise<Page> {
  const { status, body } = await ask("GET", `${EVENTS}?${new URLSearchParams({ limit: "200", ...query })}`)
  expect([status, body]).toEqual([200, body])
  return body
}
const eventsOf = async (ask: Ask, query?: Record<string, string>) => (await pageOf(ask, query)).items
const told = ({ action, outcome, reason, target }: AuditEvent) => [action, outcome, reason, target?.id ?? null]

async function walk(ask: Ask, limit: number, query: Record<string, string> = {}): Promise<string[]> {
  const ids: string[] = []
  for (let after: string | null = ""; after !== null; ) {
    const page: Page = await pageOf(ask, { ...query, limit: String(limit), ...(after && { after }) })
    expect(page.items.length).toBeLessThanOrEqual(limit)
    ids.push(...page.items.map(({ id }) => id))
    after = page.nextAfter
  }
  return ids
}

// The records themselves, read without the code under test.
const stored = async ({ database }: Pick<Application, "database">) =>
  Array.from(await database.db.execute<{ id: string }>(sql`
    select id from (
      select 'audit:' || id as id, at, 0 as rank, id as number from audit_events
      union all select 'settings:' || id, at, 1, id from settings_changes
      union all select 'setup:' || workspace_id, completed_at, 2, 0 from workspace_setups
    ) all_records order by at desc, rank, number desc`)).map(({ id }) => id)

describe("with accounts and Google", () => {
  let installation: Installation
  let app: Application
  beforeEach(async () => {
    installation = await createInstallation(google)
    app = await installation.start()
  })
  afterEach(() => installation.drop())

  const byOf = (visitor: Visitor): Ask => (method, path, body) => visitor.call(method, path, body)
  async function team() {
    const mira = await setUp(app)
    const ben = new Visitor(app)
    await ben.signIn({ as: "ben" })
    const [miraId, benId] = [(await mira.who())!.id, (await ben.who())!.id]
    return { mira, ben, miraId, benId, admin: byOf(mira), member: byOf(ben) }
  }
  // Nothing can be recorded while this holds.
  const breakRecords = () => app.database.db.execute(sql`alter table audit_events rename to audit_events_gone`)
  const repairRecords = () => app.database.db.execute(sql`alter table audit_events_gone rename to audit_events`)

  test("the first setup leaves a trail from the code to the session of the first Admin", async () => {
    await expect(new Visitor(app).redeem("no-such-code")).rejects.toThrow("forbidden")
    const mira = await setUp(app)
    const miraId = (await mira.who())!.id
    const events = await eventsOf(byOf(mira))
    expect(events.map(({ actor, ...event }) => [actor.kind, actor.memberId, ...told(event as AuditEvent)]).toSorted()).toEqual(
      [
        ["unknown", null, "setup.code_redeemed", "refused", "forbidden", null],
        ["operator", null, "setup.code_issued", "applied", null, null],
        ["operator", null, "setup.code_redeemed", "applied", null, null],
        ["operator", null, "sign_in.prepared", "applied", null, null],
        ["operator", null, "settings.activated", "applied", null, "sign_in"],
        ["operator", null, "member.registered", "applied", null, miraId],
        ["member", miraId, "session.signed_in", "applied", null, miraId],
      ].toSorted(),
    )
    // One request did the last three.
    const activated = events.find(({ action }) => action === "settings.activated")!
    expect(events.filter(({ correlationId }) => correlationId === activated.correlationId).map(({ action }) => action).toSorted()).toEqual(["member.registered", "session.signed_in", "settings.activated"])
    expect(events.find(({ action }) => action === "setup.code_issued")!.correlationId).toBeNull()
  })

  test("a sign-in names its session in the record and to no Admin, and a refused one names nobody", async () => {
    const { benId, admin } = await team()
    const signIns = await eventsOf(admin, { action: "session.signed_in", target: benId })
    expect(signIns).toMatchObject([{ actor: { kind: "member", memberId: benId }, outcome: "applied", details: {} }])
    const rows = await app.database.db.execute(sql`select s.public_id, e.details from member_sessions s join audit_events e on e.details ->> 'sessionId' = s.public_id where s.member_id = ${benId}`)
    expect(rows).toHaveLength(1)

    await new Visitor(app).signIn({ as: "ann" })
    expect((await eventsOf(admin, { action: "session.signed_in", outcome: "refused" })).map(({ actor, target, reason }) => [actor, target, reason])).toEqual([[{ kind: "unknown", memberId: null }, null, "domain_not_allowed"]])
    // Google proved who this is, and the account exists.
    await admin("PATCH", `/api/members/${benId}`, { isActive: false })
    await new Visitor(app).signIn({ as: "ben" })
    expect((await eventsOf(admin, { outcome: "refused", target: benId })).map(told)).toEqual([["session.signed_in", "refused", "account_disabled", benId]])
  })

  test("a role and an account: applied, repeated, refused, missing", async () => {
    const { admin, member, miraId, benId } = await team()
    const change = async (ask: Ask, id: string, body: object) => (await ask("PATCH", `/api/members/${id}`, body)).status
    expect(await change(member, miraId, { role: "member" })).toBe(403)
    expect(await change(admin, miraId, { role: "member" })).toBe(409)
    expect(await change(admin, "nobody", { role: "admin" })).toBe(404)
    expect(await change(admin, benId, { role: "admin", isActive: true })).toBe(200)
    expect(await change(admin, benId, { role: "admin" })).toBe(200)
    expect(await change(admin, benId, { isActive: false })).toBe(200)
    const events = (await eventsOf(admin)).filter(({ action }) => action === "access.refused" || (action.startsWith("member.") && action !== "member.registered")).toReversed()
    expect(events.map(({ actor, details, ...event }) => [actor.memberId, ...told(event as AuditEvent), details])).toEqual([
      [benId, "access.refused", "refused", "forbidden", "updateMember", {}],
      [miraId, "member.role_changed", "refused", "last_admin", miraId, { from: "admin", to: "member" }],
      [miraId, "member.role_changed", "refused", "not_found", "nobody", { from: null, to: "admin" }],
      [miraId, "member.role_changed", "applied", null, benId, { from: "member", to: "admin" }],
      [miraId, "member.enabled", "unchanged", null, benId, {}],
      [miraId, "member.role_changed", "unchanged", null, benId, { from: "admin", to: "admin" }],
      [miraId, "member.disabled", "applied", null, benId, {}],
    ])
  })

  test("of two Admins who take each other's role away at once one wins, and the records say which", async () => {
    const { mira, ben, admin, member, miraId, benId } = await team()
    await admin("PATCH", `/api/members/${benId}`, { role: "admin" })
    const other = await installation.start()
    ben.moveTo(other)
    const statuses = await Promise.all([admin("PATCH", `/api/members/${benId}`, { role: "member" }), member("PATCH", `/api/members/${miraId}`, { role: "member" })])
    expect(statuses.filter(({ status }) => status === 200)).toHaveLength(1)
    const winner = statuses[0]!.status === 200 ? mira : ben
    const [last, before] = await eventsOf(byOf(winner), { action: "member.role_changed", to: "2099-01-01T00:00:00.000Z" })
    expect([last!.outcome, before!.outcome].toSorted()).toEqual(["applied", "refused"])
    expect([last, before].find(event => event!.outcome === "applied")!.actor.memberId).toBe((await winner.who())!.id)
  })

  test("without its record nothing goes through, and nothing is told as applied", async () => {
    const { admin, benId } = await team()
    const before = await stored(app)
    await breakRecords()
    for (const [method, path, body] of [
      ["PATCH", `/api/members/${benId}`, { role: "admin" }],
      ["POST", "/api/runtime/paid-calls/pause", {}],
      ["POST", "/api/groups", { name: "Support", description: null }],
      ["POST", "/api/documents", { name: "rules.md", content: { text: "Exports are CSV" } }],
    ] as const) {
      const { status, body: answer } = await admin(method, path, body)
      expect([path, status >= 500, answer.error.message.includes("audit")]).toEqual([path, true, false])
    }
    const late = new Visitor(app)
    expect(await late.signIn({ as: "ben" })).toContain("signInError=failed")
    expect(await late.who()).toBeNull()
    await expect(app.identity.issueSetupCode({ isRecovery: true })).rejects.toThrow()
    await repairRecords()
    expect(await stored(app)).toEqual(before)
    expect((await admin("GET", `/api/members/${benId}`)).body.role).toBe("member")
    expect([(await app.paidCalls.state()).isPaused, (await admin("GET", "/api/groups")).body.total, (await admin("GET", "/api/documents")).body.documents]).toEqual([false, 0, []])
  })

  test("a server that stops in the middle leaves an honest `started`, and a restart loses nothing", async () => {
    const { mira, admin } = await team()
    // The work itself goes on, and the end can no longer be stored.
    await app.database.db.execute(sql`create function no_end() returns trigger language plpgsql as $$ begin raise exception 'gone'; end $$`)
    await app.database.db.execute(sql`create trigger no_end before update on audit_events for each row execute function no_end()`)
    expect((await admin("POST", "/api/groups", { name: "Support", description: null })).status).toBe(200)
    expect(installation.logged).toContainEqual(expect.objectContaining({ event: "audit_not_recorded", action: "group.created" }))
    const before = await eventsOf(admin)
    expect(before[0]).toMatchObject({ action: "group.created", outcome: "started", endedAt: null, reason: null })
    const again = await installation.restart(app)
    mira.moveTo(again)
    expect(await eventsOf(admin)).toEqual(before)
  })

  test("groups: a name that is taken, a repeated request and a group that is gone", async () => {
    const { admin, benId } = await team()
    const { body: group } = await admin("POST", "/api/groups", { name: "Support", description: "kestrel description" })
    expect((await admin("POST", "/api/groups", { name: "support", description: null })).status).toBe(409)
    for (let i = 0; i < 2; i++) await admin("PUT", `/api/groups/${group.id}/members/${benId}`)
    for (let i = 0; i < 2; i++) await admin("PATCH", `/api/groups/${group.id}`, { name: "Help" })
    for (let i = 0; i < 2; i++) await admin("DELETE", `/api/groups/${group.id}/members/${benId}`)
    for (let i = 0; i < 2; i++) await admin("DELETE", `/api/groups/${group.id}`)
    const events = (await eventsOf(admin)).filter(({ action }) => action.startsWith("group.")).toReversed()
    expect(events.map(event => [...told(event), event.details])).toEqual([
      ["group.created", "applied", null, group.id, { name: "Support" }],
      ["group.created", "refused", "conflict", null, { name: "support" }],
      ["group.member_added", "applied", null, group.id, { memberId: benId }],
      ["group.member_added", "unchanged", null, group.id, { memberId: benId }],
      ["group.updated", "applied", null, group.id, { name: "Help" }],
      ["group.updated", "unchanged", null, group.id, { name: "Help" }],
      ["group.member_removed", "applied", null, group.id, { memberId: benId }],
      ["group.member_removed", "unchanged", null, group.id, { memberId: benId }],
      ["group.deleted", "applied", null, group.id, { name: "Help" }],
      ["group.deleted", "refused", "not_found", group.id, {}],
    ])
  })

  test("only an Admin browses, and a member who asks learns nothing", async () => {
    const { admin, member, ben } = await team()
    expect(errorOf(await member("GET", EVENTS))).toEqual([403, "forbidden"])
    expect(errorOf(await byOf(new Visitor(app))("GET", EVENTS))).toEqual([401, "unauthenticated"])
    // Reading is no administration and leaves no record.
    const count = (await stored(app)).length
    await member("GET", EVENTS)
    expect((await stored(app)).length).toBe(count)
    expect(await stored(app)).toEqual((await eventsOf(admin)).map(({ id }) => id))
    expect(await ben.who()).not.toBeNull()
  })

  test("the answer names the request that the records name, and no client can choose it", async () => {
    const { mira, admin } = await team()
    const response = await mira.request("/api/groups", { method: "POST", body: { name: "Support", description: null }, headers: { [REQUEST_HEADER]: "forged" } })
    const id = response.headers.get(REQUEST_HEADER)!
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    const change = await mira.request("/api/workspace", { method: "PATCH", body: { expectedVersion: 0, name: "Harbor" } })
    const events = await eventsOf(admin)
    expect(events.filter(({ correlationId }) => correlationId === id).map(({ action }) => action)).toEqual(["group.created"])
    expect(events.find(({ action }) => action === "settings.updated")).toMatchObject({ correlationId: change.headers.get(REQUEST_HEADER), target: { kind: "settings", id: "workspace" }, details: { version: 1, keys: ["name"] } })
    // The view of the settings stays as it is.
    expect(Object.keys((await admin("GET", "/api/settings/changes")).body.items[0])).not.toContain("correlationId")
  })

  test("a settings change that came too late is refused in the list, whoever finds it out", async () => {
    const { admin } = await team()
    await admin("PATCH", "/api/workspace", { expectedVersion: 0, name: "Harbor" })
    expect((await admin("PATCH", "/api/workspace", { expectedVersion: 0, name: "Other" })).status).toBe(409)
    await admin("PATCH", "/api/workspace", { expectedVersion: 0, name: "Other", validateOnly: true })
    expect((await eventsOf(admin, { targetKind: "settings", target: "workspace" })).map(told)).toEqual([
      ["settings.updated", "refused", "conflict", "workspace"],
      ["settings.updated", "applied", null, "workspace"],
    ])
  })

  test("strangers cannot fill the table, and the next record tells how many were left out", async () => {
    const clock = new ControlledClock(Date.now())
    const { mira, admin } = await team()
    const bounded = await installation.restart(app, { clock })
    mira.moveTo(bounded)
    const stranger = new Visitor(bounded)
    for (let i = 0; i < REFUSALS_PER_MINUTE + 5; i++) await stranger.redeem(`wrong-${i}`).catch(() => {})
    expect(await eventsOf(admin, { action: "setup.code_redeemed", outcome: "refused" })).toHaveLength(REFUSALS_PER_MINUTE)
    await clock.advance(61_000)
    await stranger.redeem("wrong-again").catch(() => {})
    expect((await eventsOf(admin, { action: "setup.code_redeemed", outcome: "refused" }))[0]!.details).toEqual({ omitted: 5 })
  })

  test("no secret, address of a refused person, code, request or foreign text is in the table, the list or the log", async () => {
    const canary = (name: string) => `kestrel-${name}`
    const { mira, admin, benId } = await team()
    const { code } = await app.identity.issueSetupCode({ isRecovery: true })
    await new Visitor(app).redeem(canary("wrong-code")).catch(() => {})
    const operator = new Visitor(app)
    await operator.redeem(code)
    await operator.step("saveSetupSignIn", STAGED)
    await admin("POST", "/api/settings/sign-in/prepared", { expectedVersion: 1, clientId: NEXT.clientId, clientSecret: { action: "replace", value: NEXT.clientSecret }, allowedDomain: "example.com" })
    const strangers = ["ann", "private", "unverified"]
    for (const as of strangers) await new Visitor(app).signIn({ as })
    await new Visitor(app).request(`/api/auth/google/callback?error=${canary("foreign-error")}&state=${canary("state")}`)
    await admin("PATCH", "/api/me", { title: canary("title") })
    await admin("POST", "/api/groups", { name: "Support", description: canary("description") })
    await admin("PATCH", "/api/workspace", { expectedVersion: 0, description: canary("workspace-description") })
    await admin("POST", "/api/runtime/paid-calls/pause", { reason: canary("pause-reason") })
    await admin("POST", "/api/documents", { name: "rules.md", content: { text: canary("document-text") } })
    await admin("POST", "/api/documents", { name: "rules.md", content: { text: canary("other-text") } })
    await admin("PATCH", `/api/members/${benId}`, { role: "admin", secret: canary("unknown-field") })
    await admin("PUT", "/api/settings/github/token", { expectedVersion: 0, token: { action: "replace", value: canary("token") } })
    await admin("POST", "/api/integrations/github/repositories", { repository: `https://${canary("url")}@github.com/a/b` })

    const rows = JSON.stringify(await app.database.db.execute(sql`select to_jsonb(e) as row from audit_events e union all select to_jsonb(s) from settings_changes s`))
    const list = JSON.stringify(await eventsOf(admin))
    const cookies = [...mira.cookies.values(), ...operator.cookies.values()].map(({ value }) => value).filter(value => value !== "")
    const forbidden = [canary(""), code, KEY, CLIENT.clientSecret, NEXT.clientSecret, "mira@example.com", "ann@other.example", "other.example", ...cookies]
    for (const text of forbidden) for (const [where, content] of Object.entries({ rows, list, log: JSON.stringify(installation.logged) })) expect([where, text, content.includes(text)]).toEqual([where, text, false])
    // Every one of them did leave a record.
    const actions = new Set((await eventsOf(admin)).map(({ action }) => action))
    for (const action of ["sign_in.prepared", "session.signed_in", "group.created", "settings.updated", "paid_calls.paused", "document.added", "setup.code_redeemed"]) expect([action, actions.has(action as never)]).toEqual([action, true])
  })
})

describe("with simulated members", () => {
  let database: Awaited<ReturnType<typeof createEmptyDatabase>>
  let open: Awaited<ReturnType<typeof startProcess>>[] = []
  const start = async (options: Parameters<typeof startProcess>[2] = {}) => {
    const started = await startProcess(database.url, vendor.url, options)
    open.push(started)
    return started
  }
  beforeEach(async () => {
    database = await createEmptyDatabase()
  })
  afterEach(async () => {
    await Promise.all(open.map(({ app }) => app.close()))
    open = []
    await database.drop()
  })

  const REPOSITORY = "/api/integrations/github/repositories"

  test("sources, a pause and triggered work, each with what came of it", async () => {
    const process = await start()
    const ask = askAs(process)
    const harbor = `${REPOSITORY}/example/harbor`
    for (let i = 0; i < 2; i++) await ask("POST", REPOSITORY, { repository: "Example/Harbor" })
    // Of two at the same moment one changes something.
    await Promise.all([1, 2].map(() => ask("PATCH", harbor, { enabled: false })))
    expect((await ask("POST", `${harbor}/sync`)).status).toBe(409)
    for (let i = 0; i < 2; i++) await ask("POST", `${harbor}/archive`)
    for (let i = 0; i < 2; i++) await ask("POST", `${harbor}/restore`)
    expect((await ask("PATCH", `${REPOSITORY}/example/missing`, { enabled: true })).status).toBe(404)
    const rules = { name: "rules.md", content: { text: "Exports are CSV" }, guidance: true }
    for (let i = 0; i < 2; i++) await ask("POST", "/api/documents", rules)
    expect((await ask("POST", "/api/documents", { ...rules, content: { text: "Other" } })).status).toBe(409)
    for (let i = 0; i < 2; i++) await ask("POST", "/api/documents/rules.md/versions", { content: { text: "Exports are JSON" } })
    for (let i = 0; i < 2; i++) await ask("PATCH", "/api/documents/rules.md", { guidance: false })
    expect((await ask("POST", "/api/documents/rules.md/versions/2/retry")).status).toBe(409)
    for (let i = 0; i < 2; i++) await ask("POST", "/api/runtime/paid-calls/pause", {})
    for (let i = 0; i < 2; i++) await ask("POST", "/api/runtime/paid-calls/resume")
    expect((await ask("POST", "/api/runtime/work", { kind: "collection" })).body.started).toBe(0)
    // Checks write nothing, so they leave nothing.
    await ask("POST", "/api/documents/preview", rules)

    const events = (await eventsOf(ask)).toReversed()
    expect(events.map(event => [...told(event), event.details])).toEqual([
      ["repository.added", "applied", null, "example/harbor", { continuousSync: true, since: null, until: null }],
      ["repository.added", "unchanged", null, "example/harbor", { continuousSync: true, since: null, until: null }],
      ["repository.disabled", "applied", null, "example/harbor", {}],
      ["repository.disabled", "unchanged", null, "example/harbor", {}],
      ["repository.sync_requested", "refused", "conflict", "example/harbor", {}],
      ["repository.archived", "applied", null, "example/harbor", {}],
      ["repository.archived", "unchanged", null, "example/harbor", {}],
      ["repository.restored", "applied", null, "example/harbor", {}],
      ["repository.restored", "unchanged", null, "example/harbor", {}],
      ["repository.enabled", "refused", "not_found", "example/missing", {}],
      ["document.added", "applied", null, "rules.md", { guidance: true }],
      ["document.added", "unchanged", null, "rules.md", { guidance: true }],
      ["document.added", "refused", "conflict", "rules.md", { guidance: true }],
      ["document.version_added", "applied", null, "rules.md", { version: 2 }],
      ["document.version_added", "unchanged", null, "rules.md", { version: 2 }],
      ["document.guidance_changed", "applied", null, "rules.md", { guidance: false }],
      ["document.guidance_changed", "unchanged", null, "rules.md", { guidance: false }],
      ["document.retried", "refused", "conflict", "rules.md", { version: 2 }],
      ["paid_calls.paused", "applied", null, null, {}],
      ["paid_calls.paused", "unchanged", null, null, {}],
      ["paid_calls.resumed", "applied", null, null, {}],
      ["paid_calls.resumed", "unchanged", null, null, {}],
      ["work.triggered", "applied", null, "collection", { started: 0 }],
    ])
    for (const { actor, endedAt } of events) expect([actor, endedAt !== null]).toEqual([{ kind: "member", memberId: "alex" }, true])
  })

  test("of two pauses at once by two processes one changed it", async () => {
    const [one, other] = [askAs(await start()), askAs(await start())]
    await Promise.all([one, other].map(ask => ask("POST", "/api/runtime/paid-calls/pause", {})))
    expect((await eventsOf(one, { action: "paid_calls.paused" })).map(({ outcome }) => outcome).toSorted()).toEqual(["applied", "unchanged"])
  })

  test("a write that a member may not make is refused by name, and one that breaks the contract asks for nothing", async () => {
    const process = await start()
    const member = askAs(process, "robin")
    expect((await member("POST", "/api/runtime/work", { kind: "collection" })).status).toBe(403)
    expect((await askAs(process)("POST", "/api/runtime/work", { kind: "nonsense" })).status).toBe(400)
    expect(await eventsOf(askAs(process))).toMatchObject([{ actor: { kind: "member", memberId: "robin" }, action: "access.refused", target: { kind: "operation", id: "triggerWork" }, outcome: "refused", reason: "forbidden" }])
  })

  test("what an operator does at the command line is recorded as that", async () => {
    const { app, ...process } = await start()
    const run = (...command: string[]) => parseSourcesCommand(command)!(operatorSources(app.audit, app.sources), () => {})
    await run("add", "example/harbor")
    // As if a person had only imported one of its pull requests.
    await app.sources.setContinuousSync("example/harbor", false)
    await run("add", "example/harbor")
    await run("add", "example/harbor")
    await run("disable", "example/harbor")
    await run("disable", "example/harbor")
    await expect(run("sync", "example/harbor")).rejects.toThrow()
    expect((await eventsOf(askAs({ app, ...process }))).toReversed().map(({ actor, correlationId, ...event }) => [actor.kind, correlationId, ...told(event as AuditEvent)])).toEqual([
      ["operator", null, "repository.added", "applied", null, "example/harbor"],
      // It is followed from now on, which is a change.
      ["operator", null, "repository.added", "applied", null, "example/harbor"],
      ["operator", null, "repository.added", "unchanged", null, "example/harbor"],
      ["operator", null, "repository.disabled", "applied", null, "example/harbor"],
      ["operator", null, "repository.disabled", "unchanged", null, "example/harbor"],
      ["operator", null, "repository.sync_requested", "refused", "conflict", "example/harbor"],
    ])
  })

  test("order, pages and filters agree with the records themselves, also within one moment and while new ones arrive", async () => {
    const clock = new ControlledClock(Date.parse("2026-12-20T09:00:00.000Z"))
    const process = await start({ clock })
    const ask = askAs(process)
    // Several records of one moment, from every source.
    for (let version = 0; version < 3; version++) {
      await ask("PATCH", "/api/workspace", { expectedVersion: version, name: `Harbor ${version}` })
      await ask("POST", "/api/runtime/paid-calls/pause", {})
      await ask("POST", "/api/documents", { name: `rules-${version}.md`, content: { text: `Rule ${version}` } })
      if (version === 1) await process.complete()
      if (version > 0) await clock.advance(60_000)
    }
    await askAs(process, "robin")("POST", "/api/runtime/paid-calls/resume")
    const all = await eventsOf(ask)
    expect(all.map(({ id }) => id)).toEqual(await stored(process.app))
    expect(all).toHaveLength(11)
    expect(new Set(all.map(({ id }) => id.split(":")[0]))).toEqual(new Set(["audit", "settings", "setup"]))
    for (const limit of [1, 2, 3, 50]) expect(await walk(ask, limit)).toEqual(all.map(({ id }) => id))

    const filters: [Record<string, string>, (event: AuditEvent) => boolean][] = [
      [{ by: "alex" }, ({ actor }) => actor.memberId === "alex"],
      [{ by: "robin" }, ({ actor }) => actor.memberId === "robin"],
      [{ byKind: "operator" }, () => false],
      ...Object.values(AuditActionName).map((action): [Record<string, string>, (event: AuditEvent) => boolean] => [{ action }, event => event.action === action]),
      [{ outcome: "unchanged" }, ({ outcome }) => outcome === "unchanged"],
      [{ outcome: "applied" }, ({ outcome }) => outcome === "applied"],
      [{ outcome: "started" }, () => false],
      [{ targetKind: "settings" }, ({ target }) => target?.kind === "settings"],
      [{ targetKind: "document", target: "rules-1.md" }, ({ target }) => target?.id === "rules-1.md"],
      [{ target: "workspace" }, ({ target }) => target?.id === "workspace"],
      [{ from: all[5]!.at }, ({ at }) => at >= all[5]!.at],
      [{ to: all[5]!.at }, ({ at }) => at < all[5]!.at],
      [{ from: all.at(-1)!.at, to: all[0]!.at, by: "alex", outcome: "applied" }, ({ at, outcome }) => at < all[0]!.at && outcome === "applied"],
    ]
    for (const [filter, matches] of filters) expect([filter, await walk(ask, 2, filter)]).toEqual([filter, all.filter(matches).map(({ id }) => id)])

    // A page that was read stays the page before the next one.
    const first = await pageOf(ask, { limit: "4" })
    await ask("POST", "/api/runtime/paid-calls/pause", {})
    expect((await pageOf(ask, { after: first.nextAfter! })).items.map(({ id }) => id)).toEqual(all.slice(4).map(({ id }) => id))
    for (const after of ["audit:999", "settings:x", "other:1", "nonsense", "setup:other", "constructor:1", "__proto__:1"]) expect(errorOf(await ask("GET", `${EVENTS}?after=${after}`))).toEqual([400, "invalid_input"])
  })

  test("another process reads the same after a restart, and nothing ever changes or deletes an ended record", async () => {
    const first = await start()
    await askAs(first)("POST", "/api/documents", { name: "rules.md", content: { text: "Exports are CSV" } })
    await askAs(first)("POST", "/api/runtime/paid-calls/pause", {})
    const before = await eventsOf(askAs(first))
    await first.app.close()
    open = []
    const second = await start()
    expect(await eventsOf(askAs(second))).toEqual(before)
    const own = openDatabase(database.url)
    expect(await own.db.select().from(auditEvents)).toHaveLength(2)
    await own.close()
  })
})

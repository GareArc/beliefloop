// The preferences and the saved filters of a member (#120, #121), over HTTP on the composed application with PostgreSQL.
// SIMULATED: Google and the people.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { SavedQuery } from "@beliefloop/contracts/http"
import type { Application } from "../../src/composition"
import { MAX_FILTERS } from "../../src/modules/personal"
import { createInstallation, errorOf, type Google, type Installation, setUp, startGoogle, Visitor } from "./sign-in-support"

setDefaultTimeout(60_000)

const PREFERENCES = "/api/me/preferences"
const FILTERS = "/api/me/filters"

let google: Google
let installation: Installation
let app: Application
// Mira is an Admin, and Ben is not.
let mira: Visitor
let ben: Visitor
beforeAll(async () => {
  google = startGoogle()
  installation = await createInstallation(google)
  app = await installation.start()
  mira = await setUp(app)
  ben = new Visitor(app)
  await ben.go("signIn", "ben")
})
afterAll(async () => {
  await installation.drop()
  google.stop()
})

async function restart() {
  app = await installation.restart(app)
  for (const visitor of [mira, ben]) visitor.moveTo(app)
}
const ok = async (visitor: Visitor, method: string, path: string, body?: unknown) => {
  const answer = await visitor.call(method, path, body)
  expect({ path, ...answer }).toMatchObject({ status: 200 })
  return answer.body
}
const listed = async (visitor: Visitor, query = "") => (await ok(visitor, "GET", FILTERS + query)).filters
const save = (visitor: Visitor, name: string, query: object) => visitor.call("POST", FILTERS, { name, query })
const OPEN = { list: "findings", filters: { status: "open", unread: "true" } }

test("preferences follow the browser first, keep what a change leaves out and outlast a restart", async () => {
  expect(await ok(mira, "GET", PREFERENCES)).toEqual({ language: null, timeZone: null })
  expect(await ok(mira, "PATCH", PREFERENCES, { timeZone: "Europe/Berlin" })).toEqual({ language: null, timeZone: "Europe/Berlin" })
  expect(await ok(mira, "PATCH", PREFERENCES, { language: "zh-CN" })).toEqual({ language: "zh-CN", timeZone: "Europe/Berlin" })
  expect(await ok(mira, "PATCH", PREFERENCES, {})).toEqual({ language: "zh-CN", timeZone: "Europe/Berlin" })
  await restart()
  expect(await ok(mira, "GET", PREFERENCES)).toEqual({ language: "zh-CN", timeZone: "Europe/Berlin" })
  expect(await ok(ben, "GET", PREFERENCES)).toEqual({ language: null, timeZone: null })
  expect(await ok(mira, "PATCH", PREFERENCES, { timeZone: null })).toEqual({ language: "zh-CN", timeZone: null })
})

test("an unknown zone, an offset, a wrong language or a name of somebody else is refused and changes nothing", async () => {
  const before = await ok(mira, "GET", PREFERENCES)
  for (const body of [{ timeZone: "Mars/Olympus" }, { timeZone: "+01:00" }, { timeZone: "" }, { language: "not a tag" }, { language: "en", personId: "somebody" }]) {
    expect([body, ...errorOf(await mira.call("PATCH", PREFERENCES, body))]).toEqual([body, 400, "invalid_input"])
  }
  expect(await ok(mira, "GET", PREFERENCES)).toEqual(before)
})

test("two changes of different preferences at the same moment both stay", async () => {
  await Promise.all([ben.call("PATCH", PREFERENCES, { language: "de" }), ben.call("PATCH", PREFERENCES, { timeZone: "Asia/Tokyo" })])
  expect(await ok(ben, "GET", PREFERENCES)).toEqual({ language: "de", timeZone: "Asia/Tokyo" })
})

test("a preference touches neither a Ticket, its read state nor the Beliefs", async () => {
  const shared = async () => {
    const { db } = app.database
    const [row] = await db.execute(sql`select (select count(*)::int from commits) as commits, (select count(*)::int from tickets) as tickets, (select count(*)::int from ticket_receipts) as reads, (select count(*)::int from trace_events) as events`)
    return row
  }
  const before = await shared()
  await ok(mira, "PATCH", PREFERENCES, { language: "en" })
  await ok(mira, "POST", FILTERS, { name: "Harmless", query: OPEN })
  expect(await shared()).toEqual(before!)
})

test("a filter is saved, found after a restart, renamed, given other values and deleted", async () => {
  const created = await ok(ben, "POST", FILTERS, { name: "  Open ones ", query: OPEN })
  expect(created).toMatchObject({ name: "Open ones", query: OPEN })
  const beliefs = await ok(ben, "POST", FILTERS, { name: "Agreed", query: { list: "beliefs", filters: { state: "active", kind: "asserted" } } })
  await restart()
  // By name, over all lists or in one.
  expect(await listed(ben)).toEqual([beliefs, created])
  expect(await listed(ben, "?list=findings")).toEqual([created])
  expect(await listed(ben, "?list=topics")).toEqual([])

  const path = `${FILTERS}/${created.id}`
  const renamed = await ok(ben, "PATCH", path, { name: "Mine" })
  expect(renamed).toEqual({ ...created, name: "Mine", updatedAt: renamed.updatedAt })
  const query = { list: "findings", filters: { status: "resolved" } }
  expect(await ok(ben, "PATCH", path, { query })).toMatchObject({ id: created.id, name: "Mine", query, createdAt: created.createdAt })
  // Its own name in another case is no conflict.
  expect(await ok(ben, "PATCH", path, { name: "MINE" })).toMatchObject({ name: "MINE" })
  expect(await ok(ben, "DELETE", path)).toEqual({ deleted: created.id })
  expect(errorOf(await ben.call("DELETE", path))).toEqual([404, "not_found"])
  expect(errorOf(await ben.call("PATCH", path, { name: "Again" }))).toEqual([404, "not_found"])
  expect(await listed(ben)).toEqual([beliefs])
})

test("a name is taken in one list of one member only, in any case and width", async () => {
  const first = await ok(ben, "POST", FILTERS, { name: "Board  view", query: OPEN })
  for (const name of ["board view", "BOARD VIEW", "Ｂoard view"]) expect([name, ...errorOf(await save(ben, name, OPEN))]).toEqual([name, 409, "conflict"])
  const topics = await ok(ben, "POST", FILTERS, { name: "Board view", query: { list: "topics", filters: {} } })
  const second = await ok(ben, "POST", FILTERS, { name: "Second", query: OPEN })
  expect(errorOf(await ben.call("PATCH", `${FILTERS}/${second.id}`, { name: "board VIEW" }))).toEqual([409, "conflict"])
  await ok(mira, "POST", FILTERS, { name: "Board view", query: OPEN })
  // Of two at the same moment one wins.
  const both = await Promise.all([save(ben, "Race", OPEN), save(ben, "race", OPEN)])
  expect(both.map(({ status }) => status).toSorted()).toEqual([200, 409])
  for (const { id } of [first, topics, second, both.find(({ status }) => status === 200)!.body]) await ok(ben, "DELETE", `${FILTERS}/${id}`)
})

test("a filter that its list does not take is refused, and so is one for another list", async () => {
  const { id } = await ok(ben, "POST", FILTERS, { name: "Refusals", query: OPEN })
  const refused = [
    { list: "findings", filters: { status: "closed" } },
    { list: "findings", filters: { unread: true } },
    { list: "findings", filters: { limit: "5" } },
    { list: "beliefs", filters: { status: "open" } },
    { list: "reviews", filters: {} },
    { list: "findings" },
  ]
  for (const query of refused) {
    expect(SavedQuery.safeParse(query).success).toBe(false)
    expect([query, ...errorOf(await save(ben, "Wrong", query))]).toEqual([query, 400, "invalid_input"])
    expect([query, ...errorOf(await ben.call("PATCH", `${FILTERS}/${id}`, { query }))]).toEqual([query, 400, "invalid_input"])
  }
  for (const name of ["", "   ", "x".repeat(81)]) expect(errorOf(await save(ben, name, OPEN))).toEqual([400, "invalid_input"])
  expect(errorOf(await ben.call("PATCH", `${FILTERS}/${id}`, { query: { list: "topics", filters: {} } }))).toEqual([400, "invalid_input"])
  expect((await listed(ben, "?list=findings")).map(({ query }: any) => query)).toEqual([OPEN])
  await ok(ben, "DELETE", `${FILTERS}/${id}`)
})

test("nobody sees, changes or deletes a filter of somebody else, also no Admin", async () => {
  const { id } = await ok(ben, "POST", FILTERS, { name: "Private view", query: OPEN })
  const own = await listed(ben)
  const missing = await mira.call("DELETE", `${FILTERS}/filter-unknown`)
  for (const [method, body] of [["PATCH", { name: "Taken over" }], ["PATCH", { query: { list: "topics", filters: {} } }], ["DELETE", {}]] as const) {
    // The answer for one that never existed, word for word.
    expect(await mira.call(method, `${FILTERS}/${id}`, body)).toEqual(missing)
  }
  expect(JSON.stringify(await listed(mira))).not.toContain("Private view")
  expect(await listed(ben)).toEqual(own)
  expect(await listed(ben)).toHaveLength(own.length)
})

test("a member has a bounded number of filters", async () => {
  const { id: personId } = (await ben.who())!
  const { db } = app.database
  const have = (await listed(ben)).length
  await db.execute(sql`insert into saved_filters (id, person_id, list, name, key, filters, created_at, updated_at) select 'bulk-' || n, ${personId}, 'topics', 'Bulk ' || n, 'bulk ' || n, '{}', now(), now() from generate_series(1, ${MAX_FILTERS - have - 1}::int) n`)
  expect((await Promise.all([save(ben, "Last", OPEN), save(ben, "One more", OPEN)])).map(({ status }) => status).toSorted()).toEqual([200, 409])
  expect(await listed(ben)).toHaveLength(MAX_FILTERS)
  expect((await save(mira, "Not mine", OPEN)).status).toBe(200)
})

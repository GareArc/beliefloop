// The personal inbox over HTTP on the composed application and PostgreSQL, with real accounts and roles. SIMULATED: Google
// and every person, the model, and the Tickets, which this file writes without a judgment behind them.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { SQL } from "bun"
import { sql } from "drizzle-orm"
import { type AdmissionResult, AdmissionStatus, type BeliefRef, MutationStatus, OperationError, OperationErrorCode, type Timestamp } from "../../contracts"
import { SYNC_HISTORY } from "../../contracts/http"
import type { Notification, NotificationCounts, NotificationKind } from "../../contracts/http"
import { type Application, compose, type CompositionOptions, DEFAULT_SETTINGS } from "../../src/composition"
import { NOTIFICATIONS_POLL_MS } from "../../src/composition/background"
import { createIntakeStore } from "../../src/infrastructure/postgres/intake-store"
import { createInteractionStore } from "../../src/infrastructure/postgres/interaction-store"
import { auditEvents } from "../../src/infrastructure/postgres/schema/audit"
import { failureOccurrences } from "../../src/infrastructure/postgres/schema/failures"
import { notificationEvents, notifications } from "../../src/infrastructure/postgres/schema/notifications"
import { tags } from "../../src/infrastructure/postgres/schema/topics"
import { DeliveryState } from "../../src/modules/sources"
import { loadAuthSettings } from "../../src/shared/config"
import { type Clock, systemClock } from "../../src/shared/clock"
import { ControlledClock } from "../clock"
import { FakeGitHub, fromScenario } from "../github"
import { SIMULATED_IDENTITY } from "../identity"
import { extracted } from "../ingestion-harness"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { createFinding } from "./interaction-support"
import { encoderA } from "./memory-support"
import { startVendor } from "./operational-support"
import { DEPLOYMENT, errorOf, KEY, setUp, startGoogle, Visitor } from "./sign-in-support"
import { createEmptyDatabase, memoryUrlOf, SIGN_IN_ENVIRONMENT, spawnApp } from "./support"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

const google = startGoogle()
const vendor = startVendor()
afterAll(() => Promise.all([google.stop(), vendor.stop()]))

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let logged: { event: string; [field: string]: unknown }[] = []
let ends: (() => Promise<unknown>)[] = []
beforeEach(async () => {
  Object.assign(vendor, { calls: 0, status: 200, beliefs: [] })
  database = await createEmptyDatabase()
  logged = []
  ends = []
})
afterEach(async () => {
  await Promise.all(ends.map(end => end()))
  await database.drop()
})

// Another process on the same database. Its clock is ahead of the real one by `ahead` milliseconds.
type Process = Application & { advance(ms: number): void }
async function open({ ahead = 0, github = new FakeGitHub([]), ...options }: { ahead?: number; github?: FakeGitHub } & Partial<CompositionOptions> = {}): Promise<Process> {
  const clock: Clock = { now: () => new Date(Date.now() + ahead), after: systemClock.after }
  const app = await compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), settingsKey: KEY, host: "127.0.0.1", port: 0 },
    {
      log: (event, fields) => void logged.push({ event, ...fields }),
      clock,
      identity: { kind: "google", auth: loadAuthSettings(DEPLOYMENT), issuer: { url: google.issuer, allowHttp: true } },
      settings: { ...DEFAULT_SETTINGS, attempts: 1, databaseCloseMs: 1_000 },
      sourcesPolicy: { attempts: 1 },
      github,
      modelConfig: simulatedModels(vendor.url),
      encoder: encoderA(),
      ...options,
    },
  )
  ends.push(() => app.close())
  return Object.assign(app, { advance: (ms: number) => void (ahead += ms) })
}

type Person = Awaited<ReturnType<typeof enter>>
async function enter(visitor: Visitor) {
  const { id } = (await visitor.who())!
  const ask = async (method: string, path: string, body?: object, status = 200) => {
    const answer = await visitor.call(method, path, body)
    if (answer.status !== status) throw new Error(`${path}: ${JSON.stringify(answer)}`)
    return answer.body
  }
  return {
    id,
    ask,
    call: visitor.call.bind(visitor),
    list: (query = ""): Promise<{ items: Notification[]; total: number; asOf: Timestamp }> => ask("GET", `/api/me/notifications${query}`),
    counts: (): Promise<NotificationCounts> => ask("GET", "/api/me/notifications/counts"),
    markAll: (before: Timestamp): Promise<{ marked: number; counts: NotificationCounts }> => ask("PUT", "/api/me/notifications/read", { before }),
    prefer: (inApp: Partial<Record<NotificationKind, boolean>>) => ask("PATCH", "/api/me/notification-preferences", { inApp }),
  }
}
// Mira is the Admin. Ben and Eda are Members.
async function team(app: Application) {
  const mira = await setUp(app)
  const signIn = async (as: string) => {
    const visitor = new Visitor(app)
    await visitor.go("signIn", as)
    return enter(visitor)
  }
  return { mira: await enter(mira), ben: await signIn("ben"), eda: await signIn("heir") }
}

const TARGET: BeliefRef = { belief_id: "belief-rule" }
async function publish(app: Application, id: string, { delivery = "notify" as "notify" | "board", topics = [] as string[] } = {}) {
  const basis = { source_refs: [], premise_refs: [TARGET], reason: "It states a limit" }
  const content = { question: `Is ${id} intended?`, reason: "It differs", classification: "difference" as const, delivery, tags: topics, reads: [], approval: { runId: `review-${id}`, sequence: 0 } }
  const candidate = { operationId: `investigate-${id}`, output: { resultIndex: 0, outputIndex: 0 } }
  await createInteractionStore(app.database).publish({ id, candidate, proposer: { kind: "skeptic", id: "skeptic" }, target: TARGET, basis, publishedAt: app.clock.now().toISOString(), ...content }, [])
}
const addTopic = (app: Application, id: string, name: string) => app.database.db.insert(tags).values({ id, key: name.toLowerCase(), name, description: name, createdAt: app.clock.now().toISOString() })
// A role that an operator gave, as `audit_events` records it.
const recordRole = (app: Application, memberId: string, to: "admin" | "member") =>
  app.database.db.insert(auditEvents).values({ at: app.clock.now().toISOString(), memberId: null, actorKind: "operator", action: "member.role_changed", targetKind: "member", targetId: memberId, outcome: "applied", details: { from: to === "admin" ? "member" : "admin", to } })
const statedAt = (line: number, quote: string) => [extracted({ subject: "Mobile gateway", claim: quote, evidence: [{ lines: `L${line}`, quote }] })]
const summary = ({ kind, target }: Notification) => [kind, target.type, target.label]
const kindsOf = async (person: Person) => (await person.list()).items.map(({ kind }) => kind)
const count = async (app: Application) => [await app.database.db.$count(notificationEvents), await app.database.db.$count(notifications)]

test("each kind reaches whom it concerns with what it is about, and nobody else", async () => {
  const github = new FakeGitHub([fromScenario("webLimit")])
  const app = await open({ github })
  const { mira, ben, eda } = await team(app)
  await addTopic(app, "topic-limits", "Upload limits")
  for (const id of ["early-1", "early-2"]) await publish(app, id, { delivery: "board", topics: ["topic-limits"] })
  await eda.ask("PUT", "/api/topics/topic-limits/pin", { pinned: true })
  await app.notifications.deliver()
  // They were told of what came before the pin was read, which is the board Tickets above.
  await app.database.db.delete(notifications)

  // A priority Ticket, and one for the board with a pinned Topic.
  await publish(app, "ticket-1")
  await publish(app, "ticket-2", { delivery: "board", topics: ["topic-limits"] })
  // Ben names Eda and himself, Eda resolves, and the model makes a Belief of it.
  await ben.ask("POST", "/api/tickets/ticket-1/comments", { text: "Eda, did we want that?", mentions: [eda.id, ben.id] })
  vendor.beliefs = statedAt(11, "All clients accept 50 MB.")
  await eda.ask("POST", "/api/tickets/ticket-1/resolution", { conclusion: "All clients accept 50 MB." })
  expect(await app.interaction.processResolutions()).toMatchObject([{ admission: { status: "admitted" } }])
  // Mira resolves the other one, and the model answers nonsense that quotes something private.
  vendor.beliefs = [{ claim: "kestrel" }]
  await mira.ask("POST", "/api/tickets/ticket-2/resolution", { conclusion: "The mobile limit stays." })
  expect(await app.interaction.processResolutions()).toMatchObject([{ admission: { status: "failed" } }])
  // A document and a pull request that cannot be read.
  await mira.ask("POST", "/api/documents", { name: "rules.md", content: { text: "Limits are 20 MB.\n" } })
  await app.sources.addRepository("example/harbor")
  await app.sources.backfill("example/harbor")
  expect(await app.sources.drain()).toMatchObject({ failed: 2 })

  // Two Tickets, a comment, two resolutions, what came of both and two failed deliveries, each in its turn.
  expect(await app.notifications.deliver()).toBe(9)
  // The failures were told before Ben became an Admin.
  await mira.ask("PATCH", `/api/members/${ben.id}`, { role: "admin" })
  expect(await app.notifications.deliver()).toBe(1)
  const [one, two] = ["Is ticket-1 intended?", "Is ticket-2 intended?"]
  const inboxes = await Promise.all([mira, ben, eda].map(async person => (await person.list()).items.toReversed().map(summary)))
  const pullRequest = (await app.sources.pullRequests("example/harbor"))[0]!
  const [failed, others] = [inboxes[0]!.slice(2), inboxes[0]!.slice(0, 2)]
  expect(others).toEqual([["finding_published", "ticket", one], ["conclusion_failed", "ticket", two]])
  expect(failed.toSorted()).toEqual([["intake_failed", "document", "rules.md"], ["intake_failed", "pull_request", pullRequest.title]])
  expect(inboxes[1]).toEqual([["finding_published", "ticket", one], ["ticket_resolved", "ticket", one], ["role_changed", "member", "Ben Ruiz"]])
  expect(inboxes[2]).toEqual([["finding_published", "ticket", one], ["pinned_topic", "topic", "Upload limits"], ["mentioned", "ticket", one], ["conclusion_admitted", "belief", "Mobile gateway"]])

  // The whole of a few of them, and that each opens.
  const all = await Promise.all([mira, ben, eda].map(async person => (await person.list()).items))
  expect(all.flat().every(({ target, isRead }) => target.canOpen && !isRead)).toBe(true)
  const mention = all[2]!.find(({ kind }) => kind === "mentioned")!
  const { discussion } = (await eda.ask("GET", "/api/tickets/ticket-1")) as { discussion: { createdAt: Timestamp }[] }
  expect(mention).toEqual({ id: expect.any(String), kind: "mentioned", at: discussion[0]!.createdAt, actor: { kind: "human", id: ben.id }, excerpt: "Eda, did we want that?", target: { type: "ticket", ticketId: "ticket-1", label: one, canOpen: true }, isRead: false })
  const belief = all[2]!.find(({ kind }) => kind === "conclusion_admitted")!
  if (belief.target.type !== "belief") throw new Error("It names no Belief")
  expect(await eda.ask("GET", `/api/beliefs/${belief.target.belief.belief_id}`)).toMatchObject({ belief: { claim: "All clients accept 50 MB." } })
  expect(belief).toMatchObject({ actor: null, excerpt: "All clients accept 50 MB." })
  expect(all[1]![0]).toMatchObject({ actor: { kind: "human", id: mira.id }, excerpt: "The role is now Admin", target: { memberId: ben.id } })
  // No answer of the model stands in a failure.
  expect(all[0]!.filter(({ kind }) => kind.endsWith("failed")).map(({ excerpt }) => excerpt)).toEqual(Array(3).fill("The model gave no answer that could be used"))
  expect(JSON.stringify(await app.database.db.select().from(notifications))).not.toContain("kestrel")

  // The counts are those of the lists, kind by kind.
  for (const [index, person] of [mira, ben, eda].entries()) {
    const { unread, byKind } = await person.counts()
    expect(unread).toBe(all[index]!.length)
    for (const [kind, number] of Object.entries(byKind)) expect([kind, number, (await person.list(`?kind=${kind}`)).total]).toEqual([kind, ...Array(2).fill(all[index]!.filter(item => item.kind === kind).length)] as never)
  }
  // Again, there is nothing to tell.
  expect(await app.notifications.deliver()).toBe(0)
})

test("a kind that is off makes no notification from then on, and those that are there stay", async () => {
  const app = await open()
  const { ben, eda } = await team(app)
  await addTopic(app, "topic-limits", "Upload limits")
  await publish(app, "ticket-1", { topics: ["topic-limits"] })
  await publish(app, "ticket-2", { delivery: "board", topics: ["topic-limits"] })
  await app.notifications.deliver()
  expect(await kindsOf(ben)).toEqual(["finding_published"])

  const everything = { finding_published: true, pinned_topic: true, mentioned: true, ticket_resolved: true, conclusion_admitted: true, conclusion_failed: true, intake_failed: true, role_changed: true }
  expect(await ben.ask("GET", "/api/me/notification-preferences")).toEqual({ inApp: everything })
  expect(await ben.prefer({ finding_published: false })).toEqual({ inApp: { ...everything, finding_published: false } })
  expect(await ben.prefer({})).toEqual({ inApp: { ...everything, finding_published: false } })
  expect(await eda.ask("GET", "/api/me/notification-preferences")).toEqual({ inApp: everything })
  await publish(app, "ticket-3")
  await app.notifications.deliver()
  expect([await kindsOf(ben), await kindsOf(eda)]).toEqual([["finding_published"], ["finding_published", "finding_published"]])

  // On again, it does not bring back what was not told. A pinned Topic is another kind of the same Ticket.
  await ben.ask("PUT", "/api/topics/topic-limits/pin", { pinned: true })
  await publish(app, "ticket-4", { topics: ["topic-limits"] })
  await app.notifications.deliver()
  await ben.prefer({ finding_published: true, pinned_topic: false })
  await publish(app, "ticket-5", { topics: ["topic-limits"] })
  await app.notifications.deliver()
  expect((await ben.list()).items.map(summary)).toEqual([["finding_published", "ticket", "Is ticket-5 intended?"], ["pinned_topic", "topic", "Upload limits"], ["finding_published", "ticket", "Is ticket-1 intended?"]])
  // It outlasts a restart.
  expect((await (await open()).notifications.preferences(ben.id)).pinned_topic).toBe(false)
})

test("an inbox belongs to one member, also for an Admin, and reading it changes nothing else", async () => {
  const app = await open()
  const { mira, ben, eda } = await team(app)
  await publish(app, "ticket-1")
  await publish(app, "ticket-2")
  await ben.ask("POST", "/api/tickets/ticket-1/comments", { text: "Eda?", mentions: [eda.id] })
  await app.notifications.deliver()
  const others = await Promise.all([mira, ben].map(person => person.list()))
  const about = (await eda.list("?kind=mentioned")).items[0]!
  const everythingElse = async () => {
    const tables = ["ticket_receipts", "tickets", "ticket_turns", "ticket_resolutions", "belief_space", "commits", "trace_runs", "seeds", "dispatches", "tag_pins"]
    return Promise.all(tables.map(async table => [...(await app.database.db.execute(sql.raw(`select * from ${table}`)))]))
  }
  const before = await everythingElse()

  // A name for the member is no parameter, and the ID of somebody else's is not found, whoever asks.
  for (const person of [mira, ben]) {
    expect(errorOf(await person.call("PUT", `/api/me/notifications/${about.id}/read`, { read: true }))).toEqual([404, "not_found"])
    expect(errorOf(await person.call("GET", `/api/me/notifications?memberId=${eda.id}`))).toEqual([400, "invalid_input"])
  }
  expect((await eda.list("?kind=mentioned")).items).toEqual([about])

  const mark = (read: boolean) => eda.ask("PUT", `/api/me/notifications/${about.id}/read`, { read })
  for (let times = 0; times < 2; times++) expect(await mark(true)).toEqual({ ...about, isRead: true })
  expect(await eda.counts()).toMatchObject({ unread: 2, byKind: { mentioned: 0, finding_published: 2 } })
  expect([(await eda.list("?unread=true")).total, (await eda.list("?unread=false")).total, (await eda.list("?limit=1&offset=1")).items.length]).toEqual([2, 1, 1])
  expect(await mark(false)).toEqual(about)
  const { asOf } = await eda.list()
  expect(await eda.markAll(asOf)).toMatchObject({ marked: 3, counts: { unread: 0 } })
  expect(await eda.markAll(asOf)).toMatchObject({ marked: 0, counts: { unread: 0 } })
  expect(await Promise.all([mira, ben].map(person => person.list()))).toEqual(others)
  expect(await everythingElse()).toEqual(before)

  // And the other way round: a Ticket that was read leaves its notification as it is.
  await ben.ask("PUT", "/api/findings/read", { ticketIds: ["ticket-1"], read: true })
  expect((await ben.counts()).unread).toBe(2)
})

describe("the delivery", () => {
  test("tells each occurrence once, also with several workers in several processes and after a restart", async () => {
    const app = await open()
    const { mira, ben, eda } = await team(app)
    const others = [await open(), await open()]
    // More than one batch, which are read a hundred at a time.
    for (let index = 0; index < 130; index++) await publish(app, `ticket-${index}`)
    const told = await Promise.all([app, app, ...others, ...others].map(({ notifications }) => notifications.deliver()))
    // One that finds it told counts nothing.
    expect(told.reduce((sum, number) => sum + number)).toBe(130)
    expect(await count(app)).toEqual([130, 390])
    for (const person of [mira, ben, eda]) {
      const { items, total } = await person.list("?limit=200")
      expect([total, new Set(items.map(({ target }) => target.label)).size, new Set(items.map(({ id }) => id)).size]).toEqual([130, 130, 130])
    }
    const restarted = await open()
    expect(await restarted.notifications.deliver()).toBe(0)
    expect(await count(app)).toEqual([130, 390])
  })

  test("leaves nothing half told when its connection dies, and another process tells it", async () => {
    const app = await open()
    const { ben } = await team(app)
    await publish(app, "ticket-1")
    // Holds the delivery between the row of the event and the rows of the inboxes.
    const client = new SQL(database.url, { max: 2 })
    const holder = await client.reserve()
    await holder.unsafe("begin")
    await holder.unsafe("lock table notifications in exclusive mode")
    const interrupted = app.notifications.deliver().then(() => "told", error => error.code)
    const waiting = () => client.unsafe("select pid from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like 'insert into \"notifications\"%'")
    while ((await waiting()).length === 0) await Bun.sleep(10)
    await client.unsafe(`select pg_terminate_backend(${(await waiting())[0].pid})`)
    expect(await interrupted).toBe("unavailable")
    await holder.unsafe("rollback")
    holder.release()
    await client.close()
    expect(await count(app)).toEqual([0, 0])

    const next = await open()
    expect(await next.notifications.deliver()).toBe(1)
    expect(await app.notifications.deliver()).toBe(0)
    expect(await kindsOf(ben)).toEqual(["finding_published"])
  })

  test("goes past an occurrence that cannot be told, says so once and tries it again later", async () => {
    const app = await open()
    const { ben } = await team(app)
    // More broken ones than a batch holds, and all of them before the one that is not.
    for (let index = 0; index < 105; index++) await publish(app, `broken-${index}`)
    await publish(app, "whole")
    await app.database.db.execute(sql`update tickets set question = ' ' where id like 'broken-%'`)
    expect(await app.notifications.deliver()).toBe(1)
    expect((await ben.list()).items.map(summary)).toEqual([["finding_published", "ticket", "Is whole intended?"]])
    const complaints = () => logged.filter(({ event }) => event === "notification_not_delivered")
    expect([complaints().length, complaints()[0]]).toEqual([105, { event: "notification_not_delivered", occurrence: "ticket.published/broken-0", code: "defect" }])
    expect(await app.notifications.deliver()).toBe(0)

    await app.database.db.execute(sql`update tickets set question = 'Repaired?' where id = 'broken-7'`)
    expect(await app.notifications.deliver()).toBe(0)
    app.advance(6_000)
    expect(await app.notifications.deliver()).toBe(1)
    expect(complaints()).toHaveLength(105)
    expect((await ben.list()).items[0]!.target.label).toBe("Repaired?")
  })

  test("tells of a failure again only after a person asked for another try", async () => {
    const app = await open({ settings: { ...DEFAULT_SETTINGS, attempts: 3, retryDelayMs: 1_000 }, sourcesPolicy: { attempts: 3, retryDelayMs: 1_000 } })
    const { mira, ben } = await team(app)
    vendor.status = 500
    await mira.ask("POST", "/api/documents", { name: "rules.md", content: { text: "Limits are 20 MB.\n" } })
    await publish(app, "ticket-1", { delivery: "board" })
    await ben.ask("POST", "/api/tickets/ticket-1/resolution", { conclusion: "It stays." })
    const failures = async () => {
      await app.notifications.deliver()
      return [(await mira.list("?kind=intake_failed")).total, (await ben.list("?kind=conclusion_failed")).total]
    }
    const attempt = async (times: number) => {
      for (let time = 0; time < times; time++) {
        app.advance(10_000)
        await app.sources.drain()
        await app.interaction.processResolutions()
      }
    }
    // Two attempts on their own are no news. The last one is.
    await attempt(2)
    expect(await failures()).toEqual([0, 0])
    await attempt(1)
    expect([await failures(), await failures()]).toEqual([[1, 1], [1, 1]])

    await mira.ask("POST", "/api/documents/rules.md/versions/1/retry", {})
    await ben.ask("POST", "/api/tickets/ticket-1/resolution/retry", {})
    expect(await failures()).toEqual([1, 1])
    await attempt(2)
    expect(await failures()).toEqual([1, 1])
    await attempt(1)
    expect(await failures()).toEqual([2, 2])

    // The third time it succeeds, which is news of another kind.
    vendor.status = 200
    vendor.beliefs = statedAt(9, "It stays.")
    await ben.ask("POST", "/api/tickets/ticket-1/resolution/retry", {})
    await app.interaction.processResolutions()
    expect(await failures()).toEqual([2, 2])
    expect((await ben.counts()).byKind).toMatchObject({ conclusion_admitted: 1 })
  })

  test("a disabled member is told nothing, and a new one nothing from before the first sign-in", async () => {
    const app = await open()
    const mira = await enter(await setUp(app))
    await publish(app, "before")
    const ben = new Visitor(app)
    await ben.go("signIn", "ben")
    const { id } = (await ben.who())!
    await publish(app, "present")
    await app.notifications.deliver()
    const inbox = async () => (await app.notifications.list({ id, isAdmin: false }, { limit: 50, offset: 0 })).notices.map(({ target }) => target.label)
    expect(await inbox()).toEqual(["Is present intended?"])
    expect((await mira.list("?kind=finding_published")).total).toBe(2)
    await mira.ask("PATCH", `/api/members/${id}`, { isActive: false })
    await publish(app, "away")
    await app.notifications.deliver()
    await mira.ask("PATCH", `/api/members/${id}`, { isActive: true })
    await app.notifications.deliver()
    expect(await inbox()).toEqual(["Is present intended?"])
    // An operator at the command line is no Admin who gave a role.
    await recordRole(app, id, "admin")
    expect(await app.notifications.deliver()).toBe(0)
  })

  test("never tells of a question that waits for its review", async () => {
    const app = await open()
    const { ben } = await team(app)
    // Judged, reviewed and approved, with the traces of both runs, and not published.
    const finding = await createFinding(app.database)
    await finding.approve()
    expect(await app.database.db.execute(sql`select 1 from trace_runs`)).not.toHaveLength(0)
    expect(await app.notifications.deliver()).toBe(0)
    expect(await ben.counts()).toMatchObject({ unread: 0 })
  })
})

describe("a failure that nobody was told of yet", () => {
  const RETRIES = { settings: { ...DEFAULT_SETTINGS, attempts: 3, retryDelayMs: 1_000 }, sourcesPolicy: { attempts: 3, retryDelayMs: 1_000 } }
  const occurrences = (app: Application) => app.database.db.$count(failureOccurrences)
  const retryDocument = (person: Person) => person.ask("POST", "/api/documents/rules.md/versions/1/retry", {})
  const retryConclusion = (person: Person) => person.ask("POST", "/api/tickets/ticket-1/resolution/retry", {})
  // A document and a conclusion that wait to be read.
  async function begin(app: Application) {
    const { mira, ben, eda } = await team(app)
    await mira.ask("POST", "/api/documents", { name: "rules.md", content: { text: "Limits are 20 MB.\n" } })
    await publish(app, "ticket-1", { delivery: "board" })
    await ben.ask("POST", "/api/tickets/ticket-1/resolution", { conclusion: "It stays." })
    return { mira, ben, eda }
  }
  async function work(app: Application) {
    await app.sources.drain()
    await app.interaction.processResolutions()
  }

  test("is told once although a retry succeeded at once, by one of several workers that started afterwards", async () => {
    const app = await open()
    const { mira, ben, eda } = await begin(app)
    vendor.beliefs = [{ claim: "nonsense" }]
    await work(app)
    const failedAt = [
      ((await mira.ask("GET", "/api/documents/rules.md")) as any).versions[0].processing.settledAt,
      (await app.interaction.handoffs({ limit: 1 }))[0]!.settledAt,
    ]
    app.advance(60_000)

    await retryDocument(mira)
    vendor.beliefs = statedAt(1, "Limits are 20 MB.")
    expect(await app.sources.drain()).toMatchObject({ admitted: 1, failed: 0 })
    await retryConclusion(ben)
    vendor.beliefs = statedAt(9, "It stays.")
    expect(await app.interaction.processResolutions()).toMatchObject([{ admission: { status: "admitted" } }])
    expect(await count(app)).toEqual([0, 0])

    // Nothing of the process that saw the failures is left.
    const others = await Promise.all([open({ ahead: 60_000 }), open({ ahead: 60_000 })])
    const told = await Promise.all([...others, ...others].map(({ notifications }) => notifications.deliver()))
    // The Ticket, its resolution, the admission and both failures.
    expect(told.reduce((sum, number) => sum + number)).toBe(5)
    const [intake, conclusion] = [(await mira.list()).items, (await ben.list()).items]
    expect(intake.map(summary)).toEqual([["intake_failed", "document", "rules.md"]])
    expect(conclusion.map(summary).toSorted()).toEqual([["conclusion_admitted", "belief", "Mobile gateway"], ["conclusion_failed", "ticket", "Is ticket-1 intended?"]])
    const excerpt = "The model gave no answer that could be used"
    expect(intake[0]).toMatchObject({ at: failedAt[0], excerpt, target: { document: "rules.md", version: 1, canOpen: true } })
    expect(conclusion.find(({ kind }) => kind === "conclusion_failed")).toMatchObject({ at: failedAt[1], excerpt, target: { ticketId: "ticket-1", canOpen: true } })
    expect((await eda.list()).total).toBe(0)
    expect(await (await open()).notifications.deliver()).toBe(0)
  })

  test("is one of its own each time that it ends for good, and none while it is tried again on its own", async () => {
    const app = await open(RETRIES)
    const { mira, ben } = await begin(app)
    vendor.status = 500
    const attempt = async (times: number) => {
      for (let time = 0; time < times; time++) {
        app.advance(10_000)
        await work(app)
      }
    }
    await attempt(2)
    expect(await occurrences(app)).toBe(0)
    await attempt(1)
    expect(await occurrences(app)).toBe(2)
    await retryDocument(mira)
    await retryConclusion(ben)
    await attempt(2)
    expect(await occurrences(app)).toBe(2)
    await attempt(1)
    expect(await occurrences(app)).toBe(4)
    await retryDocument(mira)
    await retryConclusion(ben)

    await app.notifications.deliver()
    const failures = async () => [(await mira.list("?kind=intake_failed")).total, (await ben.list("?kind=conclusion_failed")).total]
    expect(await failures()).toEqual([2, 2])
    // Attempts that succeed after an outage leave none.
    await attempt(1)
    vendor.status = 200
    vendor.beliefs = []
    await attempt(1)
    await app.notifications.deliver()
    expect([await failures(), await occurrences(app)]).toEqual([[2, 2], 4])
  })

  test("is also one that no process lived to report, or that Lifecycle or a missing diff caused", async () => {
    const github = new FakeGitHub([fromScenario("webLimit")])
    github.fail = call => {
      if (call.startsWith("read")) throw new OperationError(OperationErrorCode.UnsupportedCapability, "The diff is larger than GitHub returns")
    }
    const app = await open({ github })
    const { mira, ben } = await begin(app)
    const [intake, interaction] = [createIntakeStore(app.database, SYNC_HISTORY), createInteractionStore(app.database)]
    // Each process dies with its claim. Only a later one finds that no attempt is left.
    const dead = () => ({ now: app.clock.now(), leaseEnd: app.clock.now() })
    await intake.claimDelivery(dead())
    for (let times = 0; times < 2; times++) await interaction.claim(dead())
    expect(await occurrences(app)).toBe(0)
    await app.sources.addRepository("example/harbor")
    await app.sources.backfill("example/harbor")
    await work(app)
    expect(vendor.calls).toBe(0)
    await retryConclusion(ben)
    const rejected: AdmissionResult = { status: AdmissionStatus.Rejected, rejection: { status: MutationStatus.Forbidden, reason: "No Provider" } }
    const handoff = (await interaction.claim(dead()))!
    await interaction.settle(handoff, { admission: rejected, settledAt: app.clock.now() })
    await retryConclusion(ben)

    await app.notifications.deliver()
    const excerpts = async (person: Person, kind: string) => (await person.list(`?kind=${kind}`)).items.map(({ excerpt }) => excerpt).toSorted()
    expect(await excerpts(mira, "intake_failed")).toEqual(["Every attempt stopped without a result", "The diff is larger than GitHub returns"])
    expect(await excerpts(ben, "conclusion_failed")).toEqual(["Lifecycle rejected the admission: forbidden", "No attempt is left, and the last one stopped without a result"])
  })

  test("is recorded by the owner of the claim alone, together with the end of the work or not at all", async () => {
    const app = await open()
    const { mira, ben } = await begin(app)
    const [intake, interaction] = [createIntakeStore(app.database, SYNC_HISTORY), createInteractionStore(app.database)]
    const now = app.clock.now()
    const failure = { code: OperationErrorCode.Refused, message: "Refused", retryable: false }
    const failDelivery = (owner: { id: string; claim: string }) => intake.settleDelivery(owner, { state: DeliveryState.Failed, failure }, now)
    const failHandoff = (owner: Parameters<typeof interaction.settle>[0]) => interaction.settle(owner, { admission: { status: AdmissionStatus.Failed, failure }, settledAt: now })
    const claims = async () => [(await intake.claimDelivery({ now, leaseEnd: now }))!, (await interaction.claim({ now, leaseEnd: now }))!] as const

    const stale = await claims()
    const present = await claims()
    expect([await failDelivery(stale[0]), await failHandoff(stale[1]), await occurrences(app)]).toEqual([false, false, 0])

    await app.database.db.execute(sql`alter table failure_occurrences rename to away`)
    await expect(failDelivery(present[0])).rejects.toThrow()
    await expect(failHandoff(present[1])).rejects.toThrow()
    await app.database.db.execute(sql`alter table away rename to failure_occurrences`)
    // Neither ended, so the claims still hold.
    expect([await failDelivery(present[0]), await failHandoff(present[1]), await occurrences(app)]).toEqual([true, true, 2])
    expect([await failDelivery(present[0]), await failHandoff(present[1]), await occurrences(app)]).toEqual([false, false, 2])

    // Two failures of the same millisecond are still two.
    await intake.retryDelivery(present[0].id, now)
    await interaction.restart("ticket-1", now)
    const again = await claims()
    expect([await failDelivery(again[0]), await failHandoff(again[1])]).toEqual([true, true])
    await app.notifications.deliver()
    expect([(await mira.list("?kind=intake_failed")).total, (await ben.list("?kind=conclusion_failed")).total]).toEqual([2, 2])
  })
})

describe("marking everything as read", () => {
  test("leaves what came after the list, also if it was being made then or by a process whose clock is behind", async () => {
    const app = await open()
    const { ben } = await team(app)
    // Nothing is there, so nothing that comes can be meant.
    const empty = await ben.list()
    expect(empty).toMatchObject({ items: [], total: 0 })
    await publish(app, "ticket-1")
    await app.notifications.deliver()
    expect(await ben.markAll(empty.asOf)).toMatchObject({ marked: 0, counts: { unread: 1 } })

    // A delivery has its time already and is not committed while Ben reads the list.
    await publish(app, "ticket-2")
    const client = new SQL(database.url, { max: 2 })
    const holder = await client.reserve()
    await holder.unsafe("begin")
    await holder.unsafe("lock table notifications in exclusive mode")
    const delivery = app.notifications.deliver()
    while ((await client.unsafe("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like 'insert into \"notifications\"%'")).length === 0) await Bun.sleep(10)
    await Bun.sleep(20)
    const seen = await ben.list()
    expect(seen.items.map(({ target }) => target.label)).toEqual(["Is ticket-1 intended?"])
    await holder.unsafe("rollback")
    holder.release()
    await client.close()
    expect(await delivery).toBe(1)
    // It was made before Ben asked and shows only now. A time of the clock would have marked it unseen.
    const [late] = (await app.database.db.select().from(notifications).where(sql`person_id = ${ben.id}`)).toSorted((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    expect(late!.createdAt >= seen.asOf).toBe(true)
    expect(await ben.markAll(seen.asOf)).toMatchObject({ marked: 1, counts: { unread: 1, byKind: { finding_published: 1 } } })
    expect((await ben.list("?unread=true")).items.map(({ target }) => target.label)).toEqual(["Is ticket-2 intended?"])

    // A process an hour behind tells of the next one, and it still stands after the list.
    const both = await ben.list()
    const behind = await open({ ahead: -60 * 60_000 })
    await publish(app, "ticket-3")
    expect(await behind.notifications.deliver()).toBe(1)
    expect(await ben.markAll(both.asOf)).toMatchObject({ marked: 1, counts: { unread: 1 } })
    expect((await ben.list("?unread=true")).items.map(({ target }) => target.label)).toEqual(["Is ticket-3 intended?"])
  })

  test("takes the moment of the list also from a server whose clock is behind, and refuses the future", async () => {
    const app = await open()
    const { ben } = await team(app)
    const early = await open({ ahead: 60 * 60_000 })
    await publish(app, "ticket-1")
    await early.notifications.deliver()
    const { asOf } = await ben.list()
    expect(asOf > app.clock.now().toISOString()).toBe(true)
    const later = new Date(Date.parse(asOf) + 1).toISOString()
    expect(errorOf(await ben.call("PUT", "/api/me/notifications/read", { before: later }))).toEqual([400, "invalid_input"])
    expect(await ben.markAll(asOf)).toMatchObject({ marked: 1, counts: { unread: 0 } })
  })
})

describe("what may be opened now", () => {
  test("what only an Admin may see is gone for one who is none any more, by every way, and back with the role", async () => {
    const app = await open()
    const { mira, ben } = await team(app)
    await mira.ask("PATCH", `/api/members/${ben.id}`, { role: "admin" })
    vendor.beliefs = [{ claim: "nonsense" }]
    await mira.ask("POST", "/api/documents", { name: "rules.md", content: { text: "Limits are 20 MB.\n" } })
    await app.sources.drain()
    await publish(app, "ticket-1")
    await app.notifications.deliver()
    const intake = (await ben.list("?kind=intake_failed")).items[0]!
    expect(summary(intake)).toEqual(["intake_failed", "document", "rules.md"])
    const { total } = await ben.list()

    await mira.ask("PATCH", `/api/members/${ben.id}`, { role: "member" })
    const inbox = await ben.list()
    expect(inbox.total).toBe(total - 1)
    expect(JSON.stringify(inbox)).not.toContain("rules.md")
    expect((await ben.list("?kind=intake_failed")).total).toBe(0)
    expect((await ben.counts()).byKind.intake_failed).toBe(0)
    expect(errorOf(await ben.call("PUT", `/api/me/notifications/${intake.id}/read`, { read: true }))).toEqual([404, "not_found"])
    expect((await ben.markAll(inbox.asOf)).marked).toBe(inbox.total)

    // Nobody marked it, because nobody could see it.
    await mira.ask("PATCH", `/api/members/${ben.id}`, { role: "admin" })
    expect((await ben.list("?unread=true&kind=intake_failed")).items).toEqual([intake])
  })

  test("a target that is not there any more keeps its label, without a link and without its words", async () => {
    const app = await open()
    const { ben } = await team(app)
    await addTopic(app, "topic-limits", "Upload limits")
    for (const id of ["ticket-1", "ticket-2"]) await publish(app, id, { delivery: "board", topics: ["topic-limits"] })
    await ben.ask("PUT", "/api/topics/topic-limits/pin", { pinned: true })
    await publish(app, "ticket-3", { delivery: "board", topics: ["topic-limits"] })
    await app.notifications.deliver()
    const [topic] = (await ben.list("?kind=pinned_topic&limit=1")).items
    expect(topic).toMatchObject({ excerpt: "Is ticket-3 intended?", target: { label: "Upload limits", canOpen: true } })
    // Another process, in which a Topic needs more findings to be public.
    const strict = await open({ settings: { ...DEFAULT_SETTINGS, topicActiveAt: 4 } })
    const { notices } = await strict.notifications.list({ id: ben.id, isAdmin: false }, { limit: 1, offset: 0 })
    expect(notices).toMatchObject([{ canOpen: false, excerpt: null, target: { label: "Upload limits" } }])
  })
})

test("the preset members of a demonstration have an inbox too", async () => {
  const app = await open({ identity: SIMULATED_IDENTITY })
  const get = async (member: string, path = "/api/me/notifications") => (await app.api.request(path, { headers: { "X-Member-Id": member } })).json() as any
  await publish(app, "ticket-1")
  await app.interaction.comment("ticket-1", { personId: "robin", text: "Alex?", mentions: ["alex"] })
  await app.notifications.deliver()
  const kinds = async (member: string) => (await get(member)).items.map(({ kind }: Notification) => kind)
  expect(await Promise.all(["alex", "robin", "sam"].map(kinds))).toEqual([["mentioned", "finding_published"], ["finding_published"], ["finding_published"]])
})

test("the worker looks again after a while, outlasts an outage and stops", async () => {
  const clock = new ControlledClock(Date.parse("2026-12-20T09:00:00.000Z"))
  const app = await open({ identity: SIMULATED_IDENTITY, clock })
  const unread = async () => (await app.notifications.count({ id: "robin", isAdmin: false })).unread
  const until = async (number: number) => {
    while ((await unread()) !== number) await Bun.sleep(10)
  }
  await publish(app, "ticket-1")
  app.deliveries.start()
  await until(1)
  await app.database.db.execute(sql`alter table notification_events rename to away`)
  for (let times = 0; times < 2; times++) {
    clock.advance(NOTIFICATIONS_POLL_MS)
    await Bun.sleep(50)
  }
  expect(logged.filter(({ event }) => event === "notifications_not_delivered")).toHaveLength(1)
  await app.database.db.execute(sql`alter table away rename to notification_events`)
  await publish(app, "ticket-2")
  clock.advance(NOTIFICATIONS_POLL_MS)
  await until(2)
  await app.deliveries.stop()
  await publish(app, "ticket-3")
  clock.advance(10 * NOTIFICATIONS_POLL_MS)
  await Bun.sleep(50)
  expect(await unread()).toBe(2)
})

test("a server that is killed and started again has told everything once", async () => {
  const app = await open()
  const { ben } = await team(app)
  const environment = { DATABASE_URL: database.url, ...SIGN_IN_ENVIRONMENT, SETTINGS_ENCRYPTION_KEY: KEY, BACKGROUND_WORK: "off" }
  for (let index = 0; index < 60; index++) await publish(app, `first-${index}`)
  const first = spawnApp(environment)
  while ((await count(app))[0]! < 5) await Bun.sleep(5)
  await first.exit("SIGKILL")
  for (let index = 0; index < 5; index++) await publish(app, `second-${index}`)
  const second = spawnApp(environment)
  while ((await count(app))[0]! < 65) await Bun.sleep(20)
  await second.waitUntilListening()
  expect((await second.exit("SIGTERM")).code).toBe(0)
  const { items, total } = await ben.list("?limit=200")
  expect([total, new Set(items.map(({ target }) => target.label)).size]).toEqual([65, 65])
  expect(await count(app)).toEqual([65, 195])
})

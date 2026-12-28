// The workspace operations over HTTP, as a client calls them. The HTTP layer, the workspace service, M6, the Human
// Provider, Lifecycle and PostgreSQL are real. A person wrote the findings and the Tags, and the model is SIMULATED.
import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import type { z } from "zod"
import { eq } from "drizzle-orm"
import { ActorKind, type BeliefRef, OperationError, OperationErrorCode } from "../../contracts"
import { type FindingCounts, type FindingSummary, SIMULATED_MEMBER_HEADER, type TicketDetail, WORKSPACE_OPERATIONS } from "../../contracts/http"
import { CONCLUSIONS, DISCUSSION } from "../../evals/development/scenario"
import { createFindingViews, type TopicNames } from "../../src/application/findings"
import { createWorkspaceHandlers, type WorkspacePorts } from "../../src/application/workspace"
import { createApi } from "../../src/http/api"
import { type Database, openDatabase } from "../../src/infrastructure/postgres/database"
import { createInteractionStore } from "../../src/infrastructure/postgres/interaction-store"
import { tickets } from "../../src/infrastructure/postgres/schema/interaction"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { createInteraction, type InteractionPorts } from "../../src/modules/interaction"
import { ControlledClock } from "../clock"
import { ScriptedModel, type ScriptedStep } from "../doubles/model"
import { answer, ingestionHarness } from "../ingestion-harness"
import { contentsOf, createStoredCore } from "./canonical"
import { createFinding, emptyEverything, NOTIFIED, ON_THE_BOARD, publishedBy, TWO_DEFAULTS } from "./interaction-support"
import { createMigratedDatabase } from "./support"
import { directory, people, simulatedApi } from "../identity"

setDefaultTimeout(30_000)

const RETRY_MS = 5_000

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
// Another process: a pool of its own.
let other: Database
beforeAll(async () => {
  migrated = await createMigratedDatabase()
  other = openDatabase(migrated.url)
})
afterAll(async () => {
  await other.close()
  await migrated.drop()
})
beforeEach(() => emptyEverything(migrated.database))

// SIMULATED. `limits` and `scanner` are active, and `pending` exists without being public.
const ACTIVE = [
  { id: "limits", name: "Upload limits" },
  { id: "scanner", name: "Virus scanner" },
]
const topics: TopicNames = {
  activeOf: async tagIds => ACTIVE.filter(({ id }) => tagIds.includes(id)),
  activeIds: async () => ACTIVE.map(({ id }) => id),
}

type SetUp = { database?: Database; clock?: ControlledClock; steps?: ScriptedStep[]; session?: WorkspacePorts["session"]; ports?: Partial<InteractionPorts> }
function serve({ database = migrated.database, clock = new ControlledClock(), steps = [], session = { mode: "live", note: null }, ports }: SetUp = {}) {
  const core = createStoredCore(database)
  const { ingestion } = ingestionHarness({ lifecycle: core, gateway: new ScriptedModel(steps), store: createPostgresTraceStore(database) })
  let tags: string[] = []
  const interaction = createInteraction({
    store: createInteractionStore(database),
    beliefs: core,
    deliver: ingestion.human.deliver,
    tagsOf: async () => tags,
    clock,
    attempts: 2,
    retryDelayMs: RETRY_MS,
    leaseMs: 60_000,
    ...ports,
  })
  const logged: string[] = []
  const api = createApi(WORKSPACE_OPERATIONS, createWorkspaceHandlers({ workspace: async () => directory.workspace, people, interaction, topics, canonical: core, clock, session, authentication: "simulated", welcome: async () => ({ setupCompletedAt: null, onboardedAt: null }) }), {
    log: event => logged.push(event),
    ...simulatedApi(),
  })

  async function send(method: string, path: string, { as, body }: { as?: string; body?: unknown } = {}) {
    const response = await api.request(path, {
      method,
      headers: { ...(as !== undefined && { [SIMULATED_MEMBER_HEADER]: as }), ...(method !== "GET" && { "Content-Type": "application/json" }) },
      ...(method !== "GET" && { body: JSON.stringify(body ?? {}) }),
    })
    return { status: response.status, body: (await response.json()) as any }
  }
  const ok = async <T>(sent: ReturnType<typeof send>): Promise<T> => {
    const { status, body } = await sent
    if (status !== 200) throw new Error(`${status}: ${JSON.stringify(body)}`)
    return body
  }
  const get = <T>(path: string, as?: string) => ok<T>(send("GET", path, { as }))
  return {
    interaction,
    clock,
    logged,
    send,
    get,
    list: (query = "", as?: string) => get<{ items: FindingSummary[]; total: number; limit: number; offset: number }>(`/api/findings${query}`, as),
    counts: (query = "", as?: string) => get<FindingCounts>(`/api/findings/counts${query}`, as),
    ticket: (id: string, as?: string) => get<TicketDetail>(`/api/tickets/${id}`, as),
    read: (ticketIds: string[], as: string, read = true) => ok<{ marked: string[] }>(send("PUT", "/api/findings/read", { as, body: { ticketIds, read } })),
    comment: (id: string, as: string, body: z.input<(typeof WORKSPACE_OPERATIONS)["addComment"]["body"]>) => send("POST", `/api/tickets/${id}/comments`, { as, body }),
    resolve: (id: string, as: string, conclusion: string = CONCLUSIONS.scoped.text) => send("POST", `/api/tickets/${id}/resolution`, { as, body: { conclusion } }),
    retry: (id: string, as: string) => send("POST", `/api/tickets/${id}/resolution/retry`, { as }),
    async publish(finding: Awaited<ReturnType<typeof createFinding>>, output = NOTIFIED, tagIds: string[] = []) {
      tags = tagIds
      return publishedBy(interaction, await finding.approve(output))
    },
  }
}
type Server = ReturnType<typeof serve>

const errorOf = ({ status, body }: { status: number; body: any }) => [status, body.error?.code]
const idsOf = (page: { items: FindingSummary[] }) => page.items.map(({ id }) => id)

test("the session names the member that the header selects, and says what a process is that is no ordinary live one", async () => {
  const { get, send } = serve()
  expect(await get<object>("/api/session")).toMatchObject({ mode: "live", modeNote: null, member: { id: "alex" }, workspace: { id: "default" }, serverTime: "2026-01-01T00:00:00.000Z" })
  expect(await get<object>("/api/session", "robin")).toMatchObject({ member: { id: "robin", groupIds: ["engineering"] } })
  expect(errorOf(await send("GET", "/api/session", { as: "nobody" }))).toEqual([400, "invalid_input"])
  const replaying = serve({ session: { mode: "replay", note: "Recorded on 24 December at a1b2c3d" } })
  expect(await replaying.get<object>("/api/session")).toMatchObject({ mode: "replay", modeNote: "Recorded on 24 December at a1b2c3d" })
})

describe("findings", () => {
  test("show what was published and nothing of a candidate that was not", async () => {
    const finding = await createFinding(migrated.database)
    const server = serve()
    // The same judgment also asked about the scanner. Nobody approved that question.
    const { id } = await server.publish(finding, NOTIFIED, ["pending", "limits"])
    expect(await server.list()).toEqual({
      items: [
        {
          id,
          displayId: expect.stringMatching(/^F-[0-9A-Z]{5}$/),
          question: "Is the higher limit of the web editor intended?",
          classification: "difference",
          delivery: "notify",
          proposer: { kind: "investigator", id: expect.any(String) },
          publishedAt: "2026-01-01T00:00:00.000Z",
          topics: [{ id: "limits", name: "Upload limits" }],
          isRead: false,
          status: "open",
          resolvedAt: null,
          processing: null,
          commentCount: 0,
        },
      ],
      total: 1,
      limit: 50,
      offset: 0,
    })
    expect(await server.counts()).toEqual({ total: 1, unread: 1, priority: 1, priorityUnread: 1, open: 1, resolved: 0, difference: 1, openQuestion: 0 })
    expect(await server.list("?text=scanner")).toMatchObject({ items: [], total: 0 })
    const everything = JSON.stringify([await server.list(), await server.ticket(id)])
    for (const hidden of ["scanner", "pending", "outputIndex"]) expect(everything).not.toContain(hidden)
  })

  test("are read by one person at a time, in a batch, and reading changes nothing else", async () => {
    const finding = await createFinding(migrated.database)
    const server = serve()
    const [first, second] = [await server.publish(finding), await server.publish(finding, ON_THE_BOARD)]
    const cognition = await contentsOf(migrated.database)
    await server.ticket(first.id, "alex")
    expect(await server.counts("", "alex")).toMatchObject({ unread: 2, priorityUnread: 1 })

    expect((await server.read([first.id, second.id, "ticket-unknown", first.id], "alex")).marked.sort()).toEqual([first.id, second.id].sort())
    expect(await server.counts("", "alex")).toMatchObject({ unread: 0, priorityUnread: 0 })
    expect(await server.counts("", "robin")).toMatchObject({ unread: 2, priorityUnread: 1 })
    expect([(await server.ticket(first.id, "alex")).finding.isRead, (await server.ticket(first.id, "robin")).finding.isRead]).toEqual([true, false])
    await server.read([second.id], "alex", false)
    expect(idsOf(await server.list("?unread=true", "alex"))).toEqual([second.id])

    expect((await server.ticket(first.id)).discussion).toEqual([])
    expect(await contentsOf(migrated.database)).toEqual(cognition)
  })

  test("give the same answer in pages, totals and counts under every pair of filters", async () => {
    const server = serve()
    const published: string[] = []
    // Four pairs, one second apart. The two of a pair have the same time, so only the ID can order them.
    for (const [index, tags] of [["limits"], ["scanner", "limits"], ["pending"], []].entries()) {
      const finding = await createFinding(migrated.database, `investigate-${index}`)
      for (const output of [NOTIFIED, ON_THE_BOARD]) published.push((await server.publish(finding, output, tags)).id)
      server.clock.advance(1_000)
    }
    await server.comment(published[0]!, "robin", { text: "I raised it", mentions: ["sam"] })
    await server.comment(published[3]!, "sam", { text: "Not by me" })
    await server.resolve(published[4]!, "sam", "It stays as it is")
    await server.resolve(published[3]!, "alex", "It stays as it is")
    await server.read([published[1]!, published[4]!, published[6]!], "alex")

    // What each filter means, computed from the details of every Ticket.
    const details = await Promise.all(published.map(id => server.ticket(id, "alex")))
    const involves = ({ discussion, resolution }: TicketDetail, id: string) =>
      resolution?.resolver.id === id || discussion.some(({ speaker, mentions = [] }) => [speaker, ...mentions].some(person => person.id === id))
    const FILTERS: [string, (detail: TicketDetail) => boolean][] = [
      ["delivery=notify", ({ finding }) => finding.delivery === "notify"],
      ["delivery=board", ({ finding }) => finding.delivery === "board"],
      ["classification=open_question", ({ finding }) => finding.classification === "open_question"],
      ["status=open", ({ finding }) => finding.status === "open"],
      ["status=resolved", ({ finding }) => finding.status === "resolved"],
      ["proposer=investigator", ({ finding }) => finding.proposer.kind === "investigator"],
      ["proposer=skeptic", ({ finding }) => finding.proposer.kind === "skeptic"],
      ["processing=pending", ({ finding }) => finding.processing === "pending"],
      ["processing=admitted", ({ finding }) => finding.processing === "admitted"],
      ["processing=empty", ({ finding }) => finding.processing === "empty"],
      ["processing=failed", ({ finding }) => finding.processing === "failed"],
      ["unread=true", ({ finding }) => !finding.isRead],
      ["unread=false", ({ finding }) => finding.isRead],
      ["topic=limits", ({ finding }) => finding.topics.some(({ id }) => id === "limits")],
      ["topic=pending", () => false],
      ["topic=unknown", () => false],
      ["untagged=true", ({ finding }) => finding.topics.length === 0],
      ["untagged=false", ({ finding }) => finding.topics.length > 0],
      ["participant=sam", detail => involves(detail, "sam")],
      ["participant=jo", () => false],
      ["text=SCANNER%20load", ({ finding }) => finding.question.includes("scanner")],
      ["from=2026-01-01T00:00:01.000Z", ({ finding }) => finding.publishedAt >= "2026-01-01T00:00:01.000Z"],
      ["to=2026-01-01T00:00:02.000Z", ({ finding }) => finding.publishedAt < "2026-01-01T00:00:02.000Z"],
    ]
    const nameOf = (filter: string) => filter.split("=")[0]
    let found = 0
    for (const [index, [one, isOne]] of FILTERS.entries()) {
      for (const [two, isTwo] of FILTERS.slice(index)) {
        if (one !== two && nameOf(one) === nameOf(two)) continue
        const query = one === two ? `?${one}` : `?${one}&${two}`
        const expected = details.filter(detail => isOne(detail) && isTwo(detail)).map(({ finding }) => finding)
        const pages = []
        for (let offset = 0; offset === 0 || offset < expected.length; offset += 3) {
          pages.push(await server.list(`${query}&limit=3&offset=${offset}`, "alex"))
        }
        const listed = pages.flatMap(({ items }) => items)
        expect([query, idsOf({ items: listed }).sort()]).toEqual([query, idsOf({ items: expected }).sort()])
        const times = listed.map(({ publishedAt }) => publishedAt)
        expect(times).toEqual(times.toSorted().reverse())
        expect([query, ...new Set(pages.map(({ total }) => total))]).toEqual([query, expected.length])
        const where = (matches: (finding: FindingSummary) => boolean) => expected.filter(matches).length
        expect([query, await server.counts(query, "alex")]).toEqual([
          query,
          {
            total: expected.length,
            unread: where(({ isRead }) => !isRead),
            priority: where(({ delivery }) => delivery === "notify"),
            priorityUnread: where(({ delivery, isRead }) => delivery === "notify" && !isRead),
            open: where(({ status }) => status === "open"),
            resolved: where(({ status }) => status === "resolved"),
            difference: where(({ classification }) => classification === "difference"),
            openQuestion: where(({ classification }) => classification === "open_question"),
          },
        ])
        found += expected.length
      }
    }
    expect(found).toBeGreaterThan(100)

    expect(idsOf(await server.list("?sort=oldest"))).toEqual(idsOf(await server.list()).reverse())
    // Past the last page, the total still counts everything.
    expect(await server.list("?offset=50")).toMatchObject({ items: [], total: 8 })
    expect(errorOf(await server.send("GET", "/api/findings?participant=nobody"))).toEqual([400, "invalid_input"])
    expect(errorOf(await server.send("GET", "/api/findings/counts?unread=maybe"))).toEqual([400, "invalid_input"])
  })

  test("are found by who asked and by what became of the conclusion, and stand in the order of their resolution", async () => {
    const server = serve({ steps: [answer(...TWO_DEFAULTS), answer(), { error: OperationErrorCode.Refused }] })
    const published: string[] = []
    for (let index = 0; index < 5; index++) published.push((await server.publish(await createFinding(migrated.database, `investigate-${index}`))).id)
    const [admitted, empty, failed, pending, open] = published as [string, string, string, string, string]
    // SIMULATED: the Skeptic asked one of them.
    await migrated.database.db.update(tickets).set({ proposerKind: ActorKind.Skeptic, proposerId: "skeptic" }).where(eq(tickets.id, empty))
    // The scripted answer quotes a line behind this discussion.
    for (const { text } of DISCUSSION) await server.comment(admitted, "robin", { text })
    for (const [id, isRead] of [[admitted, true], [empty, true], [failed, true], [pending, false]] as const) {
      await server.resolve(id, "robin")
      if (isRead) await server.interaction.processResolutions()
      server.clock.advance(1_000)
    }

    const expected = { admitted: [admitted], empty: [empty], failed: [failed], pending: [pending] }
    for (const [state, ids] of Object.entries(expected)) {
      const query = `?processing=${state}`
      expect([state, idsOf(await server.list(query))]).toEqual([state, ids])
      expect(await server.counts(query)).toMatchObject({ total: 1, resolved: 1, open: 0 })
      expect(await server.counts(`${query}&status=open`)).toMatchObject({ total: 0 })
    }
    expect(idsOf(await server.list("?proposer=skeptic"))).toEqual([empty])
    expect(await server.counts("?proposer=skeptic&processing=empty")).toMatchObject({ total: 1 })
    expect((await server.counts("?proposer=investigator")).total).toBe(4)
    expect(errorOf(await server.send("GET", "/api/findings?proposer=human"))).toEqual([400, "invalid_input"])

    const pages = [await server.list("?sort=last_resolved&limit=3"), await server.list("?sort=last_resolved&limit=3&offset=3")]
    expect(pages.flatMap(idsOf)).toEqual([pending, failed, empty, admitted, open])
    expect(pages.map(({ total }) => total)).toEqual([5, 5])
  })

  test("lose no row between pages while another one is published", async () => {
    const server = serve()
    const [earlier, later] = [await createFinding(migrated.database, "investigate-1"), await createFinding(migrated.database, "investigate-2")]
    const before: string[] = []
    for (const output of [NOTIFIED, ON_THE_BOARD]) {
      before.push((await server.publish(earlier, output)).id)
      server.clock.advance(1_000)
    }
    const first = await server.list("?limit=1")
    const added = await server.publish(later)
    const rest = [await server.list("?limit=1&offset=1"), await server.list("?limit=1&offset=2")]
    expect([first, ...rest].map(({ total }) => total)).toEqual([2, 3, 3])
    expect([...new Set([first, ...rest].flatMap(idsOf))].sort()).toEqual(before.sort())
    expect(idsOf(await server.list("?limit=1"))).toEqual([added.id])
  })

  test("are shown to every other service in the same form", async () => {
    const finding = await createFinding(migrated.database)
    const server = serve()
    const [first, second] = [await server.publish(finding, NOTIFIED, ["limits"]), await server.publish(finding, ON_THE_BOARD)]
    await server.read([first.id], "robin")
    const views = createFindingViews({ interaction: server.interaction, topics })
    const [shownFirst, shownSecond] = [(await server.ticket(first.id, "robin")).finding, (await server.ticket(second.id, "robin")).finding]
    expect(await views.summaries([second.id, "ticket-unknown", first.id, second.id], "robin")).toEqual([shownSecond, shownFirst])
    expect(await views.summaries([], "robin")).toEqual([])
    const { limit, inferred, importing } = finding.beliefs
    expect((await views.citing({ beliefs: [limit] }, "robin")).map(({ id }) => id).sort()).toEqual([first.id, second.id].sort())
    expect(await views.citing({ beliefs: [inferred] }, "robin")).toEqual([shownFirst])
    // Only the reviewer read it.
    expect(await views.citing({ beliefs: [importing], sourceIds: ["S-unknown"] }, "robin")).toEqual([])
    expect(await views.search("limit EDITOR", "robin", 5)).toEqual({ items: [shownFirst], total: 1 })
  })
})

describe("a Ticket", () => {
  test("shows each citation with its role, its source and what became of it", async () => {
    const finding = await createFinding(migrated.database)
    const server = serve()
    const { id } = await server.publish(finding)
    const { limit, change, inferred, importing } = finding.beliefs
    const commented = await server.comment(id, "robin", { text: "@Alex Chen, see the bulk import", mentions: ["alex", "alex"], references: [importing, limit] })
    expect(commented.status).toBe(200)
    const detail = commented.body as TicketDetail
    expect(detail).toMatchObject({
      reason: "The upload rules say 20 MB",
      judgment: { operationId: "investigate-1" },
      target: inferred,
      resolution: null,
      canComment: true,
      finding: { commentCount: 1, status: "open" },
      discussion: [{ speaker: { kind: "human", id: "robin" }, mentions: [{ kind: "human", id: "alex" }], references: [importing, limit] }],
    })
    const citationOf = ({ cited }: TicketDetail, ref: BeliefRef) => cited.find(entry => entry.ref.belief_id === ref.belief_id)
    expect(citationOf(detail, inferred)).toMatchObject({ roles: ["target"], isActive: true, sources: [] })
    expect(citationOf(detail, limit)).toMatchObject({ roles: ["premise", "discussion"], isActive: true })
    expect(citationOf(detail, change)).toMatchObject({ roles: ["premise"], sources: [{ ref: { source_id: "S-investigate-1-change" }, location: expect.any(String) }] })
    expect(citationOf(detail, importing)).toMatchObject({ roles: ["discussion"] })

    await finding.retire(limit, importing)
    const later = await server.ticket(id)
    expect(later.premises).toEqual(detail.premises)
    expect(citationOf(later, limit)).toMatchObject({
      ref: limit,
      isActive: false,
      roles: ["premise", "discussion"],
      belief: { id: limit.belief_id, state: "retired", retirement: { reason: "The rule was replaced", replaced_by: importing } },
      sources: citationOf(detail, limit)!.sources,
    })
  })

  test("refuses who and what does not exist, and takes the speaker from the header alone", async () => {
    const finding = await createFinding(migrated.database)
    const server = serve()
    const { id } = await server.publish(finding)
    const comment = (body: object, as = "robin") => server.comment(id, as, { text: "Hello", ...body })
    expect(errorOf(await comment({ mentions: ["nobody"] }))).toEqual([400, "invalid_input"])
    expect(errorOf(await comment({}, "nobody"))).toEqual([400, "invalid_input"])
    expect(errorOf(await comment({ references: [{ belief_id: "belief-unknown" }] }))).toEqual([400, "invalid_input"])
    expect(errorOf(await comment({ references: [{ ...finding.beliefs.limit, version: 2 }] }))).toEqual([400, "invalid_input"])
    expect(errorOf(await comment({ speaker: "alex" }))).toEqual([400, "invalid_input"])
    expect(errorOf(await comment({ text: " " }))).toEqual([400, "invalid_input"])
    expect((await server.ticket(id)).discussion).toEqual([])

    for (const sent of [
      server.send("GET", "/api/tickets/ticket-unknown"),
      server.comment("ticket-unknown", "robin", { text: "Hello" }),
      server.resolve("ticket-unknown", "robin"),
      server.retry("ticket-unknown", "robin"),
    ]) {
      expect(errorOf(await sent)).toEqual([404, "not_found"])
    }
    expect(server.logged).toEqual([])
  })
})

describe("a resolution", () => {
  // Whatever became of the conclusion, nobody can add to the Ticket or resolve it in another way.
  async function expectClosed(server: Server, id: string) {
    expect(errorOf(await server.comment(id, "alex", { text: "One more thing" }))).toEqual([409, "conflict"])
    expect(errorOf(await server.resolve(id, "sam"))).toEqual([409, "conflict"])
    expect(errorOf(await server.resolve(id, "robin", "Something else"))).toEqual([409, "conflict"])
    expect(await server.ticket(id)).toMatchObject({ canComment: false, finding: { status: "resolved" }, resolution: { resolver: { id: "robin" } } })
  }

  test("is given once, freezes the discussion and leads to the assertions that were stored", async () => {
    const finding = await createFinding(migrated.database)
    const server = serve({ steps: [answer(...TWO_DEFAULTS)] })
    const { id } = await server.publish(finding)
    for (const [index, { text }] of DISCUSSION.entries()) await server.comment(id, index === 1 ? "alex" : "robin", { text })
    expect(errorOf(await server.retry(id, "robin"))).toEqual([409, "conflict"])

    const resolved = await server.resolve(id, "robin")
    expect(resolved).toMatchObject({
      status: 200,
      body: {
        canComment: false,
        finding: { status: "resolved", processing: "pending", resolvedAt: "2026-01-01T00:00:00.000Z", commentCount: 3 },
        resolution: {
          resolver: { kind: "human", id: "robin" },
          conclusion: CONCLUSIONS.scoped.text,
          processing: { state: "pending", attempts: 0, lastFailure: null, nextAttemptAt: "2026-01-01T00:00:00.000Z", canRetry: false, beliefs: [], sources: [] },
        },
      },
    })
    expect(await server.resolve(id, "robin")).toEqual(resolved)
    await expectClosed(server, id)

    await server.interaction.processResolutions()
    const admitted = await server.ticket(id)
    const { processing } = admitted.resolution!
    expect(processing).toMatchObject({ state: "admitted", attempts: 1, lastFailure: null, nextAttemptAt: null, canRetry: false })
    expect(processing.beliefs.map(({ belief }) => [belief!.kind, belief!.claim])).toEqual([
      ["asserted", "Attachments may have up to 50 MB"],
      ["asserted", "Attachments keep the limit of 20 MB"],
    ])
    expect(processing.sources).toHaveLength(1)
    expect({ ...admitted, finding: resolved.body.finding, resolution: resolved.body.resolution }).toEqual(resolved.body)
    await expectClosed(server, id)
    // A second click on an outcome that stands changes nothing.
    expect((await server.retry(id, "robin")).status).toBe(200)
    expect(await server.ticket(id)).toEqual(admitted)
  })

  test("needs a conclusion, and without one the Ticket stays open", async () => {
    const server = serve()
    const { id } = await server.publish(await createFinding(migrated.database))
    for (const body of [{}, { conclusion: "" }, { conclusion: " \n" }]) {
      expect(errorOf(await server.send("POST", `/api/tickets/${id}/resolution`, { as: "robin", body }))).toEqual([400, "invalid_input"])
    }
    expect(await server.ticket(id)).toMatchObject({ canComment: true, resolution: null, finding: { status: "open" } })
  })

  test("that asserted nothing stays closed", async () => {
    const finding = await createFinding(migrated.database)
    const server = serve({ steps: [answer()] })
    const { id } = await server.publish(finding)
    await server.resolve(id, "robin", CONCLUSIONS.empty.text)
    await server.interaction.processResolutions()
    expect(await server.ticket(id)).toMatchObject({
      finding: { processing: "empty" },
      resolution: { processing: { state: "empty", canRetry: false, beliefs: [], sources: [] } },
    })
    await expectClosed(server, id)
  })

  test("that failed stays closed, says why, and can be read again by anybody", async () => {
    const finding = await createFinding(migrated.database)
    const outage = { error: OperationErrorCode.Unavailable }
    const refusal = { error: OperationErrorCode.Refused }
    const server = serve({ steps: [outage, refusal, answer(...TWO_DEFAULTS)] })
    const { id } = await server.publish(finding)
    for (const { text } of DISCUSSION) await server.comment(id, "robin", { text })
    await server.resolve(id, "robin")
    await server.interaction.processResolutions()
    // It is tried again by itself, so nobody has to ask.
    expect((await server.ticket(id)).resolution!.processing).toMatchObject({
      state: "pending",
      attempts: 1,
      lastFailure: { code: "unavailable", retryable: true },
      nextAttemptAt: "2026-01-01T00:00:05.000Z",
      canRetry: false,
    })
    server.clock.advance(RETRY_MS)
    await server.interaction.processResolutions()
    expect(await server.ticket(id)).toMatchObject({
      finding: { processing: "failed" },
      resolution: { processing: { state: "failed", lastFailure: { code: "refused", retryable: false }, nextAttemptAt: null, canRetry: true } },
    })
    await expectClosed(server, id)

    expect(await server.retry(id, "sam")).toMatchObject({ status: 200, body: { resolution: { resolver: { id: "robin" }, processing: { state: "pending", canRetry: false } } } })
    await server.interaction.processResolutions()
    expect((await server.ticket(id)).resolution).toMatchObject({ conclusion: CONCLUSIONS.scoped.text, processing: { state: "admitted" } })
  })

  test("that Lifecycle rejected counts as failed", async () => {
    const finding = await createFinding(migrated.database)
    const server = serve({ ports: { deliver: async () => ({ status: "rejected", rejection: { status: "forbidden", reason: "Not by this role" } }) } })
    const { id } = await server.publish(finding)
    await server.resolve(id, "robin")
    await server.interaction.processResolutions()
    expect((await server.ticket(id)).resolution!.processing).toMatchObject({ state: "failed", canRetry: true, lastFailure: { message: "Lifecycle rejected the admission: forbidden" } })
  })

  test("that failed on an unusable answer does not quote it", async () => {
    const finding = await createFinding(migrated.database)
    const failure = { code: OperationErrorCode.MalformedOutput, message: "It cited a secret plan", retryable: false }
    const server = serve({ ports: { deliver: async () => ({ status: "failed", failure }) } })
    const { id } = await server.publish(finding)
    await server.resolve(id, "robin")
    await server.interaction.processResolutions()
    expect((await server.ticket(id)).resolution!.processing.lastFailure).toEqual({ ...failure, message: "The model gave no answer that could be used" })
  })

  test("that waits for a correct configuration says so, also if it was given after the process had noticed", async () => {
    const finding = await createFinding(migrated.database)
    const server = serve({ steps: [{ error: OperationErrorCode.Misconfigured }] })
    const [first, second] = [await server.publish(finding), await server.publish(finding, ON_THE_BOARD)]
    await server.resolve(first.id, "robin")
    await server.interaction.processResolutions()
    await server.resolve(second.id, "robin")
    for (const { id } of [first, second]) {
      expect((await server.ticket(id)).resolution!.processing).toMatchObject({ state: "pending", lastFailure: { code: "misconfigured" }, nextAttemptAt: null, canRetry: false })
    }
  })

  test("never waits for the model", async () => {
    const finding = await createFinding(migrated.database)
    const started = Promise.withResolvers<void>()
    const stopping = new AbortController()
    // SIMULATED. A model that answers only when it is aborted.
    const deliver: InteractionPorts["deliver"] = (_, { stop }) => {
      started.resolve()
      const failure = new OperationError(OperationErrorCode.Cancelled, "The application is stopping").toFailure()
      return new Promise(resolve => stop!.addEventListener("abort", () => resolve({ status: "failed", failure })))
    }
    const server = serve({ ports: { deliver } })
    const { id } = await server.publish(finding)
    expect((await server.resolve(id, "robin")).status).toBe(200)
    const processing = server.interaction.processResolutions(stopping.signal)
    await started.promise
    expect((await server.ticket(id)).resolution!.processing).toMatchObject({ state: "pending", attempts: 1, nextAttemptAt: null, canRetry: false })
    await expectClosed(server, id)
    expect((await server.resolve(id, "robin")).status).toBe(200)
    stopping.abort()
    await processing
    expect((await server.ticket(id)).resolution!.processing).toMatchObject({ state: "pending", attempts: 0, nextAttemptAt: "2026-01-01T00:00:00.000Z" })
  })

  test("holds exactly the comments that were accepted, and of two resolutions one stands", async () => {
    for (let round = 0; round < 6; round += 1) {
      const finding = await createFinding(migrated.database, `race-${round}`)
      const servers = [serve(), serve({ database: other })] as const
      const { id } = await servers[0].publish(finding)
      const isUnderWay = Promise.withResolvers<void>()
      // Each person goes on until the Ticket is closed.
      const speak = async (server: Server, as: string) => {
        const accepted: string[] = []
        for (;;) {
          const text = `Turn ${accepted.length} of ${as}`
          const sent = await server.comment(id, as, { text })
          if (sent.status !== 200) {
            expect(errorOf(sent)).toEqual([409, "conflict"])
            return accepted
          }
          accepted.push(text)
          isUnderWay.resolve()
        }
      }
      const speaking = Promise.all([speak(servers[0], "robin"), speak(servers[1], "jo")])
      await isUnderWay.promise
      const outcomes = await Promise.all([servers[0].resolve(id, "alex", "It was intended"), servers[1].resolve(id, "sam", "It was a mistake")])
      const accepted = (await speaking).flat()
      expect(outcomes.map(({ status }) => status).sort()).toEqual([200, 409])
      const detail = await servers[0].ticket(id)
      expect(detail.discussion.map(({ text }) => text).sort()).toEqual(accepted.sort())
      expect(detail.finding.commentCount).toBe(accepted.length)
      expect(detail.resolution!.resolver.id).toBe(outcomes[0].status === 200 ? "alex" : "sam")
    }
  })
})

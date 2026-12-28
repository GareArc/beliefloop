// What the product shows is read and never written. The whole path of a finding runs with the simulated vendor. Then a
// second process answers a question of a member and every GET of the API, and each table of both databases is compared row
// by row, so nobody has to remember a new table here. SIMULATED: GitHub, the encoder and all answers of the models.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { eq, sql } from "drizzle-orm"
import { refOf, TRACE_EVENT_DATA, TraceEventName } from "@beliefloop/contracts"
import { API_OPERATIONS } from "@beliefloop/contracts/http"
import { DOCUMENTS, PULL_REQUESTS, RULE_UPDATE } from "../../evals/development/scenario"
import { compose, DEFAULT_SETTINGS } from "../../src/composition"
import { traceEvents } from "../../db/core/schema/trace"
import type { Interaction } from "../../src/modules/interaction"
import { systemClock } from "../../src/shared/clock"
import { FakeGitHub, fromScenario } from "../github"
import { SIMULATED_IDENTITY } from "../identity"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { answerAsVendor, MOBILE_DEFAULT, questionAbout, replaceRule, type VendorOptions, WEB_CONCLUSION, WEB_RULE } from "../simulated-vendor"
import { answerIn, ASSISTANT_KEY, type AssistantProcess, startAssistant, startAssistantVendor } from "./assistant-support"
import { conclude, discuss } from "./interaction-support"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"
process.env[ASSISTANT_KEY] = "sk-simulated-assistant"

const { repository } = PULL_REQUESTS.webLimit
const answers: VendorOptions = { isUrgent: true, skepticAsks: false, concludes: true, maintain: replaceRule, asked: [] }
const loops = Bun.serve({
  port: 0,
  fetch: async request => Response.json(answerAsVendor(((await request.json()) as { messages: { role: string; content: string }[] }).messages, answers)),
})
const assistant = startAssistantVendor()
let ahead = 0
const clock = { now: () => new Date(Date.now() + ahead), after: systemClock.after }
let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let shown: AssistantProcess
type Published = Awaited<ReturnType<Interaction["list"]>>["findings"][number]

// Leaves one resolved Ticket, a retired Belief and a private candidate, and work of each kind that nobody has taken yet. So
// a read that also moves something on has something to move.
beforeAll(async () => {
  database = await createEmptyDatabase()
  const github = new FakeGitHub([fromScenario("webLimit")])
  const app = await compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
    {
      identity: SIMULATED_IDENTITY,
      log: () => {},
      clock,
      settings: { ...DEFAULT_SETTINGS, retryDelayMs: 1, pollMs: 20, maintenance: { ...DEFAULT_SETTINGS.maintenance, sample: 0 } },
      modelDefaults: simulatedModels(loops.url.href.replace(/\/$/, "/v1")),
      encoder: encoderA(),
      github,
    },
  )
  const { sources, interaction, investigations } = app
  const drain = async () => expect(await investigations.runtime.drain()).toMatchObject({ failed: 0, pending: 0, halted: false, waitingSeeds: 0 })
  await sources.addDocument({ name: DOCUMENTS.rule.name, content: DOCUMENTS.rule.text, guidance: true })
  await sources.drain()
  await sources.addRepository(repository)
  await sources.backfill(repository)
  await sources.drain()
  await drain()
  ahead += DEFAULT_SETTINGS.candidates.quietMs
  await drain()
  const [{ ticket }] = (await interaction.list()).findings as [Published]
  await discuss(interaction, ticket.id)
  await conclude(interaction, ticket.id)
  await interaction.processResolutions()
  await drain()
  expect((await investigations.maintenance.pass()).filter(({ outcome }) => outcome?.result === "retired")).toHaveLength(2)

  // A question that waits for its review, a commit that no role has seen, guidance whose check was not acknowledged and a
  // document that waits for its extraction.
  github.pullRequests.push(fromScenario("mobileLimit"))
  await sources.backfill(repository)
  await sources.drain()
  expect(await investigations.runtime.drain()).toMatchObject({ waitingCandidates: 1 })
  github.pullRequests.push(fromScenario("webFix"))
  await sources.backfill(repository)
  await sources.addVersion({ name: DOCUMENTS.rule.name, content: RULE_UPDATE })
  await sources.drain()
  await app.database.db.execute(sql`update intake_document_versions set maintained_at = null`)
  expect(await sources.pendingMaintenance()).toHaveLength(1)
  await sources.addDocument({ name: DOCUMENTS.exception.name, content: DOCUMENTS.exception.text })
  await app.memory.sync.catchUp()
  await investigations.runtime.stop()
  await app.close()
  shown = await startAssistant(database.url, assistant.url, { clock })
})
afterAll(async () => {
  await shown?.app.close()
  await database?.drop()
  await Promise.all([loops.stop(true), assistant.stop()])
})

// Every row of every table of both databases. `xmin` is the transaction that wrote a row, so a write that changes no value
// shows too.
async function snapshot(): Promise<Record<string, string[]>> {
  const tables: Record<string, string[]> = {}
  for (const { db } of [shown.app.database, shown.app.memoryStorage.database]) {
    for (const { tablename } of await db.execute<{ tablename: string }>(sql`select tablename from pg_tables where schemaname = 'public'`)) {
      const rows = await db.execute<{ row: string }>(sql.raw(`select t.xmin || ' ' || t::text as row from "${tablename}" t order by 1`))
      tables[tablename] = Array.from(rows, ({ row }) => row)
    }
  }
  return tables
}
// What the loops know, what they decided and what they still have to do. None of these is empty here, so an equal snapshot
// says something about each.
const COGNITIVE = `belief_space commits beliefs sources trace_runs trace_events dispatch_cursor dispatches seeds candidates
  tickets ticket_turns ticket_resolutions intake_repositories intake_pull_requests intake_documents intake_document_versions
  intake_deliveries projection_documents projection_indexes`.split(/\s+/)

test("an answer of the assistant, which searches Beliefs and findings, adds its conversation and its own run and nothing else", async () => {
  const before = await snapshot()
  expect(COGNITIVE.filter(table => !before[table]?.length)).toEqual([])
  const [{ ticket }] = (await shown.app.interaction.list()).findings as [Published]

  assistant.research = [[{ name: "search", input: { query: "attachment limit" } }, { name: "search_findings", input: { query: "hold" } }], [{ name: "open", input: { id: "r1" } }]]
  assistant.pieces = ["It was 20 MB [[cite:1]]."]
  const id = await shown.create()
  await shown.answer(id, "What is the attachment limit of the web editor?")
  expect(answerIn(await shown.read(id))).toMatchObject({ state: "completed", citations: [{ number: 1 }] })
  const records = assistant.records()
  expect(new Set(records.map(({ kind }) => kind))).toEqual(new Set(["belief", "ticket", "source"]))
  // It finds the published question, and not the one that waits for its review.
  expect(records.filter(({ kind }) => kind === "ticket").map(({ question }) => question)).toEqual([ticket.question])
  expect(JSON.stringify(assistant.received)).not.toContain(questionAbout(MOBILE_DEFAULT))

  const { assistant_conversations, assistant_messages, trace_runs, trace_events, ...others } = await snapshot()
  expect(others).toEqual(Object.fromEntries(Object.keys(others).map(table => [table, before[table]!])))
  expect([assistant_conversations!.length, assistant_messages!.length]).toEqual([1, 2])
  // Trace keeps every row that it had, and what is new belongs to the one run of the assistant.
  expect(trace_runs).toEqual(expect.arrayContaining(before.trace_runs!))
  expect(trace_events).toEqual(expect.arrayContaining(before.trace_events!))
  const started = await shown.app.database.db.select().from(traceEvents).where(eq(traceEvents.name, TraceEventName.RunStarted))
  const own = started.filter(({ data }) => TRACE_EVENT_DATA[TraceEventName.RunStarted].parse(data).invocation.actor.kind === "assistant")
  expect([own.length, trace_runs!.length]).toEqual([1, before.trace_runs!.length + 1])
  expect(await shown.app.database.db.$count(traceEvents, eq(traceEvents.runId, own[0]!.runId))).toBe(trace_events!.length - before.trace_events!.length)
})

// Those that have nothing to show here: no question of the simulated vendor has a Topic, and nobody signs in.
const UNANSWERED: Record<string, number> = { getTopic: 404, getSignInSettings: 422 }

test("no GET of the API writes a row, not even the graph, Impact, provenance and the analytics", async () => {
  const { beliefs } = await shown.app.core.snapshot()
  const rule = beliefs.find(({ claim }) => claim === WEB_RULE)!
  const conclusion = beliefs.find(({ claim }) => claim === WEB_CONCLUSION)!
  expect([rule.state, conclusion.state]).toEqual(["retired", "retired"])
  const [{ ticket }] = (await shown.app.interaction.list()).findings as [Published]
  const [owner, name] = repository.split("/") as [string, string]
  const { operationId } = ticket.candidate
  const params: Record<string, string | number> = {
    beliefId: rule.id,
    key: `belief:${rule.id}`,
    sourceId: rule.basis.source_refs[0]!.source_id,
    ticketId: ticket.id,
    operationId,
    taskId: operationId,
    owner,
    name,
    number: PULL_REQUESTS.webLimit.number,
    document: DOCUMENTS.rule.name,
    version: 1,
    memberId: "robin",
    groupId: "product",
    topicId: "none",
    provider: "deepseek",
    conversationId: await shown.create("alex"),
  }
  const now = clock.now().getTime()
  const period = { from: new Date(now - 7 * 86_400_000).toISOString(), to: new Date(now + 60_000).toISOString() }
  const queries: Record<string, Record<string, string | number>> = {
    search: { q: "limit" },
    discover: { q: "limit" },
    suggest: { q: "att" },
    compareDocumentVersions: { from: 1, to: 2 },
    getProvenance: { repository, number: PULL_REQUESTS.webLimit.number },
  }

  const before = await snapshot()
  const answers = new Map<string, any>()
  for (const [operation, { method, path }] of Object.entries(API_OPERATIONS)) {
    if (method !== "GET") continue
    // A new parameter needs a value above.
    const url = path.replace(/:(\w+)/g, (_, param: string) => encodeURIComponent(params[param] ?? `no value for ${param}`))
    const query = path.startsWith("/api/analytics/") ? period : (queries[operation] ?? {})
    const { status, body } = await shown.send("GET", `${url}?${new URLSearchParams(query as Record<string, string>)}`, "alex")
    expect([operation, status]).toEqual([operation, UNANSWERED[operation] ?? 200])
    answers.set(operation, body)
  }
  expect(await snapshot()).toEqual(before)

  // They had something to read.
  expect(answers.get("getBeliefImpact")).toMatchObject({ beliefs: [{ belief: { ref: refOf(conclusion) } }], tickets: [{ finding: { id: ticket.id } }] })
  expect(answers.get("getBeliefGraph").graph.nodes.length).toBeGreaterThan(2)
  expect(answers.get("getBeliefReplacements").steps).toHaveLength(1)
  expect(answers.get("getProvenance").tickets).not.toEqual([])
  expect(answers.get("getBeliefTrends").totals).toMatchObject({ retired: 2, replaced: 1 })
  expect(answers.get("getTicketTrends").totals).toMatchObject({ published: 1 })
})

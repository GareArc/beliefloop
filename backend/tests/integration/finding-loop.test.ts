// The whole path of a finding with the modules that a normal start binds: sources, Providers, Lifecycle, Memory,
// Investigator, Skeptic, candidates, Tickets, feedback and Trace on PostgreSQL. Only three things are SIMULATED: GitHub,
// the encoder, which hashes words, and the answers of the model, which the functions below write. So these tests show
// structure, order and recovery. They say nothing about judgment.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { ActorKind, Maintenance, type ModelMessage, MutationStatus, MutationType, OperationError, OperationErrorCode, ReadStatus, refOf, TRACE_EVENT_DATA, TraceEventName } from "../../contracts"
import { SIMULATED_MEMBER_HEADER } from "../../contracts/http"
import { CONCLUSIONS, DOCUMENTS, PULL_REQUESTS } from "../../evals/development/scenario"
import { type Application, compose, DEFAULT_SETTINGS, type Settings } from "../../src/composition"
import { createCandidateStore } from "../../src/infrastructure/postgres/candidate-store"
import type { Database } from "../../src/infrastructure/postgres/database"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { failureOccurrences } from "../../src/infrastructure/postgres/schema/failures"
import { candidates, seeds } from "../../src/infrastructure/postgres/schema/scheduling"
import { findMissingLinks } from "../../src/modules/trace"
import { type Clock, systemClock } from "../../src/shared/clock"
import { as } from "../contract/examples"
import { FakeGitHub, fromScenario } from "../github"
import { recordsIn } from "../investigation-harness"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { conclude, discuss, TWO_DEFAULTS } from "./interaction-support"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"
import { SIMULATED_IDENTITY } from "../identity"
import { answerAsVendor, MOBILE_CHANGE, MOBILE_DEFAULT, MOBILE_RULE, replaceRule, type VendorOptions, WEB_CHANGE, WEB_CONCLUSION, WEB_DEFAULT, WEB_RULE } from "../simulated-vendor"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

const REPOSITORY = PULL_REQUESTS.webLimit.repository
const answers: VendorOptions = { isUrgent: false, skepticAsks: false, asked: [] }
const { asked } = answers
const vendor = Bun.serve({
  port: 0,
  fetch: async request => Response.json(answerAsVendor(((await request.json()) as { messages: { role: string; content: string }[] }).messages, answers)),
})
const callsOf = (role: string) => asked.filter(entry => entry === role).length

let ends: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const end of ends.reverse()) await end()
  ends = []
  asked.length = 0
  answers.skepticAsks = false
  answers.isUrgent = false
  answers.concludes = false
  delete answers.maintain
})

// Real time, moved ahead by hand. So real timers and polls work, and no test waits for a window.
function shiftedClock() {
  let ahead = 0
  const clock: Clock = { now: () => new Date(Date.now() + ahead), after: systemClock.after }
  return { clock, advance: (ms: number) => void (ahead += ms) }
}

const SETTINGS: Settings = { ...DEFAULT_SETTINGS, retryDelayMs: 1, pollMs: 20 }

// The tables of what only presents, explores or tells. No scenario here has them, so the loops depend on none.
const PRODUCT_TABLES = ["assistant_messages", "assistant_conversations", "audit_events", "notifications", "notification_events", "notification_preferences", "member_preferences", "saved_filters", "tag_pins"]

async function start({ github = new FakeGitHub([]), settings = SETTINGS } = {}) {
  const database = await createEmptyDatabase()
  const time = shiftedClock()
  const events: { event: string; fields: any }[] = []
  // A second call is the application after a restart, or another process beside the first.
  const open = async (used = settings) => {
    const app = await compose(
      { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
      { identity: SIMULATED_IDENTITY, log: (event, fields) => void events.push({ event, fields }), clock: time.clock, settings: used, modelConfig: simulatedModels(vendor.url.href.replace(/\/$/, "/v1")), encoder: encoderA(), github },
    )
    ends.push(async () => {
      await app.investigations.runtime.stop()
      await app.close()
    })
    return app
  }
  ends.push(() => database.drop())
  const app = await open()
  await app.database.db.execute(sql.raw(`drop table ${PRODUCT_TABLES.join(", ")}`))
  return { app, open, github, events, settings, ...time }
}
type Started = Awaited<ReturnType<typeof start>>

const drained = async (app: Application) => {
  const result = await app.investigations.runtime.drain()
  expect(result).toMatchObject({ failed: 0, pending: 0, halted: false, waitingSeeds: 0 })
  return result
}
const stored = ({ database: { db } }: Application) => db.select().from(candidates)
const claimsOf = async (app: Application) => (await app.core.read({ after: 0, limit: 100 })).flatMap(({ beliefs }) => beliefs.map(({ claim }) => claim))

async function addRepository(app: Application) {
  await app.sources.addRepository(REPOSITORY)
  await app.sources.backfill(REPOSITORY)
}
// One finding of the scenario, up to its private candidate.
async function findOne(options: Parameters<typeof start>[0] = {}) {
  const started = await start({ github: new FakeGitHub([fromScenario("webLimit")]), ...options })
  const { app, settings, advance } = started
  await app.sources.addDocument({ name: DOCUMENTS.rule.name, content: DOCUMENTS.rule.text, guidance: true })
  await app.sources.drain()
  await addRepository(app)
  expect(await app.sources.drain()).toMatchObject({ admitted: 1, failed: 0, pending: 0 })
  return { ...started, windowEnds: () => advance(settings.candidates.quietMs) }
}
// The next collection sees a pull request that was merged meanwhile.
async function merge({ app, github }: Pick<Started, "app" | "github">, name: keyof typeof PULL_REQUESTS) {
  github.pullRequests.push(fromScenario(name))
  await app.sources.backfill(REPOSITORY)
  expect(await app.sources.drain()).toMatchObject({ admitted: 1, failed: 0, pending: 0 })
}
async function publishOne(options: Parameters<typeof start>[0] = {}) {
  const found = await findOne(options)
  await drained(found.app)
  found.windowEnds()
  await drained(found.app)
  const { findings } = await found.app.interaction.list()
  expect(findings).toHaveLength(1)
  return { ...found, ticket: findings[0]!.ticket }
}

test("without any table of a product module, not even the one of what a person has read, the loops publish, admit, fail and recover", async () => {
  const { app: first, open, settings, advance, github } = await start({ github: new FakeGitHub([fromScenario("webLimit")]) })
  await first.database.db.execute(sql`drop table ticket_receipts`)
  await first.sources.addDocument({ name: DOCUMENTS.rule.name, content: DOCUMENTS.rule.text, guidance: true })
  await first.sources.drain()
  await addRepository(first)
  expect(await first.sources.drain()).toMatchObject({ admitted: 1, failed: 0, pending: 0 })
  expect(await drained(first)).toMatchObject({ waitingCandidates: 1 })
  await first.investigations.runtime.stop()
  await first.close()

  // Another process goes on with the private candidate.
  const app = await open()
  advance(settings.candidates.quietMs)
  await drained(app)
  const { ticket } = (await app.interaction.list()).findings[0]!
  await discuss(app.interaction, ticket.id)
  await conclude(app.interaction, ticket.id)
  expect(await app.interaction.processResolutions()).toMatchObject([{ ticketId: ticket.id, admission: { status: "admitted" } }])
  expect(await app.interaction.processResolutions()).toEqual([])
  expect(await claimsOf(app)).toEqual(expect.arrayContaining(TWO_DEFAULTS.map(({ claim }) => claim)))
  await drained(app)

  // What fails for good is recorded with its state, whether or not anybody is there to tell of it.
  github.pullRequests.push(fromScenario("webFix"))
  await app.sources.backfill(REPOSITORY)
  github.fail = call => {
    if (call.startsWith("read")) throw new OperationError(OperationErrorCode.InvalidInput, "GitHub refuses")
  }
  for (let round = 0; round < 6; round++) {
    await app.sources.drain()
    advance(10 * 60_000)
  }
  expect(await app.database.db.$count(failureOccurrences)).toBe(1)
})

test("without any table of a product module, Dream selects, reads, decides, merges and retires, and a restart repeats nothing", async () => {
  // Large enough for every Belief, so that chance decides nothing here.
  const withSample = (sample: number): Settings => ({ ...SETTINGS, maintenance: { ...SETTINGS.maintenance, sample, retryDelayMs: 1 } })
  answers.concludes = true
  const { app: first, open, ticket } = await publishOne({ settings: withSample(50) })
  await first.database.db.execute(sql`drop table ticket_receipts`)
  await first.sources.setGuidance(DOCUMENTS.rule.name, false)
  const beliefsIn = async (app: Application) => new Map((await app.core.snapshot()).beliefs.map(belief => [belief.id, belief]))
  const named = async (app: Application, claim: string) => [...(await beliefsIn(app)).values()].filter(belief => belief.claim === claim)
  const [rule] = await named(first, WEB_RULE)
  const [change] = await named(first, WEB_CHANGE)
  const [conclusion] = await named(first, WEB_CONCLUSION)

  // SIMULATED: another run drew the same conclusion, and it cites the capture of the change beside the rule.
  const { subject, aspect, claim, scope, confidence } = conclusion!
  const basis = { source_refs: change!.basis.source_refs, premise_refs: [refOf(rule!)], reason: "The capture departs from the rule" }
  const again = await first.core.commit({ operation_id: "infer-again", ...as(ActorKind.Investigator), causes: [], mutations: [{ type: MutationType.Create, draft: { subject, aspect, claim, scope, confidence, kind: "inferred", basis } }] }, as(ActorKind.Investigator))
  if (again.status !== MutationStatus.Committed) throw new Error(again.status)
  const [twin] = [...(await beliefsIn(first)).values()].filter(({ id }) => id === again.commit.changes[0]!.belief.belief_id)
  await drained(first)

  // The claims that the model was asked about, in order.
  const checked: string[] = []
  const targetIn = (messages: ModelMessage[]) => recordsIn(messages).find(({ key }) => key === "S1")!.claim as string
  const nothing = { rationale: "Nothing here is outdated", retire: [] }
  answers.maintain = messages => {
    checked.push(targetIn(messages))
    const equal = recordsIn(messages).find(({ key, claim }) => key !== "S1" && claim === WEB_CONCLUSION)
    if (checked.at(-1) !== WEB_CONCLUSION || !equal) return nothing
    return { rationale: "Both say the same", retire: [], merge: { with: [equal.key], scope: "same", wording_of: "S1", reason: "They say the same about the same editor" } }
  }
  // It looks at each Active Belief, and at nothing else.
  const active = [...(await beliefsIn(first)).values()].filter(({ state }) => state === "active").map(refOf)
  const sampled = await first.investigations.maintenance.pass()
  expect(sampled.map(({ target }) => target.belief_id).sort()).toEqual(active.map(({ belief_id }) => belief_id).sort())
  expect(new Set(sampled.map(({ trigger }) => trigger))).toEqual(new Set(["sample"]))
  const merges = sampled.filter(({ outcome }) => outcome?.result !== "unchanged")
  expect(merges.map(({ outcome }) => outcome)).toEqual([expect.objectContaining({ result: "consolidated", retired: expect.arrayContaining([refOf(conclusion!), refOf(twin!)]), created: [expect.anything()] })])
  const merged = (await beliefsIn(first)).get(merges[0]!.outcome!.created[0]!.belief_id)!
  // The one that remains rests on the evidence of both.
  expect(merged).toMatchObject({ claim: WEB_CONCLUSION, state: "active", basis: { source_refs: basis.source_refs, premise_refs: expect.arrayContaining([refOf(rule!), refOf(change!)]) } })

  // People decide otherwise. Their answer replaces the rule, and what was concluded from the rule falls with it.
  await discuss(first.interaction, ticket.id)
  await conclude(first.interaction, ticket.id)
  expect(await first.interaction.processResolutions()).toMatchObject([{ admission: { status: "admitted" } }])
  await drained(first)
  const answer = (await named(first, WEB_DEFAULT))[0]!
  const before = await beliefsIn(first)
  await first.sources.setGuidance(DOCUMENTS.rule.name, true)
  await first.investigations.runtime.stop()
  await first.close()

  checked.length = 0
  answers.maintain = messages => {
    checked.push(targetIn(messages))
    return replaceRule(messages)
  }
  // The database goes away between the decision and its commit.
  const second = await open(withSample(0))
  await failOnce(second.database, "commits", "insert", "new.actor_kind = 'dream'")
  expect((await second.investigations.maintenance.pass()).map(({ outcome }) => outcome?.result)).toEqual(["unchanged"])
  expect(checked.toSorted()).toEqual([MOBILE_RULE, WEB_RULE].toSorted())
  expect(await beliefsIn(second)).toEqual(before)
  await second.investigations.runtime.stop()
  await second.close()

  // The next process writes what was decided, and asks only about what follows from it.
  const third = await open(withSample(0))
  const made = await third.investigations.maintenance.pass()
  expect(made).toMatchObject([
    { target: refOf(rule!), trigger: "guidance", outcome: { result: "retired", retired: [refOf(rule!)], created: [] } },
    { target: refOf(merged), trigger: "dependent", outcome: { result: "retired", retired: [refOf(merged)], created: [] } },
  ])
  expect(checked).toHaveLength(3)
  expect(checked.at(-1)).toBe(WEB_CONCLUSION)

  // Both attempts together asked the model once. The decision cites the reads of the rule, of the answer and of its capture.
  const store = createPostgresTraceStore(third.database)
  const runs = await Promise.all((await store.runsOf(made[0]!.taskId)).map(id => store.findRun(id)))
  expect(runs).toHaveLength(2)
  const events = runs.flatMap(run => run!.events)
  const calls = events.flatMap(({ name, data }) => (name === TraceEventName.CallStarted ? [TRACE_EVENT_DATA[name].parse(data)] : []))
  expect(calls.filter(({ operation }) => operation === "model.generate")).toHaveLength(1)
  const [decision, ...repeated] = events.filter(({ name }) => name === TraceEventName.MaintenanceRecorded)
  expect(repeated).toEqual([])
  const cited = Maintenance.parse(decision!.data).changes.flatMap(({ reads }) => reads).map(({ runId, sequence }) => {
    const { callId } = events.find(event => event.runId === runId && event.sequence === sequence)!.data as { callId: string }
    const { operation, input } = calls.find(call => call.callId === callId)!
    return [operation, input]
  })
  expect(cited).toEqual([["read.get", refOf(rule!)], ["read.get", refOf(answer)], ["read.source", expect.objectContaining({ ref: answer.basis.source_refs[0]! })]])

  // What was retired keeps its identity, its words and its evidence, and everything leads back to its sources.
  const history = await beliefsIn(third)
  const retirement = { at: expect.any(String), watermark: expect.any(Number), reason: expect.any(String) }
  expect(history).toEqual(
    new Map([...before, [rule!.id, { ...rule!, state: "retired", retirement: { ...retirement, replaced_by: refOf(answer) } }], [merged.id, { ...merged, state: "retired", retirement }]]) as never,
  )
  for (const old of [conclusion!, twin!]) expect(history.get(old.id)).toEqual({ ...old, state: "retired", retirement: { ...retirement, replaced_by: refOf(merged) } } as never)
  const capture = await third.core.readSource(rule!.basis.source_refs[0]!)
  if (capture.status !== ReadStatus.Ok) throw new Error(capture.status)
  expect(new TextDecoder().decode(capture.value.bytes)).toContain(WEB_RULE)
  const trace = await third.investigations.reader.resolve({ belief: refOf(rule!) })
  expect([findMissingLinks(trace), trace.unavailable]).toEqual([[], []])

  // Memory offers the answer in place of the rule, and all of them to whoever asks for the past.
  const recalled = async (app: Application, include_retired: boolean) => {
    await app.memory.sync.catchUp()
    return (await app.memory.read.search({ text: `${WEB_RULE} ${WEB_CONCLUSION} ${answer.claim}`, include_retired, limit: 20 }, { outsideRun: true })).hits.map(({ belief_id }) => belief_id).sort()
  }
  const retired = [rule!, conclusion!, merged].map(({ id }) => id)
  const offered = await recalled(third, false)
  expect(offered).toContain(answer.id)
  expect(offered.filter(id => retired.includes(id))).toEqual([])
  expect(await recalled(third, true)).toEqual(expect.arrayContaining([answer.id, ...retired]))

  // The acknowledgment of the document is lost, so after another restart the same tasks come up again.
  const written = async (app: Application) => [(await app.core.snapshot()).watermark, (await app.core.read({ after: 0, limit: 100 })).length, await beliefsIn(app), await recalled(app, true)]
  const [known, paid] = [await written(third), asked.length]
  await third.database.db.execute(sql`update intake_document_versions set maintained_at = null`)
  await third.investigations.runtime.stop()
  await third.close()
  const fourth = await open(withSample(0))
  expect(await fourth.sources.pendingMaintenance()).toHaveLength(1)
  expect(await fourth.investigations.maintenance.pass()).toEqual([])
  expect(await fourth.sources.pendingMaintenance()).toEqual([])
  expect(await written(fourth)).toEqual(known)
  expect(asked.length).toBe(paid)
  const tables = Array.from(await fourth.database.db.execute(sql`select tablename from pg_tables where schemaname = 'public'`)).map(({ tablename }) => tablename)
  expect(tables.filter(name => [...PRODUCT_TABLES, "ticket_receipts"].includes(name as string))).toEqual([])
})

test("scenario 1: a finding goes from its sources to people and back, and its answer is used and traceable", async () => {
  const found = await findOne()
  const { app, windowEnds } = found
  const { interaction, sources, investigations } = app

  // The new Beliefs are investigated at once. Only the question waits, and nobody sees it.
  expect(await drained(app)).toMatchObject({ waitingCandidates: 1 })
  expect((await interaction.list()).total).toBe(0)
  expect([callsOf("investigator") > 0, callsOf("skeptic") > 0, callsOf("review")]).toEqual([true, true, 0])
  windowEnds()
  expect(await drained(app)).toMatchObject({ waitingCandidates: 0 })
  expect(callsOf("review")).toBe(1)

  const [published, ...others] = (await interaction.list({ personId: "ana", unread: true })).findings
  expect(others).toEqual([])
  const { ticket } = published!
  expect(ticket).toMatchObject({ classification: "difference", proposer: { kind: "investigator" }, tags: [] })
  // The version of the document names what was found about it.
  const version = { document: DOCUMENTS.rule.name, version: 1 }
  expect((await sources.cognitionOf(version))!.findings).toEqual([ticket.id])
  expect(await sources.pendingMaintenance()).toMatchObject([version])

  // Comments start no extraction. The conclusion does, and only it becomes assertions.
  const extractions = callsOf("extraction")
  await discuss(interaction, ticket.id)
  expect(await interaction.processResolutions()).toEqual([])
  expect(callsOf("extraction")).toBe(extractions)
  await conclude(interaction, ticket.id)
  const [intake] = await interaction.processResolutions()
  expect(intake).toMatchObject({ ticketId: ticket.id, admission: { status: "admitted" } })
  expect((await claimsOf(app)).slice(-2)).toEqual(TWO_DEFAULTS.map(({ claim }) => claim))
  expect(await drained(app)).toMatchObject({ waitingCandidates: 0 })

  // A later change departs from the part of the conclusion about the mobile app.
  await merge(found, "mobileLimit")
  expect(await drained(app)).toMatchObject({ waitingCandidates: 1 })
  windowEnds()
  await drained(app)
  const later = (await interaction.list()).findings.map(({ ticket }) => ticket).find(({ id }) => id !== ticket.id)!

  const { reader } = investigations
  const resolved = await reader.resolve({ ticketId: ticket.id })
  const beliefs = new Map(resolved.beliefs.map(belief => [belief.claim, refOf(belief)]))
  const answer = beliefs.get(MOBILE_DEFAULT)!
  expect(resolved.reuse).toEqual([expect.objectContaining({ belief: answer, ticketId: later.id, outputIndex: 0 })])
  expect(later).toMatchObject({ basis: { premise_refs: expect.arrayContaining([answer]) }, target: beliefs.get(MOBILE_CHANGE) })
  expect([...beliefs.keys()]).toEqual(expect.arrayContaining([WEB_RULE, WEB_CHANGE, MOBILE_CHANGE]))
  // The document, both pull requests and the frozen resolution.
  const locations = resolved.sources.map(({ origin }) => origin.location)
  expect(locations).toHaveLength(4)
  expect(locations).toContain(DOCUMENTS.rule.name)
  expect(resolved.unavailable).toEqual([])
  const names = resolved.events.map(({ name }) => name)
  expect(names).toEqual(expect.arrayContaining([TraceEventName.JudgmentRecorded, TraceEventName.DispositionRecorded]))

  // From the later Ticket the way leads back through the answer to the first one and its sources.
  const back = await reader.resolve({ ticketId: later.id })
  expect(back.tickets.map(({ ticket }) => ticket.id).sort()).toEqual([ticket.id, later.id].sort())
  expect(back.sources.map(({ origin }) => origin.location)).toEqual(expect.arrayContaining(locations))
  expect(back.unavailable).toEqual([])
})

test("two roles that find the same conflict lead to one Ticket, and the record of the other question names it", async () => {
  answers.skepticAsks = true
  const { app, windowEnds } = await findOne()
  expect(await drained(app)).toMatchObject({ waitingCandidates: 2 })
  windowEnds()
  expect(await drained(app)).toMatchObject({ waitingCandidates: 0 })
  const { findings, total } = await app.interaction.list()
  expect(total).toBe(1)
  const { ticket } = findings[0]!
  const repeated = (await stored(app)).find(({ state }) => state === "suppressed")!
  expect(repeated).toMatchObject({ ticketId: null, reason: expect.stringContaining(`The open Ticket ${ticket.id} already asks this`) })
  // Only the first question got the full check.
  expect([callsOf("compare"), callsOf("review")]).toEqual([1, 1])

  // Nothing of it shows on the Ticket or in what is found from there.
  const { reader } = app.investigations
  expect(JSON.stringify(await app.interaction.inspect(ticket.id))).not.toContain(repeated.operationId)
  expect(JSON.stringify(await reader.resolve({ ticketId: ticket.id }))).not.toContain(repeated.operationId)
})

test("a priority question reaches the inbox although the board already asks the same, and is itself asked once", async () => {
  answers.isUrgent = true
  answers.skepticAsks = true
  const { app, windowEnds } = await findOne()
  expect(await drained(app)).toMatchObject({ waitingCandidates: 2 })
  // The question of the Skeptic, which only ever goes to the board, is due first.
  await app.database.db.update(candidates).set({ quietUntil: new Date(0).toISOString() }).where(sql`${candidates.operationId} like 'challenge-%'`)
  windowEnds()
  await drained(app)
  const published = (await app.interaction.list()).findings.map(({ ticket: { proposer, delivery } }) => [proposer.kind, delivery])
  expect(published.sort()).toEqual([["investigator", "notify"], ["skeptic", "board"]])
  expect((await app.interaction.count({ delivery: "notify" })).total).toBe(1)
  expect(callsOf("compare")).toBe(0)
})

test("a board question that repeats an open priority Ticket is still suppressed", async () => {
  answers.isUrgent = true
  answers.skepticAsks = true
  const { app, windowEnds } = await findOne()
  await drained(app)
  await app.database.db.update(candidates).set({ quietUntil: new Date(0).toISOString() }).where(sql`${candidates.operationId} like 'investigate-%'`)
  windowEnds()
  await drained(app)
  const { findings } = await app.interaction.list()
  expect(findings.map(({ ticket: { proposer, delivery } }) => [proposer.kind, delivery])).toEqual([["investigator", "notify"]])
  const repeated = (await stored(app)).find(({ state }) => state === "suppressed")!
  expect(repeated).toMatchObject({ operationId: expect.stringMatching(/^challenge-/), reason: expect.stringContaining(findings[0]!.ticket.id) })
})

// The answer of the workspace to one member, over HTTP.
async function read<T>({ api }: Application, path: string, member: string): Promise<T> {
  const response = await api.request(path, { headers: { [SIMULATED_MEMBER_HEADER]: member } })
  expect([path, response.status]).toEqual([path, 200])
  return (await response.json()) as T
}
type Listed = { items: { id: string; delivery: string; isRead: boolean }[]; total: number }

test("a question that the Investigator calls a priority reaches the inbox of each member with its evidence", async () => {
  answers.isUrgent = true
  const { app, windowEnds } = await findOne()
  await drained(app)
  // Nobody is told about it before its review.
  expect((await read<Listed>(app, "/api/findings?delivery=notify", "alex")).total).toBe(0)
  windowEnds()
  await drained(app)

  const inbox = (member: string) => read<Listed>(app, "/api/findings?delivery=notify&unread=true", member)
  const { items } = await inbox("alex")
  expect(items).toEqual([expect.objectContaining({ delivery: "notify", isRead: false })])
  const [{ id }] = items as [Listed["items"][number]]
  const trace = await read<{ nodes: { sources: { source_id: string; locator?: string }[] }[]; missing: unknown[] }>(app, `/api/tickets/${id}/trace`, "alex")
  const fragments = trace.nodes.flatMap(({ sources }) => sources)
  const lines = await Promise.all(fragments.map(({ source_id, locator }) => read<{ lines: { text: string; isCited: boolean }[] }>(app, `/api/sources/${source_id}/fragment?locator=${locator}`, "alex")))
  expect(lines.flatMap(fragment => fragment.lines.filter(({ isCited }) => isCited).map(({ text }) => text)).sort()).toEqual(["+max_attachment_mb: 50", WEB_RULE])
  expect(trace.missing).toEqual([])

  await app.interaction.setRead([id], "alex", true)
  expect([(await inbox("alex")).total, (await inbox("robin")).total]).toEqual([0, 1])
})

test("scenario 2: a fix that arrives in the quiet window suppresses the question, although both premises are Active", async () => {
  const found = await findOne()
  const { app, windowEnds } = found
  expect(await drained(app)).toMatchObject({ waitingCandidates: 1 })
  await merge(found, "webFix")
  await drained(app)
  windowEnds()
  await drained(app)
  const [candidate, ...others] = await stored(app)
  expect(others).toEqual([])
  expect(candidate).toMatchObject({ state: "suppressed", round: 1, ticketId: null, reason: expect.stringContaining("back to the rule") })
  for (const ref of candidate!.dependencies) expect(await app.core.get(ref)).toMatchObject({ status: ReadStatus.Ok, value: { state: "active" } })
  expect((await app.interaction.list()).total).toBe(0)
})

test("scenario 3: a conclusion that states nothing adds no Belief, and the Ticket stays closed for good", async () => {
  const { app, ticket } = await publishOne()
  const { interaction } = app
  await discuss(interaction, ticket.id)
  const before = await claimsOf(app)
  const { resolution } = (await conclude(interaction, ticket.id, CONCLUSIONS.empty)) as { resolution: object }
  expect(await interaction.processResolutions()).toEqual([{ ticketId: ticket.id, admission: { status: "empty" } }])
  expect(await claimsOf(app)).toEqual(before)
  expect(await drained(app)).toMatchObject({ waitingCandidates: 0 })
  expect(await interaction.comment(ticket.id, { personId: "ana", text: "One more thing" })).toEqual({ status: "closed" })
  expect(await conclude(interaction, ticket.id)).toEqual({ status: "already_resolved", resolution } as never)
  await interaction.retry(ticket.id)
  expect(await interaction.processResolutions()).toEqual([])
  expect((await interaction.list({ resolved: true })).total).toBe(1)
})

// Lets the first write that fits fail, as if the database went away right before it.
async function failOnce({ db }: Pick<Database, "db">, table: string, event: "insert" | "update", when = "true") {
  const name = `fail_${table}`
  await db.execute(sql.raw(`
    create sequence ${name};
    create function ${name}() returns trigger language plpgsql as $$
    begin
      if nextval('${name}') = 1 then raise exception 'simulated' using errcode = '55000'; end if;
      return new;
    end $$;
    create trigger ${name} before ${event} on ${table} for each row when (${when}) execute function ${name}();
  `))
}

test("scenario 4: an interruption of the candidate, the publication or the feedback repeats no effect", async () => {
  const found = await findOne()
  const { app, open, windowEnds, settings, advance, events } = found
  const { database } = app
  await failOnce(database, "candidates", "insert")
  await failOnce(database, "tickets", "insert")
  const failures = () => events.filter(({ event, fields }) => event === "attempt_settled" && fields.state === "pending").length
  // After the judgment and before its candidate: the next attempt goes by the recorded judgment.
  expect(await drained(app)).toMatchObject({ waitingCandidates: 1 })
  expect(failures()).toBe(1)
  const judged = callsOf("investigator")

  // After the approval and before the Ticket.
  windowEnds()
  await drained(app)
  expect([failures(), callsOf("review"), callsOf("investigator")]).toEqual([2, 1, judged])
  const [candidate, ...others] = await stored(app)
  expect(others).toEqual([])
  const { findings } = await app.interaction.list()
  expect(findings.map(({ ticket }) => ticket.id)).toEqual([candidate!.ticketId!])
  const store = createPostgresTraceStore(database)
  const reviews = await Promise.all((await store.runsOf(`review-${candidate!.operationId}-${candidate!.resultIndex}-${candidate!.outputIndex}-1`)).map(id => store.findRun(id)))
  expect(reviews).toHaveLength(2)
  expect(reviews.flatMap(run => run!.events).filter(({ name }) => name === TraceEventName.DispositionRecorded)).toHaveLength(1)

  // After the admission and before its outcome is stored. Another process goes on when the lease is over.
  const [{ ticket }] = findings as [(typeof findings)[number]]
  await discuss(app.interaction, ticket.id)
  await conclude(app.interaction, ticket.id)
  await failOnce(database, "ticket_resolutions", "update", "new.admission is not null")
  await expect(app.interaction.processResolutions()).rejects.toThrow()
  const [claims, extractions] = [await claimsOf(app), callsOf("extraction")]
  const next = await open()
  advance(settings.handoffLeaseMs)
  expect(await next.interaction.processResolutions()).toMatchObject([{ admission: { status: "admitted" } }])
  expect([await claimsOf(next), callsOf("extraction")]).toEqual([claims, extractions])
  await drained(next)
  expect((await next.interaction.list()).total).toBe(1)

  // A repeated conclusion of the round that is over changes nothing either.
  const review = { candidate: ticket.candidate, round: 1 }
  expect(await createCandidateStore(database).conclude(review, { state: "suppressed", reason: "Late" })).toBe(false)
})

test("scenario 5: without any input the system looks again at what it knows, within its bounds, and may find nothing", async () => {
  const { app, advance, settings, events } = await start()
  await app.sources.addDocument({ name: DOCUMENTS.rule.name, content: DOCUMENTS.rule.text })
  await app.sources.drain()
  await drained(app)
  const before = asked.length
  const known = await claimsOf(app)
  const { runtime } = app.investigations
  const until = async (isDone: () => boolean) => {
    while (!isDone()) await Bun.sleep(5)
  }
  const settled = () => events.filter(({ event }) => event === "attempt_settled").length
  const explorations = () => events.filter(({ event }) => event === "exploration_started").length

  runtime.start()
  const earlier = settled()
  await Bun.sleep(5 * settings.pollMs)
  expect([explorations(), asked.length]).toEqual([0, before])
  advance(settings.exploration.everyMs)
  // Both Beliefs, once for each role that investigates.
  await until(() => settled() === earlier + 2)
  await Bun.sleep(5 * settings.pollMs)
  expect(explorations()).toBe(1)
  const explored = (await app.database.db.select().from(seeds)).filter(({ origin }) => origin === "exploration")
  expect(explored.map(({ role }) => role).sort()).toEqual(["investigator", "investigator", "skeptic", "skeptic"])
  expect(explored.length).toBeLessThanOrEqual(settings.allowance.internalSeeds)
  expect(asked.length).toBeGreaterThan(before)
  expect([await claimsOf(app), await stored(app), (await app.interaction.list()).total]).toEqual([known, [], 0])

  // The assessment stands in Trace without a Ticket.
  const found = await app.investigations.reader.findJudgment(explored[0]!.taskId!)
  expect(found).toMatchObject({ status: ReadStatus.Ok, value: { record: { results: [{ outputs: [] }, { outputs: [] }] } } })
})

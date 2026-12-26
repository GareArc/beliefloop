// The whole path of a finding with the modules that a normal start binds: sources, Providers, Lifecycle, Memory,
// Investigator, Skeptic, candidates, Tickets, feedback and Trace on PostgreSQL. Only three things are SIMULATED: GitHub,
// the encoder, which hashes words, and the answers of the model, which the functions below write. So these tests show
// structure, order and recovery. They say nothing about judgment.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { type Belief, type BeliefRef, type ModelMessage, ReadStatus, TraceEventName } from "../../contracts"
import { SIMULATED_MEMBER_HEADER } from "../../contracts/http"
import { CONCLUSIONS, DOCUMENTS, PULL_REQUESTS } from "../../evals/development/scenario"
import { type Application, compose, DEFAULT_SETTINGS, type Settings } from "../../src/composition"
import { createCandidateStore } from "../../src/infrastructure/postgres/candidate-store"
import type { Database } from "../../src/infrastructure/postgres/database"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { candidates, seeds } from "../../src/infrastructure/postgres/schema/scheduling"
import { type Clock, systemClock } from "../../src/shared/clock"
import { FakeGitHub, fromScenario } from "../github"
import { extracted } from "../ingestion-harness"
import { ask, keyOf, recordsIn, seedAnswer } from "../investigation-harness"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { conclude, discuss, TWO_DEFAULTS } from "./interaction-support"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"
import { SIMULATED_IDENTITY } from "../identity"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

const REPOSITORY = PULL_REQUESTS.webLimit.repository
const WEB_RULE = "Attachments sent from the web editor are limited to 20 MB."
const MOBILE_RULE = "Attachments sent from the mobile app are limited to 20 MB."
const WEB_CHANGE = "The upload configuration of the web editor allows attachments of 50 MB"
const WEB_FIX = "The upload configuration of the web editor allows attachments of 20 MB again"
const MOBILE_CHANGE = "The upload configuration of the mobile app allows attachments of 50 MB"
const [, MOBILE_DEFAULT] = TWO_DEFAULTS.map(({ claim }) => claim) as [string, string]

// SIMULATED extraction: what each known text states, with its line.
function extract(prompt: string): object[] {
  const stating = (text: string, quote: string, overrides: object) =>
    extracted({ aspect: "Attachment limit", ...overrides, evidence: [{ lines: `L${text.split("\n").indexOf(quote) + 1}`, quote }] })
  const inDiff = (name: keyof typeof PULL_REQUESTS, quote: string, subject: string, claim: string) =>
    prompt.includes(quote) && prompt.includes(PULL_REQUESTS[name].diff.split("\n")[0]!) ? [stating(PULL_REQUESTS[name].diff, quote, { subject, claim, kind: "observed", scope: `${subject}, as merged` })] : []
  if (prompt.includes(CONCLUSIONS.scoped.text)) return TWO_DEFAULTS
  if (prompt.includes(CONCLUSIONS.empty.text)) return []
  if (prompt.includes(WEB_RULE)) {
    return [
      stating(DOCUMENTS.rule.text, WEB_RULE, { subject: "Web editor", claim: WEB_RULE, scope: "The web editor" }),
      stating(DOCUMENTS.rule.text, MOBILE_RULE, { subject: "Mobile app", claim: MOBILE_RULE, scope: "The mobile app" }),
    ]
  }
  return [
    ...inDiff("webFix", "+max_attachment_mb: 20", "Web editor", WEB_FIX),
    ...inDiff("webLimit", "+max_attachment_mb: 50", "Web editor", WEB_CHANGE),
    ...inDiff("mobileLimit", "+max_attachment_mb: 50", "Mobile app", MOBILE_CHANGE),
  ]
}

// Whether the answers call it a priority.
let isUrgent = false
const questionAbout = (claim: string) => `Is this no longer meant to hold: ${claim}`

// SIMULATED judgment: it asks about a change that departs from a statement it was shown, and otherwise nothing.
function investigate(messages: ModelMessage[]): object {
  const shown = recordsIn(messages)
  const against = (seed: string, claim: string) => {
    const evidence = [seed, keyOf(messages, claim)]
    const asked = ask({ question: questionAbout(claim), delivery: isUrgent ? "notify" : "board" })
    return seedAnswer(seed, { comparison: "different", rationale: "The change departs from it", evidence, questions: [{ about: seed, evidence, ...asked }] })
  }
  const seedsShown = new Map(shown.filter(({ key }) => /^S\d+$/.test(key)).map(({ key, claim }) => [key as string, claim as string]))
  const isShown = (claim: string) => shown.some(record => record.claim === claim)
  const results = [...seedsShown].map(([seed, claim]) => {
    if (claim === WEB_CHANGE) return against(seed, WEB_RULE)
    if (claim === MOBILE_CHANGE && isShown(MOBILE_DEFAULT)) return against(seed, MOBILE_DEFAULT)
    return seedAnswer(seed)
  })
  return { results }
}

// SIMULATED review: a fix explains the matter away, and anything else stands.
function review(messages: ModelMessage[]): object {
  const claims = recordsIn(messages).map(({ claim }) => claim)
  if (claims.includes(WEB_FIX)) return { verdict: "outdated", rationale: "The limit is back to the rule", evidence: [keyOf(messages, WEB_FIX)] }
  const isAboutMobile = messages.some(({ content }) => typeof content === "string" && content.includes(questionAbout(MOBILE_DEFAULT)))
  const [change, rule] = isAboutMobile ? [MOBILE_CHANGE, MOBILE_DEFAULT] : [WEB_CHANGE, WEB_RULE]
  const records = [keyOf(messages, change), keyOf(messages, rule)]
  return { verdict: "stands", rationale: "The change departs from the rule", evidence: records, link: { kind: "departs_from_rule", records } }
}

// SIMULATED comparison: a question about the same statement repeats the first one.
function compare(messages: ModelMessage[]): object {
  const [open, own] = String(messages[0]!.content).split("New question:")
  const isSame = [WEB_RULE, MOBILE_DEFAULT].some(claim => [open, own].every(text => text!.includes(questionAbout(claim))))
  return { asks: "Whether the statement still holds", closest: "T1", full_answer: "Whether the statement still holds, and why", left_open: null, verdict: isSame ? "repeated" : "distinct", why: "Both ask whether the same statement still holds." }
}

// Whether the Skeptic finds what the Investigator finds.
let skepticAsks = false
const asked: string[] = []
const vendor = Bun.serve({
  port: 0,
  async fetch(request) {
    const { messages } = (await request.json()) as { messages: { role: string; content: string }[] }
    // One system message holds the schema and another one the instructions.
    const isSystem = ({ role }: { role: string }) => role === "system"
    const system = messages.filter(isSystem).map(({ content }) => content).join("\n")
    const rest = messages.filter(message => !isSystem(message)) as ModelMessage[]
    const roles: [RegExp, string, () => object][] = [
      [/You plan/, "plan", () => ({ seeds: [] })],
      [/You investigate changes/, "investigator", () => investigate(rest)],
      [/You look for conflicts/, "skeptic", () => skepticAsks ? investigate(rest) : ({ results: [...new Set(recordsIn(rest).flatMap(({ key }) => (/^S\d+$/.test(key) ? [key] : [])))].map(seed => seedAnswer(seed)) })],
      [/Decide whether the new question only repeats/, "compare", () => compare(rest)],
      [/You make the last check/, "review", () => review(rest)],
      [/(?:)/, "extraction", () => ({ beliefs: extract(rest.map(({ content }) => content).join("\n")) })],
    ]
    const [, role, reply] = roles.find(([pattern]) => pattern.test(system))!
    asked.push(role)
    return Response.json({
      model: "served",
      choices: [{ message: { role: "assistant", content: JSON.stringify(reply()) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    })
  },
})
const callsOf = (role: string) => asked.filter(entry => entry === role).length

let ends: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const end of ends.reverse()) await end()
  ends = []
  asked.length = 0
  skepticAsks = false
  isUrgent = false
})

// Real time, moved ahead by hand. So real timers and polls work, and no test waits for a window.
function shiftedClock() {
  let ahead = 0
  const clock: Clock = { now: () => new Date(Date.now() + ahead), after: systemClock.after }
  return { clock, advance: (ms: number) => void (ahead += ms) }
}

const SETTINGS: Settings = { ...DEFAULT_SETTINGS, retryDelayMs: 1, pollMs: 20 }

async function start({ github = new FakeGitHub([]), settings = SETTINGS } = {}) {
  const database = await createEmptyDatabase()
  const time = shiftedClock()
  const events: { event: string; fields: any }[] = []
  // A second call is the application after a restart, or another process beside the first.
  const open = async () => {
    const app = await compose(
      { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
      { identity: SIMULATED_IDENTITY, log: (event, fields) => void events.push({ event, fields }), clock: time.clock, settings, modelConfig: simulatedModels(vendor.url.href.replace(/\/$/, "/v1")), encoder: encoderA(), github },
    )
    ends.push(async () => {
      await app.investigations.runtime.stop()
      await app.close()
    })
    return app
  }
  ends.push(() => database.drop())
  return { app: await open(), open, github, events, settings, ...time }
}
type Started = Awaited<ReturnType<typeof start>>

const drained = async (app: Application) => {
  const result = await app.investigations.runtime.drain()
  expect(result).toMatchObject({ failed: 0, pending: 0, halted: false, waitingSeeds: 0 })
  return result
}
const stored = ({ database: { db } }: Application) => db.select().from(candidates)
const claimsOf = async (app: Application) => (await app.core.read({ after: 0, limit: 100 })).flatMap(({ revisions }) => revisions.map(({ claim }) => claim))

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
const refOf = ({ id, revision }: Belief): BeliefRef => ({ belief_id: id, revision })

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
  skepticAsks = true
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
  isUrgent = true
  skepticAsks = true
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
  isUrgent = true
  skepticAsks = true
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
  isUrgent = true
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
  for (const ref of candidate!.dependencies) expect(await app.core.get(ref)).toMatchObject({ status: ReadStatus.Ok, value: { belief: { state: "active" } } })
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

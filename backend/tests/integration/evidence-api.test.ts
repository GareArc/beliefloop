// The evidence operations over HTTP on the composed application and PostgreSQL. SIMULATED: a person wrote the judgments
// and dispositions, and the one model answer that reads the conclusion.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { ActorKind, type BeliefRef, beliefKey, OperationError, OperationErrorCode, type Ticket } from "@beliefloop/contracts"
import { API_OPERATIONS, type ApiOperations, ImplementationStatus, type OperationResult } from "@beliefloop/contracts/http"
import { CONCLUSIONS } from "../../evals/development/scenario"
import { type Application, compose } from "../../src/composition"
import { MAINTAIN } from "../../src/modules/dream"
import { tracedCall } from "../../src/modules/trace"
import { draft, prepared } from "../contract/examples"
import { FakeGitHub } from "../github"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { historian } from "./evidence-support"
import { conclude, discuss, TWO_DEFAULTS } from "./interaction-support"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"
import { SIMULATED_IDENTITY } from "../identity"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

// In every private text. It must never leave the server.
const PRIVATE = "kestrel"
const RULE_TEXT = "Upload rules\r\n\nAttachments of the web editor are limited to 20 MB.\nThe scanner needs that.\n"

let modelCalls = 0
const vendor = Bun.serve({
  port: 0,
  async fetch(request) {
    modelCalls++
    const beliefs = (await request.text()).includes(CONCLUSIONS.scoped.text.slice(0, 20)) ? TWO_DEFAULTS : []
    return Response.json({
      model: "served",
      choices: [{ message: { role: "assistant", content: JSON.stringify({ beliefs }) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    })
  },
})

const open = (url: string, vendorUrl = vendor.url.href.replace(/\/$/, "/v1")) =>
  compose(
    { databaseUrl: url, memoryDatabaseUrl: memoryUrlOf(url), host: "127.0.0.1", port: 0 },
    { identity: SIMULATED_IDENTITY, log: () => {}, modelConfig: simulatedModels(vendorUrl), encoder: encoderA(), github: new FakeGitHub([]) },
  )

async function answered(app: Pick<Application, "api">, path: string) {
  const response = await app.api.request(path)
  return { status: response.status, text: await response.text() }
}
async function get<K extends keyof ApiOperations>(app: Pick<Application, "api">, _: K, path: string): Promise<OperationResult<ApiOperations[K]>> {
  const { status, text } = await answered(app, path)
  if (status !== 200) throw new Error(`${path}: ${status} ${text}`)
  return JSON.parse(text)
}

const cite = (...premise_refs: BeliefRef[]) => ({ source_refs: [], premise_refs, reason: "The records say so" })
const question = (text: string, target: { ref: BeliefRef } | { outputIndex: number }, reason = "They differ") =>
  ({ target, question: text, reason, delivery: "board" as const })

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let app: Application
let ticket: Ticket
const refs = {} as Record<"rule" | "change" | "other" | "later" | "gap" | "web" | "mobile", BeliefRef>
const privateIds: string[] = []

beforeAll(async () => {
  database = await createEmptyDatabase()
  app = await open(database.url)
  const history = historian(app)

  const admit = async (operation: string, name: keyof typeof refs, text: string, content: Parameters<typeof draft>[0], locator: string) => {
    const source_id = `S-${name}`
    const basis = { source_refs: [{ source_id, locator }], premise_refs: [], reason: "The line says so" }
    const { changes } = await history.commit(ActorKind.Provider, operation, [{ type: "create", draft: draft({ ...content, basis }) }], [prepared(source_id, text)])
    refs[name] = changes[0]!.belief
  }
  await admit("admit-rule", "rule", RULE_TEXT, { subject: "Web editor", aspect: "Attachment limit", claim: "Attachments of the web editor are limited to 20 MB", kind: "asserted" }, "L3")
  await admit("admit-change", "change", "-max: 20\n+max: 50\n", { subject: "Web editor", aspect: "Attachment limit", claim: "A change sets the limit of the web editor to 50 MB" }, "L2")
  await admit("admit-other", "other", "limit = 20\n", { subject: "Archive", aspect: "Attachment limit", claim: "The archive refuses attachments above 20 MB" }, "L1")
  const { rule, change, other } = refs

  // The first attempt fails. The second one asks three things, of which the first is suppressed later.
  const failing = history.run(ActorKind.Investigator, "investigate-1", async () => {
    throw new OperationError(OperationErrorCode.Unavailable, `The model said ${PRIVATE}`)
  })
  await failing.catch(() => {})
  const commit = await history.judge(
    "investigate-1",
    [rule, change, other],
    reads => ({
      results: [
        {
          seed: change,
          status: "covered",
          outputs: [
            { type: "review", classification: "open_question", intent: question(`Does the ${PRIVATE} scanner need it?`, { ref: rule }, `${PRIVATE} reason`), basis: { ...cite(rule), reason: `${PRIVATE} basis` }, reads: reads(rule) },
            { type: "inferred", draft: draft({ claim: "The web editor departs from the upload rules", kind: "inferred", confidence: "medium", basis: cite(change, rule) }), reads: reads(change, rule) },
            { type: "review", classification: "difference", intent: question("Is the higher limit intended?", { outputIndex: 1 }), reads: [] },
          ],
        },
        { seed: other, status: "covered", outputs: [], assessment: "aligned", basis: { ...cite(other, rule), reason: "The archive keeps the limit" }, reads: reads(other, rule) },
      ],
    }),
    { causes: ["admit-change"] },
  )
  refs.gap = commit!.changes[0]!.belief
  await history.review("investigate-1", { resultIndex: 0, outputIndex: 0 }, [rule, change], "suppress", `${PRIVATE} explains it`)
  ticket = (await history.review("investigate-1", { resultIndex: 0, outputIndex: 2 }, [rule, change, refs.gap], "approve", "Both records are current"))!

  // The same Seed twice: once with a question that still waits, once with nothing to say.
  await history.judge("investigate-2", [change], reads => ({
    results: [{ seed: change, status: "covered", outputs: [{ type: "review", classification: "open_question", intent: question(`Who owns the ${PRIVATE} limit?`, { ref: change }), basis: { ...cite(change), reason: PRIVATE }, reads: reads(change) }] }],
  }))
  await history.judge("investigate-3", [change], () => ({ results: [{ seed: change, status: "covered", outputs: [] }] }))
  await history.judge("investigate-4", [change], () => ({ results: [{ seed: change, status: "unresolved", reason: "No search could answer", outputs: [] }] }))

  await discuss(app.interaction, ticket.id)
  await conclude(app.interaction, ticket.id)
  const [processed] = await app.interaction.processResolutions()
  const { admission } = processed!
  if (admission?.status !== "admitted") throw new Error(JSON.stringify(admission))
  ;[refs.web, refs.mobile] = admission.commit.changes.map(({ belief }) => belief) as [BeliefRef, BeliefRef]

  // The answer is used three times: by an aligned Seed, by a question that is suppressed, and by one that only waits.
  await admit("admit-later", "later", "mobile max: 20\n", { subject: "Mobile app", aspect: "Attachment limit", claim: "The mobile app sends attachments of up to 20 MB" }, "L1")
  await history.judge("investigate-5", [refs.later, refs.mobile], reads => ({
    results: [{ seed: refs.later, status: "covered", outputs: [], assessment: "aligned", basis: cite(refs.later, refs.mobile), reads: reads(refs.later, refs.mobile) }],
  }))
  for (const [operation, isReviewed] of [["investigate-6", true], ["investigate-7", false]] as const) {
    await history.judge(operation, [refs.later, refs.mobile], reads => ({
      results: [{ seed: refs.later, status: "covered", outputs: [{ type: "review", classification: "open_question", intent: question(`Is ${PRIVATE} meant?`, { ref: refs.later }), basis: cite(refs.later, refs.mobile), reads: reads(refs.later, refs.mobile) }] }],
    }))
    if (isReviewed) await history.review(operation, { resultIndex: 0, outputIndex: 0 }, [refs.later, refs.mobile], "suppress", PRIVATE)
  }

  // Dream checks the guidance and leaves it, looks at a sample, and retires the rule in favour of the answer.
  const target = { target: refs.web, trigger: "guidance", guidance: { document: "upload-rules.md", version: 2 } }
  const unchanged = { result: "unchanged", reason: "Nothing contradicts it", operationId: null, retired: [], created: [] }
  await history.run(ActorKind.Dream, "dream-check", ({ trace }) => tracedCall(trace, MAINTAIN, target, async () => unchanged))
  await history.run(ActorKind.Dream, "dream-sample", ({ trace }) => tracedCall(trace, MAINTAIN, { target: other, trigger: "sample", guidance: null }, async () => unchanged))
  await history.commit(ActorKind.Dream, "dream-retire", [{ type: "retire", target: rule, reason: "The team decided anew", replacement: { ref: refs.web } }])

  const { db } = app.database
  const reviews = await db.execute<{ run_id: string; task_id: string }>(sql`select run_id, task_id from trace_runs where task_id like 'review-%' and run_id <> ${ticket.approval.runId}`)
  privateIds.push(...reviews.flatMap(({ run_id, task_id }) => [run_id, task_id]), "review-investigate")
  expect(reviews).toHaveLength(2)
})
afterAll(async () => {
  await app.close()
  await database.drop()
  await vendor.stop(true)
})

const keyOf = (name: keyof typeof refs) => beliefKey(refs[name])
const claims = (items: { claim: string }[]) => items.map(({ claim }) => claim)

describe("Beliefs", () => {
  test("lists the active ones and the archive with the same counts, a filter and a page", async () => {
    const counts = { active: { observed: 3, asserted: 2, inferred: 1 }, retired: { observed: 0, asserted: 1, inferred: 0 } }
    const active = await get(app, "listBeliefs", "/api/beliefs?state=active&limit=2")
    expect(active).toMatchObject({ total: 6, limit: 2, offset: 0, counts })
    expect(claims(active.items)).toEqual(["The mobile app sends attachments of up to 20 MB", TWO_DEFAULTS[1]!.claim])
    const archive = await get(app, "listBeliefs", "/api/beliefs?state=retired")
    expect(archive).toMatchObject({ total: 1, counts, items: [{ ref: refs.rule, state: "retired", retiredAt: expect.any(String), origins: ["example/S-rule"] }] })
    expect((await get(app, "listBeliefs", "/api/beliefs?kind=inferred&text=UPLOAD+departs")).items).toMatchObject([{ ref: refs.gap, origins: [] }])
    expect((await get(app, "listBeliefs", "/api/beliefs?sourceId=S-change")).items).toMatchObject([{ ref: refs.change }])
  })

  test("shows its creation and its retirement apart, its evidence and what rests on it", async () => {
    const rule = await get(app, "getBelief", `/api/beliefs/${keyOf("rule")}`)
    const { retirement } = rule.belief
    expect(rule).toMatchObject({
      belief: { id: refs.rule.belief_id, state: "retired", claim: "Attachments of the web editor are limited to 20 MB", retirement: { reason: "The team decided anew", replaced_by: refs.web } },
      created: { operationId: "admit-rule", actor: { kind: "provider" }, at: rule.belief.created_at, ticketId: null },
      retired: { operationId: "dream-retire", actor: { kind: "dream" }, at: retirement!.at, ticketId: null },
      replacedBy: { ref: refs.web },
      replaces: [],
      sources: [{ ref: { source_id: "S-rule", locator: "L3" }, source: { id: "S-rule" } }],
      findings: [{ id: ticket.id }],
    })
    expect(retirement!.at > rule.belief.created_at).toBe(true)
    // Only what cites it directly.
    expect(rule.citedBy.map(({ ref }) => ref)).toEqual([refs.gap])
    const answer = await get(app, "getBelief", `/api/beliefs/${keyOf("web")}`)
    expect(answer).toMatchObject({ created: { operationId: `human-resolution-${ticket.id}`, ticketId: ticket.id }, retired: null, replacedBy: null })
    expect(answer.replaces.map(({ ref }) => ref)).toEqual([refs.rule])
    const gap = await get(app, "getBelief", `/api/beliefs/${keyOf("gap")}`)
    // A retired premise is still cited, with its present state.
    expect(gap.premises).toMatchObject([
      { ref: refs.change, belief: { state: "active", retiredAt: null } },
      { ref: refs.rule, belief: { ref: refs.rule, state: "retired", retiredAt: retirement!.at, claim: "Attachments of the web editor are limited to 20 MB" } },
    ])
    expect(gap.sources).toEqual([])
  })

  test("answers an unknown Belief, source or line with not found", async () => {
    for (const path of ["/api/beliefs/none", `/api/beliefs/${refs.rule.belief_id}@1`, "/api/sources/none", "/api/sources/S-rule/fragment?locator=L9", "/api/judgments/none", "/api/judgments/admit-rule", "/api/tickets/none/trace"]) {
      expect([path, (await answered(app, path)).status]).toEqual([path, 404])
    }
  })
})

describe("sources", () => {
  test("name their direct citations and never an inference that rests on them", async () => {
    const source = await get(app, "getSource", "/api/sources/S-rule")
    expect(source).toMatchObject({ lineCount: 4, citedBy: [{ ref: { source_id: "S-rule", locator: "L3" }, belief: { ref: refs.rule } }], findings: [] })
  })

  test("return the captured lines byte for byte", async () => {
    const whole = await get(app, "getSourceFragment", "/api/sources/S-rule/fragment")
    expect(whole.lines.map(({ text }) => `${text}\n`).join("")).toBe(RULE_TEXT)
    expect(whole).toMatchObject({ lineCount: 4, isComplete: true })
    const cited = await get(app, "getSourceFragment", "/api/sources/S-rule/fragment?locator=L3&context=1")
    expect(cited.lines).toEqual([
      { number: 2, text: "", isCited: false },
      { number: 3, text: "Attachments of the web editor are limited to 20 MB.", isCited: true },
      { number: 4, text: "The scanner needs that.", isCited: false },
    ])
  })

  test("say that a long capture was cut", async () => {
    const long = Array.from({ length: 1_000 }, (_, line) => `line ${line + 1}`).join("\n")
    const basis = { source_refs: [{ source_id: "S-long" }], premise_refs: [], reason: "All of it" }
    const other = await createEmptyDatabase()
    const second = await open(other.url)
    try {
      await historian(second).commit(ActorKind.Provider, "admit-long", [{ type: "create", draft: draft({ basis }) }], [prepared("S-long", long)])
      const { lines, isComplete, lineCount } = await get(second, "getSourceFragment", "/api/sources/S-long/fragment")
      expect([lines.length, isComplete, lineCount]).toEqual([400, false, 1_000])
      const late = await get(second, "getSourceFragment", "/api/sources/S-long/fragment?locator=L990-L991&context=2")
      expect([late.lines.map(({ number }) => number), late.isComplete]).toEqual([[988, 989, 990, 991, 992, 993], true])
    } finally {
      await second.close()
      await other.drop()
    }
  })
})

describe("judgments", () => {
  test("list what was decided, the last first, and filter by outcome", async () => {
    const operations = async (query: string) => (await get(app, "listJudgments", `/api/judgments${query}`)).items.map(({ operationId }) => operationId)
    expect(await operations("")).toEqual([7, 6, 5, 4, 3, 2, 1].map(number => `investigate-${number}`))
    expect(await operations("?limit=2&offset=5")).toEqual(["investigate-2", "investigate-1"])
    expect(await operations("?outcome=finding")).toEqual(["investigate-1"])
    expect(await operations("?outcome=aligned")).toEqual(["investigate-5", "investigate-1"])
    expect(await operations("?outcome=none")).toEqual([7, 6, 4, 3, 2].map(number => `investigate-${number}`))
    expect(await get(app, "listJudgments", "/api/judgments?outcome=finding")).toMatchObject({
      total: 1,
      items: [{ seeds: 2, aligned: 1, unresolved: 0, inferences: 1, ticketIds: [ticket.id], headline: "A change sets the limit of the web editor to 50 MB" }],
    })
  })

  test("show each Seed, the evidence, the searches and every attempt", async () => {
    const detail = await get(app, "getJudgment", "/api/judgments/investigate-1")
    expect(detail).toMatchObject({
      causes: ["admit-change"],
      results: [
        {
          seed: refs.change,
          status: "covered",
          assessment: null,
          reason: null,
          outputs: [
            { type: "inferred", belief: { ref: refs.gap }, premises: [refs.change, refs.rule] },
            { type: "review", ticketId: ticket.id, question: "Is the higher limit intended?", premises: [refs.change, refs.rule] },
          ],
        },
        { seed: refs.other, assessment: "aligned", reason: "The archive keeps the limit", premises: [refs.other, refs.rule], outputs: [] },
      ],
      runs: [
        { status: "failed", failure: { code: "unavailable" }, searches: [], evidence: [], usage: [] },
        { status: "completed", failure: null, projections: [{ status: "ready", checkpoint: 3 }], searches: [{ operation: "read.search", query: "attachment limit", contributions: [{ status: "ready" }] }] },
      ],
    })
    const [, deciding] = detail.runs
    expect(detail.recordedBy).toBe(deciding!.runId)
    expect(deciding!.searches[0]!.hits).toHaveLength(3)
    const useOf = (name: keyof typeof refs) => deciding!.evidence.find(({ record }) => "belief" in record && beliefKey(record.belief) === keyOf(name))
    expect(useOf("rule")).toMatchObject({ stage: "adopted", seeds: [refs.change, refs.other] })
    expect(useOf("other")).toMatchObject({ stage: "adopted", seeds: [refs.other] })
    const named = new Set(detail.beliefs.map(({ ref }) => beliefKey(ref)))
    expect(named).toEqual(new Set([keyOf("change"), keyOf("other"), keyOf("rule")]))
    expect(detail.beliefs.every(({ belief }) => belief !== null)).toBe(true)
  })

  test("a Seed without outputs is never shown as aligned, and an unresolved one says why", async () => {
    expect((await get(app, "getJudgment", "/api/judgments/investigate-3")).results).toMatchObject([{ status: "covered", assessment: null, reason: null, outputs: [] }])
    expect((await get(app, "getJudgment", "/api/judgments/investigate-4")).results).toMatchObject([{ status: "unresolved", assessment: null, reason: "No search could answer" }])
  })
})

test("the trace of a Ticket leads to its sources once, keeps the review apart and shows only a proven reuse", async () => {
  const trace = await get(app, "getTicketTrace", `/api/tickets/${ticket.id}/trace`)
  expect(trace.roots).toEqual([refs.gap, refs.change, refs.rule])
  expect(trace.nodes.map(({ ref, premises, sources }) => [beliefKey(ref), premises.length, sources.length])).toEqual([[keyOf("gap"), 2, 0], [keyOf("change"), 0, 1], [keyOf("rule"), 0, 1]])
  expect(trace.sources.map(({ ref }) => ref)).toEqual([{ source_id: "S-change", locator: "L2" }, { source_id: "S-rule", locator: "L3" }])
  expect(trace.proposal).toMatchObject({ operationId: "investigate-1", actor: { kind: "investigator" } })
  expect(trace.review).toMatchObject({ runId: ticket.approval.runId, actor: { kind: "skeptic" }, reason: "Both records are current" })
  expect(trace.proposal.runId).not.toBe(trace.review.runId)
  // Two suppressed or waiting questions rest on the answer too, and nobody learns of them.
  expect(trace.reuse).toEqual([expect.objectContaining({ belief: refs.mobile, operationId: "investigate-5", assessment: "aligned", ticketId: null, headline: "The mobile app sends attachments of up to 20 MB" })])
  expect(trace.missing).toEqual([])
})

test("the graph of a Ticket holds the records of its trace once each, down to the lines and up to the reuse of its answer", async () => {
  const { root, graph, review } = await get(app, "getTicketGraph", `/api/tickets/${ticket.id}/graph`)
  const trace = await get(app, "getTicketTrace", `/api/tickets/${ticket.id}/trace`)
  const names = Object.fromEntries((Object.keys(refs) as (keyof typeof refs)[]).map(name => [`belief:${keyOf(name)}`, name]))
  const short = (id: string) => names[id] ?? (id === root ? "ticket" : id)
  expect(graph.nodes.map(({ id }) => short(id)).sort()).toEqual(["change", "gap", "judgment:investigate-1", "judgment:investigate-5", "mobile", "rule", `source:source-human-resolution-${ticket.id}`, "source:S-change", "source:S-rule", "ticket", "web"].sort())
  const links = graph.edges.map(({ type, from, to }) => `${short(from)} ${type} ${short(to)}`)
  expect(links).toEqual(expect.arrayContaining(["ticket asked_by judgment:investigate-1", "ticket asks_about gap", "ticket adopts change", "ticket adopts rule", "gap rests_on change", "gap rests_on rule", "rule cites source:S-rule", "web answered_in ticket", "mobile answered_in ticket", "judgment:investigate-5 adopts mobile"]))
  expect(graph).toMatchObject({ gaps: [], unlisted: 0, isComplete: true, notShown: ["private_reviews"] })
  expect(review).toEqual(trace.review)
  // The rule was retired after the question. It stays evidence, and its state says that it no longer holds.
  expect(graph.nodes.find(({ id }) => short(id) === "rule")).toMatchObject({ ref: refs.rule, belief: { ref: refs.rule, state: "retired" } })
  expect(graph.edges.find(({ from, type }) => short(from) === "rule" && type === "cites")!.citations).toEqual([{ source_id: "S-rule", locator: "L3" }])
  expect((await answered(app, "/api/tickets/none/graph")).status).toBe(404)
})

describe("a Belief that was retired after the investigation", () => {
  // The time at which a run opened a Belief, from the stored events alone.
  async function readAt(run: { id: string } | { task: string }, ref: BeliefRef): Promise<string> {
    const { db } = app.database
    const ofRun = "id" in run ? sql`e.run_id = ${run.id}` : sql`r.task_id = ${run.task}`
    const found = await db.execute<{ timestamp: string | Date }>(sql`
      select e.timestamp from trace_events e join trace_runs r on r.run_id = e.run_id
      where ${ofRun} and e.name = 'call.ended' and e.data #>> '{output,value,id}' = ${ref.belief_id} order by e.timestamp desc limit 1`)
    return new Date(found[0]!.timestamp).toISOString()
  }

  test("was active when the judgment read it, and its retirement stands apart with its own later time", async () => {
    const detail = await get(app, "getJudgment", "/api/judgments/investigate-1")
    const { retiredAt } = (await get(app, "listBeliefs", "/api/beliefs?state=retired")).items[0]!
    const at = await readAt({ id: detail.recordedBy! }, refs.rule)
    expect(at < retiredAt!).toBe(true)
    const observed = { state: "active", at }
    const deciding = detail.runs.find(({ runId }) => runId === detail.recordedBy)!
    const use = deciding.evidence.find(({ record }) => "belief" in record && beliefKey(record.belief) === keyOf("rule"))!
    expect(use.observed).toEqual(observed as never)
    expect(detail.beliefs.find(({ ref }) => beliefKey(ref) === keyOf("rule"))).toMatchObject({ observed, belief: { state: "retired", retiredAt } })
    expect(detail.beliefs.find(({ ref }) => beliefKey(ref) === keyOf("change"))).toMatchObject({ observed: { state: "active", at: await readAt({ id: detail.recordedBy! }, refs.change) }, belief: { state: "active", retiredAt: null } })
    // The decision itself is what it was.
    expect(detail.results[0]!.outputs).toMatchObject([{ premises: [refs.change, refs.rule] }, { premises: [refs.change, refs.rule] }])
  })

  test("was active when the final review read it, and the Ticket still leads to the exact lines", async () => {
    const trace = await get(app, "getTicketTrace", `/api/tickets/${ticket.id}/trace`)
    const node = trace.nodes.find(({ ref }) => beliefKey(ref) === keyOf("rule"))!
    const { retirement } = (await get(app, "getBelief", `/api/beliefs/${keyOf("rule")}`)).belief
    // The review opened it once more after the investigation, and nothing opened it later on the way to this Ticket.
    const at = await readAt({ id: ticket.approval.runId }, refs.rule)
    expect(at > (await readAt({ task: "investigate-1" }, refs.rule))).toBe(true)
    expect(node).toMatchObject({ observed: { state: "active", at }, belief: { state: "retired", retiredAt: retirement!.at }, sources: [{ source_id: "S-rule", locator: "L3" }] })
    expect(at < retirement!.at).toBe(true)
    expect(trace.nodes.map(({ observed }) => observed?.state)).toEqual(["active", "active", "active"])
    // The proposal, its review and the way down to the captured words are the ones from before.
    expect(trace).toMatchObject({ proposal: { operationId: "investigate-1" }, review: { runId: ticket.approval.runId }, missing: [] })
    const [cited] = node.sources
    const { lines } = await get(app, "getSourceFragment", `/api/sources/${cited!.source_id}/fragment?locator=${cited!.locator}`)
    expect(lines.filter(({ isCited }) => isCited)).toEqual([{ number: 3, text: "Attachments of the web editor are limited to 20 MB.", isCited: true }])
  })

  test("is one Belief under one ID wherever it is named, and nothing that cites it lost it", async () => {
    const key = `belief:${keyOf("rule")}`
    const only = (refs: BeliefRef[]) => refs.filter(ref => beliefKey(ref) === keyOf("rule")).length
    const [detail, trace, graph, impact, judgment, source, provenance, found, related, ofTicket, ofJudgment, ofSource] = await Promise.all([
      get(app, "getBelief", `/api/beliefs/${keyOf("gap")}`),
      get(app, "getTicketTrace", `/api/tickets/${ticket.id}/trace`),
      get(app, "getBeliefGraph", `/api/beliefs/${keyOf("rule")}/graph?depth=10`),
      get(app, "getBeliefImpact", `/api/beliefs/${keyOf("rule")}/impact`),
      get(app, "getJudgment", "/api/judgments/investigate-1"),
      get(app, "getSource", "/api/sources/S-rule"),
      get(app, "getProvenance", "/api/provenance?sourceId=S-rule"),
      get(app, "discover", `/api/discovery?q=${keyOf("rule")}&kinds=belief`),
      get(app, "listRelated", `/api/discovery/related/${key}`),
      get(app, "listRelated", `/api/discovery/related/ticket:${ticket.id}`),
      get(app, "listRelated", "/api/discovery/related/judgment:investigate-1"),
      get(app, "listRelated", "/api/discovery/related/source:S-rule"),
    ])
    expect({
      premise: only(detail.premises.map(({ ref }) => ref)),
      trace: only(trace.nodes.map(({ ref }) => ref)),
      graph: graph.graph.nodes.filter(({ id }) => id === key).length,
      judgment: only(judgment.beliefs.map(({ ref }) => ref)),
      source: only(source.citedBy.map(({ belief }) => belief.ref)),
      provenance: only(provenance.direct.beliefs.map(({ ref }) => ref)),
      search: found.items.filter(({ entity }) => entity.key === key).length,
    }).toEqual({ premise: 1, trace: 1, graph: 1, judgment: 1, source: 1, provenance: 1, search: 1 })
    const keysIn = ({ groups }: typeof related, relation: string) => groups.find(group => group.relation === relation)?.entities.map(({ key }) => key) ?? []
    for (const [name, answer] of Object.entries({ ofTicket, ofJudgment })) expect([name, keysIn(answer, "cites").filter(cited => cited === key)]).toEqual([name, [key]])
    expect(keysIn(ofSource, "cited_by")).toEqual([key])

    // From the retired Belief on, each of them finds the same dependents.
    const dependents = [`belief:${keyOf("gap")}`, `ticket:${ticket.id}`].toSorted()
    expect(keysIn(related, "cited_by").toSorted()).toEqual(dependents)
    expect(graph.graph.edges.filter(({ to }) => to === key).map(({ from }) => from).filter((from, index, all) => all.indexOf(from) === index).toSorted()).toEqual(dependents)
    expect([...impact.beliefs.map(({ belief }) => `belief:${beliefKey(belief.ref)}`), ...impact.tickets.map(({ finding }) => `ticket:${finding.id}`)].toSorted()).toEqual(dependents)
  })
})

test("the replacements of a Belief are found from both ends, and one that was never retired has none", async () => {
  const [rule, web, change] = await Promise.all((["rule", "web", "change"] as const).map(name => get(app, "getBeliefReplacements", `/api/beliefs/${keyOf(name)}/replacements`)))
  const steps = [{ retired: { ref: refs.rule, state: "retired" }, replacedBy: { ref: refs.web }, reason: "The team decided anew", origin: { operationId: "dream-retire", actor: { kind: "dream" } } }]
  expect(rule).toMatchObject({ ref: refs.rule, current: { ref: refs.web }, steps, missing: [] })
  expect(web!.steps).toEqual(rule!.steps)
  expect(change).toMatchObject({ current: { ref: refs.change }, steps: [], missing: [] })
  for (const path of ["/api/beliefs/none/replacements", `/api/beliefs/${refs.rule.belief_id}@1/replacements`]) expect((await answered(app, path)).status).toBe(404)
})

test("activity shows recorded events only, with stable IDs, counts and pages", async () => {
  const all = await get(app, "listActivity", "/api/activity")
  expect(all.counts).toEqual({ investigation: 7, publication: 1, intake: 0, feedback: 1, maintenance: 2 })
  expect(all.total).toBe(11)
  expect(all.items.map(({ at }) => at)).toEqual(all.items.map(({ at }) => at).toSorted().reverse())
  const of = (id: string) => all.items.find(item => item.id === id)
  expect(of("maintenance:dream-retire")).toMatchObject({ outcome: "retired", beliefs: [refs.rule], actor: { kind: "dream" } })
  // The time of the retirement and not of the creation, which stays where it was.
  const { belief } = await get(app, "getBelief", `/api/beliefs/${keyOf("rule")}`)
  expect(of("maintenance:dream-retire")!.at).toBe(belief.retirement!.at)
  expect(belief.created_at < belief.retirement!.at).toBe(true)
  expect(of("maintenance:dream-check")).toMatchObject({ outcome: "checked", headline: TWO_DEFAULTS[0]!.claim, intake: { document: "upload-rules.md", version: 2 } })
  expect(of(`feedback:${ticket.id}`)).toMatchObject({ headline: CONCLUSIONS.scoped.text, outcome: "admitted", beliefs: [refs.web, refs.mobile] })
  expect(of(`publication:${ticket.id}`)).toMatchObject({ judgmentId: "investigate-1", ticketIds: [ticket.id] })
  const outcomes = [1, 2, 3, 4, 5].map(number => of(`investigation:investigate-${number}`)!.outcome)
  expect(outcomes).toEqual(["finding", "none", "none", "unresolved", "aligned"])

  const pages = await Promise.all([0, 4, 8].map(offset => get(app, "listActivity", `/api/activity?limit=4&offset=${offset}`)))
  expect(pages.flatMap(({ items }) => items)).toEqual(all.items)
  const maintenance = await get(app, "listActivity", "/api/activity?type=maintenance")
  expect(maintenance).toMatchObject({ total: 2, counts: all.counts })
  expect(maintenance.items.map(({ type }) => type)).toEqual(["maintenance", "maintenance"])
})

test("search looks at findings, Beliefs and judgments, and `kind` keeps the totals of the others", async () => {
  const found = await get(app, "search", "/api/search?q=limit+HIGHER")
  expect([found.findings.total, found.beliefs.total, found.judgments.total]).toEqual([1, 0, 1])
  const archive = await get(app, "search", "/api/search?q=archive&kind=judgment")
  expect(archive).toMatchObject({ beliefs: { items: [], total: 1 }, judgments: { total: 1, items: [{ operationId: "investigate-1" }] } })
})

const DAY_MS = 86_400_000
const PERIOD = new URLSearchParams({ from: new Date(Date.now() - 30 * DAY_MS).toISOString(), to: new Date(Date.now() + DAY_MS).toISOString() })

// Every GET operation with every record that the database holds. A planned one reads nothing and says so with 501, and it
// belongs here as soon as it is built.
async function everyPath(current: Application): Promise<string[]> {
  const { db } = current.database
  const ids = async (query: ReturnType<typeof sql>) => (await db.execute<{ id: string }>(query)).map(({ id }) => encodeURIComponent(id))
  const [beliefs, sources, operations, tickets] = await Promise.all([
    ids(sql`select id from beliefs`),
    ids(sql`select id from sources`),
    ids(sql`select decides_operation as id from trace_events where decides_operation is not null`),
    ids(sql`select id from tickets`),
  ])
  const text = [PRIVATE, "limit", "scanner", "mobile"].flatMap(word => [`/api/search?q=${word}&limit=20`, `/api/beliefs?text=${word}`, `/api/findings?text=${word}`, `/api/findings/counts?text=${word}`])
  const typed = [PRIVATE, "limit", "scanner", "mobile"].flatMap(word => [`/api/discovery?q=${word}`, `/api/discovery/suggestions?q=${word}`])
  const keys = Object.entries({ belief: beliefs, source: sources, judgment: operations, ticket: tickets, member: ["alex"] }).flatMap(([kind, ids]) => ids.map(id => `${kind}:${id}`))
  const values: Record<string, string[]> = { key: keys, beliefId: beliefs, sourceId: sources, operationId: operations, ticketId: tickets, memberId: ["alex"], groupId: ["product"] }
  // A planned one answers nothing yet.
  const tables = Object.values(API_OPERATIONS).filter(({ method, status }) => method === "GET" && status === ImplementationStatus.Implemented)
  const paths = tables.flatMap(({ path }) => {
    const parameter = /:(\w+)/.exec(path)?.[1]
    return parameter ? (values[parameter] ?? []).map(value => path.replace(`:${parameter}`, value)) : [path]
  })
  const more = ["finding", "aligned", "none"].map(outcome => `/api/judgments?outcome=${outcome}`)
  const provenance = [...sources.map(id => `/api/provenance?sourceId=${id}`), ...tickets.map(id => `/api/provenance?ticketId=${id}`)]
  // These have to name their words, a provenance its subject and the analytics their period.
  const needsWords = ["/api/search", "/api/provenance", "/api/discovery/suggestions"]
  const period = (path: string) => (path.startsWith("/api/analytics/") ? `${path}?${PERIOD}` : path)
  return [...paths.filter(path => !path.includes("/:") && !needsWords.includes(path)).map(period), ...more, ...text, ...typed, ...provenance]
}

// The members of these servers are simulated, so there is no sign-in to show.
const statusOf = (path: string) => (path === "/api/settings/sign-in" ? 422 : 200)

describe("private candidates", () => {
  test("their text and their reviews are in no response of any operation", async () => {
    const paths = await everyPath(app)
    for (const path of paths) {
      const { status, text: whole } = await answered(app, path)
      expect([path, status]).toEqual([path, statusOf(path)])
      // Suggestions repeat what was typed, and nothing more of it.
      const text = whole.replace(`{"q":"${PRIVATE}","suggestions":[]}`, "{}")
      if (path.includes(`=${PRIVATE}`)) expect([path, JSON.stringify(JSON.parse(text)).match(/"total":[1-9]/)]).toEqual([path, null])
      expect([path, text.toLowerCase().includes(PRIVATE)]).toEqual([path, false])
      expect([path, privateIds.filter(id => text.includes(id))]).toEqual([path, []])
      expect([path, text.includes("outputIndex")]).toEqual([path, false])
    }
    expect(paths.length).toBeGreaterThan(40)
  })

  test("an analysis with a withheld question looks like one that found nothing", async () => {
    // Only the time of a read is its own.
    const shape = async (operationId: string) => {
      const { summary, results, runs } = await get(app, "getJudgment", `/api/judgments/${operationId}`)
      const { seeds, aligned, unresolved, inferences, ticketIds, headline } = summary
      return { seeds, aligned, unresolved, inferences, ticketIds, headline, results, evidence: runs.map(({ evidence, searches, usage }) => ({ evidence: evidence.map(use => ({ ...use, observed: use.observed?.state })), searches, usage })) }
    }
    expect(await shape("investigate-2")).toEqual(await shape("investigate-3"))
    const related = async (operationId: string) => (await get(app, "listRelated", `/api/discovery/related/judgment:${operationId}`)).groups
    expect(await related("investigate-2")).toEqual(await related("investigate-3"))
  })
})

test("a source of activity that fails makes the answer fail and drops nothing silently", async () => {
  const { db } = app.database
  await db.execute(sql`alter table intake_deliveries rename to intake_deliveries_away`)
  try {
    // Also if only another type was asked for, because its count is part of every answer.
    for (const query of ["", "?type=publication"]) {
      const { status, text } = await answered(app, `/api/activity${query}`)
      expect(status).toBe(503)
      expect(JSON.parse(text)).toEqual({ error: { code: "unavailable", message: expect.any(String), retryable: true } })
    }
  } finally {
    await db.execute(sql`alter table intake_deliveries_away rename to intake_deliveries`)
  }
})

test("the trace of a Ticket names every record that is lost and invents none", async () => {
  const other = await createEmptyDatabase()
  const lossy = await open(other.url)
  try {
    const history = historian(lossy)
    const basis = { source_refs: [{ source_id: "S-1" }], premise_refs: [], reason: "All of it" }
    const { changes } = await history.commit(ActorKind.Provider, "admit-1", [{ type: "create", draft: draft({ basis }) }], [prepared("S-1", "limit: 20\n")])
    const seed = changes[0]!.belief
    await history.judge("investigate-1", [seed], reads => ({
      results: [{ seed, status: "covered", outputs: [{ type: "review", classification: "open_question", intent: question("Is it meant?", { ref: seed }), basis: cite(seed), reads: reads(seed) }] }],
    }))
    const { id, approval } = (await history.review("investigate-1", { resultIndex: 0, outputIndex: 0 }, [seed], "approve", "It is current"))!
    // As if a restored copy lacked these rows. No code of the application can do this.
    await lossy.database.transaction(async queries => {
      await queries.execute(sql`set local session_replication_role = replica`)
      await queries.execute(sql`delete from trace_events`)
      await queries.execute(sql`delete from sources`)
      await queries.execute(sql`delete from beliefs`)
    })
    const trace = await get(lossy, "getTicketTrace", `/api/tickets/${id}/trace`)
    expect(trace).toMatchObject({
      nodes: [{ ref: seed, belief: null, premises: [], sources: [] }],
      proposal: { runId: null },
      review: { runId: approval.runId, actor: null, at: null, reason: null },
      reuse: [],
      usage: [],
    })
    expect(trace.missing).toEqual([
      { what: "belief", id: beliefKey(seed) },
      { what: "judgment", id: "investigate-1" },
      { what: "review", id: approval.runId },
    ])
    const { graph } = await get(lossy, "getTicketGraph", `/api/tickets/${id}/graph`)
    expect(graph.nodes.map(({ id }) => id)).toEqual([`ticket:${id}`])
    expect(graph.gaps.map(gap => [gap.id, gap.reason])).toEqual([["judgment:investigate-1", "missing"], [`belief:${beliefKey(seed)}`, "missing"]])
    expect(graph.isComplete).toBe(false)
  } finally {
    await lossy.close()
    await other.drop()
  }
})

test("a few hundred Beliefs and judgments answer in well under a second", async () => {
  const other = await createEmptyDatabase()
  const large = await open(other.url)
  try {
    const history = historian(large, 1)
    const seeds: BeliefRef[] = []
    for (let batch = 0; batch < 8; batch++) {
      const drafts = Array.from({ length: 50 }, (_, index) => {
        const basis = { source_refs: [{ source_id: `S-${batch}`, locator: "L1" }], premise_refs: [], reason: "The line says so" }
        return { type: "create" as const, draft: draft({ subject: `Service ${batch}-${index}`, claim: `Service ${batch}-${index} has a limit of ${index} MB`, basis }) }
      })
      const { changes } = await history.commit(ActorKind.Provider, `admit-${batch}`, drafts, [prepared(`S-${batch}`, "limit\n")])
      seeds.push(...changes.map(({ belief }) => belief))
    }
    const work = seeds.slice(0, 300).map((seed, index) => ({ seed, operationId: `investigate-${index}` }))
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let next = work.pop(); next; next = work.pop()) {
        const { seed, operationId } = next
        await history.judge(operationId, [seed], reads => ({
          results: [{ seed, status: "covered", outputs: [{ type: "review", classification: "open_question", intent: question("Is the limit meant?", { ref: seed }), basis: cite(seed), reads: reads(seed) }] }],
        }))
        if (Number(operationId.split("-")[1]) % 3 === 0) await history.review(operationId, { resultIndex: 0, outputIndex: 0 }, [seed], "approve", "It is current")
      }
    }))
    const [found] = (await get(large, "listJudgments", "/api/judgments?outcome=finding&limit=1")).items
    // A process that has read nothing yet, so the first answer is the slowest one.
    const fresh = await open(other.url)
    try {
      const took: Record<string, number> = {}
      const paths = [
        "/api/search?q=limit", "/api/judgments?outcome=finding", "/api/judgments", "/api/activity", "/api/activity?offset=200", "/api/beliefs", "/api/beliefs?text=service",
        `/api/beliefs/${beliefKey(seeds[0]!)}`, "/api/sources/S-0", "/api/sources/S-0/fragment", `/api/judgments/${found!.operationId}`, `/api/tickets/${found!.ticketIds[0]}/trace`,
      ]
      for (const path of paths) {
        const start = performance.now()
        expect([path, (await answered(fresh, path)).status]).toEqual([path, 200])
        took[path] = Math.round(performance.now() - start)
      }
      if (process.env.SHOW_TIMES) console.log(took)
      expect(Object.entries(took).filter(([, ms]) => ms > 1_000)).toEqual([])
    } finally {
      await fresh.close()
    }
  } finally {
    await large.close()
    await other.drop()
  }
})

test("another process without a model answers everything the same", async () => {
  const paths = (await everyPath(app)).filter(path => path !== "/api/session")
  const before = modelCalls
  const [here, nowhere] = [vendor.url.href.replace(/\/$/, "/v1"), "http://127.0.0.1:1/v1"]
  const replay = await open(database.url, nowhere)
  try {
    for (const path of paths) {
      const { status, text } = await answered(replay, path)
      // The model settings show the address in the models.yaml of their own process.
      const expected = path === "/api/settings/models" ? text.replaceAll(nowhere, here) : text
      // The overview of the runtime says when its own process started, and the analytics, the schedule and what asks GitHub when
      // they looked.
      const ownTime = path === "/api/runtime" ? /"startedAt":"[^"]+"/ : path.startsWith("/api/analytics/") ? /"computedAt":"[^"]+"/ : /^\{"(askedAt|observedAt)":"[^"]+"/
      const comparable = (answer: string) => answer.replace(ownTime, "")
      const other = await answered(app, path)
      expect([path, { status, text: comparable(expected) }]).toEqual([path, { ...other, text: comparable(other.text) }])
    }
  } finally {
    await replay.close()
  }
  expect(modelCalls).toBe(before)
})

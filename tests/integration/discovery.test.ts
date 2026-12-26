// The search over everything, the suggestions and the related records (#120), over HTTP on the composed application with
// PostgreSQL. SIMULATED: a person wrote the findings and the one model answer, and the embedding counts words. So these
// tests prove what is found, counted, ordered and withheld, not how good the search for meaning is.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { type Approved, beliefKey, OutputType, type Ticket, type TopicProposal } from "../../contracts"
import { type DISCOVERY_OPERATIONS, type DiscoveryHit, type EntityLink, EntityKind, type OperationResult, SearchCoverage } from "../../contracts/http"
import { CONCLUSIONS, DISCUSSION, DOCUMENTS } from "../../evals/development/scenario"
import { type Application, compose, DEFAULT_SETTINGS } from "../../src/composition"
import { ControlledClock } from "../clock"
import { FakeGitHub } from "../github"
import { SIMULATED_IDENTITY } from "../identity"
import { extracted } from "../ingestion-harness"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { conclude, createFinding, NOTIFIED, ON_THE_BOARD, publishedBy, type SimulatedFinding, TWO_DEFAULTS } from "./interaction-support"
import { encoderA } from "./memory-support"
import { createInstallation, setUp, startGoogle } from "./sign-in-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

type Found = OperationResult<typeof DISCOVERY_OPERATIONS.discover>
type Related = OperationResult<typeof DISCOVERY_OPERATIONS.listRelated>

const { rule } = DOCUMENTS
const RESOLVER = "sam"
const QUOTED = rule.text.split("\n").findIndex(line => line.includes("web editor"))
const DOCUMENT_BELIEF = extracted({ subject: "Upload rules", claim: "The document limits the web editor", scope: "The document", evidence: [{ lines: `L${QUOTED + 1}`, quote: rule.text.split("\n")[QUOTED] }] })

const vendor = Bun.serve({
  port: 0,
  async fetch(request) {
    const asked = await request.text()
    const beliefs = asked.includes(CONCLUSIONS.scoped.text.slice(0, 20)) ? TWO_DEFAULTS : asked.includes(rule.name) ? [DOCUMENT_BELIEF] : []
    return Response.json({
      model: "served",
      choices: [{ message: { role: "assistant", content: JSON.stringify({ beliefs }) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    })
  },
})

const clock = new ControlledClock()
const events: { event: string; fields?: Record<string, unknown> }[] = []
let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let app: Application
let finding: SimulatedFinding
let [first, second, third] = [] as unknown as [Ticket, Ticket, Ticket]
let [uploads, scanning] = [] as unknown as [string, string]

const start = () =>
  compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
    {
      identity: SIMULATED_IDENTITY,
      log: (event, fields) => void events.push({ event, fields }),
      clock,
      settings: { ...DEFAULT_SETTINGS, topicActiveAt: 2 },
      modelConfig: simulatedModels(vendor.url.href.replace(/\/$/, "/v1")),
      encoder: encoderA(),
      github: new FakeGitHub([]),
    },
  )

const UPLOADS: TopicProposal = { name: "Upload limits", description: "How large a file may be" }
const SCANNING: TopicProposal = { name: "Virus scanning", description: "How files are checked" }

// The approved finding as if its judgment had suggested these Topics.
function suggesting(approved: Approved, topics: TopicProposal[]): Approved {
  const { resultIndex, outputIndex } = approved.approval.disposition.candidate.output
  const record = structuredClone(approved.record)
  const output = record.results[resultIndex]!.outputs[outputIndex]!
  if (output.type === OutputType.Review) output.topics = topics
  return { ...approved, record }
}

beforeAll(async () => {
  database = await createEmptyDatabase()
  app = await start()
  for (const name of [rule.name, "Upload checklist.md", "100%_done.md"]) {
    await app.sources.addDocument({ name, content: name === rule.name ? rule.text : "# Checklist\nThe web editor comes first.\n" })
    clock.advance(1_000)
  }
  expect((await app.sources.drain()).failed).toBe(0)
  // The same words twice, under other IDs.
  finding = await createFinding(app.database)
  const again = await createFinding(app.database, "investigate-2")
  // The Runner records the start of a run, and these findings had none.
  await app.database.db.execute(sql`
    insert into trace_events (run_id, sequence, timestamp, name, links, data)
    select run_id, 1000, timestamp, 'run.started', '[]', json_build_object('invocation', json_build_object('taskId', decides_operation, 'causes', '[]'::json, 'actor', json_build_object('kind', 'investigator', 'id', 'investigator-1'), 'budget', ${JSON.stringify({ maxTokens: 5_000, maxModelCalls: 7, timeoutMs: 60_000 })}::text::json))
    from trace_events where decides_operation is not null`)
  const publish = async (of: SimulatedFinding, output: typeof NOTIFIED, ...topics: TopicProposal[]) => publishedBy(app.interaction, suggesting(await of.approve(output), topics))
  first = await publish(finding, NOTIFIED, UPLOADS)
  clock.advance(1_000)
  second = await publish(again, NOTIFIED, UPLOADS)
  clock.advance(1_000)
  third = await publish(finding, ON_THE_BOARD, SCANNING)
  uploads = first.tags[0]!
  scanning = third.tags[0]!
  // The last speaker is nobody whom the directory of this server knows.
  for (const [index, { speaker, text }] of DISCUSSION.entries()) {
    await app.interaction.comment(first.id, { personId: ["robin", "alex"][index] ?? speaker, text, mentions: index === 0 ? ["jo"] : [] })
    clock.advance(1_000)
  }
  await conclude(app.interaction, first.id, { ...CONCLUSIONS.scoped, resolver: RESOLVER })
  expect(await app.interaction.processResolutions()).toMatchObject([{ admission: { status: "admitted" } }])
  await finding.retire(finding.beliefs.limit, finding.beliefs.change)
})
afterAll(async () => {
  await app.close()
  await database.drop()
  await vendor.stop(true)
})

async function call(path: string, { member = "robin", application = app } = {}) {
  const response = await application.api.request(path, { headers: { "X-Member-Id": member } })
  return { status: response.status, body: (await response.json()) as any }
}
async function discover(query: Record<string, string | number> = {}, options?: Parameters<typeof call>[1]): Promise<Found> {
  const { status, body } = await call(`/api/discovery?${new URLSearchParams(Object.entries(query).map(([name, value]): [string, string] => [name, String(value)]))}`, options)
  if (status !== 200) throw new Error(JSON.stringify(body))
  return body
}
const suggest = async (q: string, more = ""): Promise<EntityLink[]> => (await call(`/api/discovery/suggestions?q=${encodeURIComponent(q)}${more}`)).body.suggestions
const related = (key: string, more = "") => call(`/api/discovery/related/${encodeURIComponent(key)}${more}`)
const keysOf = (items: DiscoveryHit[]) => items.map(({ entity }) => entity.key)
const byWords = ({ items }: Found) => items.filter(({ matched }) => matched !== "meaning")
const coverageOf = ({ coverage }: Found, kind: EntityKind) => coverage.find(each => each.kind === kind)!

// Opens a link in the way that its destination says.
async function opens({ destination: { operation, params, query } }: EntityLink) {
  const at = params as Record<string, string>
  const paths = {
    getTicket: `/api/tickets/${at.ticketId}`,
    getBelief: `/api/beliefs/${at.beliefKey}`,
    getSource: `/api/sources/${at.sourceId}`,
    getSourceFragment: `/api/sources/${at.sourceId}/fragment?${new URLSearchParams(query as Record<string, string>)}`,
    getDocument: `/api/documents/${encodeURIComponent(at.document!)}`,
    getJudgment: `/api/judgments/${at.operationId}`,
    getTopic: `/api/topics/${at.topicId}`,
    listMembers: "/api/members",
  }
  return (await call(paths[operation])).status
}

type Stored = { key: string; at: number | null; title: string; text: string; [field: string]: unknown }
// Every public record, read from the tables without anything of the search.
async function everything(): Promise<Record<"ticket" | "belief" | "source" | "document", Stored[]>> {
  const { db } = app.database
  const rows = async (query: ReturnType<typeof sql>) => [...(await db.execute<any>(query))]
  const time = (at: string | Date) => new Date(at).getTime()
  const [tickets, beliefs, sources, documents] = await Promise.all([
    rows(sql`select t.*, r.ticket_id is not null as resolved from tickets t left join ticket_resolutions r on r.ticket_id = t.id`),
    rows(sql`select r.* from belief_revisions r where revision = (select max(revision) from belief_revisions o where o.belief_id = r.belief_id)`),
    rows(sql`select id, captured_at, origin_location, origin_version, bytes from sources`),
    rows(sql`select d.name, d.added_at, v.text from intake_documents d join intake_document_versions v on v.document = d.name`),
  ])
  return {
    ticket: tickets.map(({ id, published_at, question, reason, resolved, classification, tags }) => ({ key: `ticket:${id}`, at: time(published_at), title: question, text: reason, status: resolved ? "resolved" : "open", classification, tags })),
    belief: beliefs.map(({ belief_id, revision, recorded_at, claim, subject, aspect, scope, state, kind }) => ({ key: `belief:${belief_id}@${revision}`, at: time(recorded_at), title: claim, text: [subject, aspect, scope].join("\n"), state, kind })),
    source: sources.map(({ id, captured_at, origin_location, origin_version, bytes }) => ({ key: `source:${id}`, at: time(captured_at), title: origin_location, text: `${origin_version ?? ""}\n${new TextDecoder().decode(bytes)}` })),
    document: documents.map(({ name, added_at, text }) => ({ key: `document:${name}`, at: time(added_at), title: name, text })),
  }
}
const holds = ({ title, text }: Stored, words: string) => words.toLowerCase().split(" ").every(word => `${title}\n${text}`.toLowerCase().includes(word))
const compareBytes = (one: string, other: string) => Buffer.compare(Buffer.from(one), Buffer.from(other))

describe("the search", () => {
  test("finds and counts what an enumeration of the tables finds, for every kind and word", async () => {
    const stored = await everything()
    for (const q of ["editor", "web EDITOR", "limit", "scanner files", "%", "_", "checklist first", "nowhere-at-all"]) {
      const found = await discover({ q, limit: 200 })
      for (const [kind, records] of Object.entries(stored) as [keyof typeof stored, Stored[]][]) {
        const expected = records.filter(record => holds(record, q)).map(({ key }) => key)
        const keys = keysOf(byWords(found)).filter(key => key.startsWith(`${kind}:`))
        expect([q, kind, keys.sort()]).toEqual([q, kind, expected.sort()])
        expect([q, kind, found.counts[kind]]).toEqual([q, kind, expected.length])
      }
      expect(found.total).toBe(Object.values(found.counts).reduce<number>((sum, count) => sum + count!, 0))
      expect(new Set(keysOf(found.items)).size).toBe(found.items.length)
    }
  })

  test("the pages of every order are the whole list in that order, with tied keys and without a gap", async () => {
    // Every simulated capture is of one moment, and the claims of both findings are the same.
    for (const q of ["editor", ""]) {
      for (const sort of ["relevance", "newest", "oldest", "title"]) {
        const query = { ...(q && { q }), sort }
        const whole = await discover({ ...query, limit: 200 })
        const pages = []
        for (let offset = 0; offset < whole.total + 3; offset += 3) pages.push(await discover({ ...query, limit: 3, offset }))
        expect([sort, pages.flatMap(({ items }) => items)]).toEqual([sort, whole.items])
        expect(whole.items).toHaveLength(whole.total)

        const time = ({ at }: DiscoveryHit) => (at === null ? null : Date.parse(at))
        const tierOf = ({ entity, matched }: DiscoveryHit) => (sort !== "relevance" || !q ? 0 : matched === "meaning" ? 2 : entity.title.toLowerCase().includes(q) ? 0 : 1)
        const sorted = whole.items.toSorted((one, other) => {
          const key = compareBytes(one.entity.key, other.entity.key)
          if (sort === "title") return compareBytes(one.entity.title.toLowerCase(), other.entity.title.toLowerCase()) || key
          const [a, b] = [time(one), time(other)]
          const byTime = a === b ? 0 : a === null ? 1 : b === null ? -1 : sort === "oldest" ? a - b : b - a
          return tierOf(one) - tierOf(other) || byTime || key
        })
        expect([sort, keysOf(whole.items)]).toEqual([sort, keysOf(sorted)])
      }
    }
    const { items } = await discover({ kinds: "source", limit: 200 })
    expect(new Set(items.map(({ at }) => at)).size).toBeLessThan(items.length)
    const titles = (await discover({ kinds: "belief", limit: 200 })).items.map(({ entity }) => entity.title)
    expect(new Set(titles).size).toBeLessThan(titles.length)
  })

  test("an ID or a key puts its record first, and says that it was the ID", async () => {
    const { change, limit } = finding.beliefs
    const cases = [
      [first.id, `ticket:${first.id}`],
      [`ticket:${first.id}`, `ticket:${first.id}`],
      [change.belief_id, `belief:${beliefKey(change)}`],
      // The Belief was retired since, and it is found as it is now.
      [beliefKey(limit), `belief:${limit.belief_id}@2`],
      [`belief:${beliefKey(limit)}`, `belief:${limit.belief_id}@2`],
      ["S-investigate-1-rule", "source:S-investigate-1-rule"],
      ["investigate-1", "judgment:investigate-1"],
      [uploads, `topic:${uploads}`],
      ["robin", "member:robin"],
    ]
    for (const [q, key] of cases) {
      const { items } = await discover({ q: q! })
      expect([q, items[0]!.entity.key, items[0]!.matched]).toEqual([q, key!, "words"])
    }
    expect((await discover({ q: first.id })).items[0]!.excerpt).toBe(first.id)
    expect((await discover({ q: rule.name, kinds: "document" })).items[0]).toMatchObject({ entity: { key: `document:${rule.name}` }, excerpt: null })
    // A filter still applies.
    expect((await discover({ q: first.id, status: "open", kinds: "ticket" })).total).toBe(0)
  })

  test("an excerpt is recorded text that holds a word, and it is missing if the title shows them all", async () => {
    const { items } = await discover({ q: "editor", limit: 200 })
    const texts = new Map(Object.values(await everything()).flat().map(({ key, text }) => [key, text]))
    let excerpts = 0
    for (const { entity, excerpt, matched } of items) {
      if (matched === "meaning") continue
      if (entity.title.toLowerCase().includes("editor")) expect([entity.key, excerpt]).toEqual([entity.key, null])
      else {
        excerpts++
        expect([entity.key, excerpt?.toLowerCase()]).toEqual([entity.key, expect.stringContaining("editor")])
        if (texts.has(entity.key)) expect(texts.get(entity.key)).toContain(excerpt!)
      }
    }
    expect(excerpts).toBeGreaterThan(3)
  })

  test("filters combine, and a kind that does not know one is not searched and has no count", async () => {
    const { ticket, belief, source } = await everything()
    const check = async (query: Record<string, string>, kinds: EntityKind[], expected: string[]) => {
      const found = await discover({ ...query, limit: 200 })
      expect([query, keysOf(found.items).sort()]).toEqual([query, expected.sort()])
      for (const { kind, reason, state } of found.coverage) {
        const isSearched = kinds.includes(kind)
        expect([kind, state, reason, found.counts[kind] === null]).toEqual(isSearched ? [kind, "complete", null, false] : [kind, "not_searched", "filter_excludes", true])
      }
    }
    const keys = (records: Stored[], isWanted: (record: Stored) => boolean) => records.filter(isWanted).map(({ key }) => key)
    await check({ status: "open" }, ["ticket"], keys(ticket, ({ status }) => status === "open"))
    await check({ status: "resolved", classification: "difference" }, ["ticket"], [`ticket:${first.id}`])
    await check({ status: "resolved", classification: "open_question" }, ["ticket"], [])
    await check({ participant: RESOLVER }, ["ticket"], [`ticket:${first.id}`])
    await check({ participant: "jo-unknown" }, ["ticket"], [])
    await check({ state: "retired" }, ["belief"], keys(belief, ({ state }) => state === "retired"))
    await check({ beliefKind: "asserted", state: "active" }, ["belief"], keys(belief, ({ kind, state }) => kind === "asserted" && state === "active"))
    // No kind has both.
    await check({ status: "open", state: "active" }, [], [])

    const at = first.publishedAt
    const inTime = (record: Stored) => record.at! >= Date.parse(at)
    const from = await discover({ from: at, limit: 200 })
    expect(keysOf(from.items).filter(key => /^(ticket|belief|source)/.test(key)).sort()).toEqual([...ticket, ...belief, ...source].filter(inTime).map(({ key }) => key).sort())
    const to = await discover({ to: at, limit: 200 })
    expect(from.total + to.total).toBe((await discover({ kinds: "ticket,belief,source,document,judgment", limit: 1 })).total)
    expect([from.counts.topic, from.counts.member]).toEqual([null, null])
  })

  test("a Topic narrows to its Tickets and the Beliefs that they adopted, and a pending one looks like none", async () => {
    const found = await discover({ topic: uploads, limit: 200 })
    const adopted = (await app.interaction.tagged([uploads])).flatMap(ticket => ticket.adopted.map(({ belief_id }) => belief_id))
    expect(keysOf(found.items).filter(key => key.startsWith("ticket")).sort()).toEqual([`ticket:${first.id}`, `ticket:${second.id}`].sort())
    expect(new Set(keysOf(found.items).filter(key => key.startsWith("belief")).map(key => key.slice(7, key.lastIndexOf("@"))))).toEqual(new Set(adopted))
    expect(await app.topics.activeOf([scanning])).toEqual([])
    expect(await discover({ topic: scanning })).toEqual(await discover({ topic: "topic-unknown" }))
    expect((await discover({ topic: scanning })).counts).toMatchObject({ ticket: 0, belief: 0, source: null })
    for (const q of ["virus", scanning]) {
      expect([(await discover({ q, kinds: "topic" })).total, await suggest(q)]).toEqual([0, []])
    }
  })

  test("`kinds` leaves out hits and coverage, and keeps the counts of the others", async () => {
    const all = await discover({ q: "editor", limit: 200 })
    const some = await discover({ q: "editor", kinds: "belief,document", limit: 200 })
    expect(some.counts).toEqual(all.counts)
    expect(some.total).toBe(all.counts.belief! + all.counts.document!)
    expect(some.items).toEqual(all.items.filter(({ entity }) => ["belief", "document"].includes(entity.ref.kind)))
    expect(coverageOf(some, "ticket")).toEqual({ kind: "ticket", state: "not_searched", methods: [], reason: "not_asked" })
    SearchCoverage.parse(some.coverage)
  })

  test("invalid questions are refused", async () => {
    for (const query of ["q=", "q=%20", "kinds=review", "kinds=ticket,ticket", "from=yesterday", "limit=0", "limit=201", "offset=-1", "sort=best", "status=private", `q=${"x".repeat(201)}`, "unknown=1"]) {
      expect([query, (await call(`/api/discovery?${query}`)).status]).toEqual([query, 400])
    }
    expect((await call("/api/discovery/suggestions")).status).toBe(400)
    expect((await discover({ offset: Number.MAX_SAFE_INTEGER - 200 })).items).toEqual([])
  })
})

test("every hit and suggestion opens", async () => {
  const links = [...(await discover({ limit: 200 })).items.map(({ entity }) => entity), ...(await suggest("up")), ...(await suggest("the"))]
  expect(new Set(links.map(({ ref }) => ref.kind)).size).toBe(7)
  for (const link of links) expect([link.key, await opens(link)]).toEqual([link.key, 200])
})

describe("suggestions", () => {
  test("have a word in the title that begins like the last typed one, and no kind hides another", async () => {
    const suggested = await suggest("upl")
    expect(suggested.map(({ ref }) => ref.kind)).toEqual(expect.arrayContaining(["document", "topic"]))
    for (const { title } of suggested) expect(title).toMatch(/(^|[^\p{L}\p{N}])upl/iu)
    // Inside of a word is not the beginning of one, though the search finds it.
    expect((await discover({ q: "ditor", kinds: "belief" })).counts.belief).toBeGreaterThan(0)
    expect(await suggest("ditor")).toEqual([])
    // The earlier words have to occur too, and every character stands for itself.
    expect((await suggest("checklist upl")).map(({ key }) => key)).toEqual(["document:Upload checklist.md"])
    expect((await suggest("100%_d")).map(({ key }) => key)).toEqual(["document:100%_done.md"])
    expect(await suggest("%")).toEqual([])
    expect(await suggest("( [")).toEqual([])
    expect((await call("/api/discovery/suggestions?q=zz")).body).toEqual({ q: "zz", suggestions: [] })
  })

  test("are bounded, stable, of the asked kinds and without retired Beliefs", async () => {
    const whole = await suggest("the", "&limit=20")
    expect(await suggest("the", "&limit=3")).toEqual(whole.slice(0, 3))
    expect((await suggest("rob", "&kinds=member")).map(({ key }) => key)).toEqual(["member:robin"])
    expect(await suggest("rob", "&kinds=belief")).toEqual([])
    const retired = (await discover({ state: "retired", limit: 200 })).items.map(({ entity }) => entity)
    expect(retired.length).toBeGreaterThan(0)
    const suggested = await suggest(retired[0]!.title.split(" ")[0]!, "&kinds=belief&limit=20")
    expect(suggested.length).toBeGreaterThan(0)
    expect(suggested.map(({ key }) => key)).not.toContain(retired[0]!.key)
  })
})

describe("related records", () => {
  const groupsOf = ({ groups }: Related) => Object.fromEntries(groups.map(({ relation, entities, total }) => [relation, { keys: entities.map(({ key }) => key), total }]))

  test("of a Ticket are its evidence, its judgment, its answer, its Topics and its people", async () => {
    const { status, body } = await related(`ticket:${first.id}`)
    expect(status).toBe(200)
    const groups = groupsOf(body)
    const read = await app.interaction.inspect(first.id)
    if (read.status !== "ok") throw new Error("There is no such Ticket")
    const { ticket, discussion, resolution, intake } = read.value
    const evidence = [ticket.target, ...ticket.basis.premise_refs].map(ref => `belief:${beliefKey(ref)}`)
    expect(new Set(groups.cites!.keys)).toEqual(new Set([...evidence, ...ticket.basis.source_refs.map(({ source_id }) => `source:${source_id}`)]))
    expect(groups.asked_by).toEqual({ keys: ["judgment:investigate-1"], total: 1 })
    const admission = intake!.admission
    expect(new Set(groups.answered_with!.keys)).toEqual(new Set(admission?.status === "admitted" ? admission.commit.changes.map(({ after }) => `belief:${beliefKey(after)}`) : []))
    expect(groups.has_topic!.keys).toEqual([`topic:${uploads}`])
    expect(groups.same_topic).toEqual({ keys: [`ticket:${second.id}`], total: 1 })
    expect([discussion.length, resolution!.resolver.id]).toEqual([DISCUSSION.length, RESOLVER])
    // The last to act first, each once. Whom the directory does not show has no link that opens.
    expect(groups.takes_part).toEqual({ keys: ["sam", "alex", "jo", "robin"].map(id => `member:${id}`), total: 4 })
    // Its only Topic is pending, so nothing says that it has one.
    expect(Object.keys(groupsOf((await related(`ticket:${third.id}`)).body))).toEqual(["cites", "asked_by"])
  })

  test("of a Belief are what it cites, what cites it and its replacements, from the exact revision", async () => {
    const { limit, change, inferred } = finding.beliefs
    const old = groupsOf((await related(`belief:${beliefKey(limit)}`)).body)
    expect(old.cites!.keys).toEqual(["source:S-investigate-1-rule"])
    expect(new Set(old.cited_by!.keys)).toEqual(new Set([`belief:${beliefKey(inferred)}`, ...[first, third].map(({ id }) => `ticket:${id}`)]))
    expect(old.replaced_by).toEqual({ keys: [`belief:${beliefKey(change)}`], total: 1 })
    expect(groupsOf((await related(`belief:${beliefKey(change)}`)).body).replaces).toEqual({ keys: [`belief:${limit.belief_id}@2`], total: 1 })
  })

  test("of a capture, its document, a judgment, a Topic and a member", async () => {
    const [capture] = await app.sources.capturesOf({ document: rule.name })
    const ofCapture = (await related(`source:${capture}`)).body
    expect(ofCapture.entity.title).toBe(rule.name)
    expect(groupsOf(ofCapture).version_of).toEqual({ keys: [`document:${rule.name}`], total: 1 })
    expect(groupsOf(ofCapture).cited_by!.total).toBe(1)
    expect(groupsOf((await related(`document:${rule.name}`)).body).cited_by).toEqual(groupsOf(ofCapture).cited_by)
    // Nothing came of this one.
    expect((await related("document:Upload checklist.md")).body.groups).toEqual([])
    const { change, limit } = finding.beliefs
    expect(new Set(groupsOf((await related("judgment:investigate-1")).body).cites!.keys)).toEqual(new Set([change, limit].map(ref => `belief:${beliefKey(ref)}`)))
    expect(groupsOf((await related(`topic:${uploads}`)).body)).toEqual({ same_topic: { keys: [`ticket:${second.id}`, `ticket:${first.id}`], total: 2 } })
    expect(groupsOf((await related(`topic:${uploads}`, "?limit=1")).body)).toEqual({ same_topic: { keys: [`ticket:${second.id}`], total: 2 } })
    expect(groupsOf((await related(`member:${RESOLVER}`)).body)).toEqual({ takes_part: { keys: [`ticket:${first.id}`], total: 1 } })
  })

  test("every one of them opens, and what is unknown or private is not found in the same words", async () => {
    const { items } = await discover({ limit: 200 })
    for (const { entity } of items) {
      const { status, body } = await related(entity.key, "?limit=2")
      expect([entity.key, status, body.entity.key]).toEqual([entity.key, 200, entity.key])
      for (const { entities, total } of body.groups) {
        expect(entities.length).toBe(Math.min(2, total))
        for (const link of entities) expect([entity.key, link.key, await opens(link)]).toEqual([entity.key, link.key, 200])
      }
    }
    const unknown = await related("topic:unknown")
    expect(unknown.status).toBe(404)
    for (const key of [`topic:${scanning}`, "ticket:none", "belief:none@1", "belief:none", `belief:${finding.beliefs.limit.belief_id}@9`, "source:none", "document:none.md", "judgment:none", "judgment:admit-investigate-1-rule", "member:none"]) {
      expect([key, await related(key)]).toEqual([key, unknown])
    }
    expect((await related("review:1")).status).toBe(400)
  })
})

test("two members and an Admin get the same answers, and none of them leaves a trace", async () => {
  const { db } = app.database
  const contents = async () => {
    const tables = await db.execute<{ name: string }>(sql`select tablename as name from pg_tables where schemaname = 'public' order by 1`)
    return Promise.all([...tables].map(async ({ name }) => [name, (await db.execute(sql`select count(*)::int as rows, md5(string_agg(t::text, '' order by t::text)) as content from ${sql.identifier(name)} t`))[0]]))
  }
  const before = await contents()
  const answers = await Promise.all(["robin", "jo", "alex"].map(member => Promise.all([discover({ q: "editor" }, { member }), call("/api/discovery/suggestions?q=upl", { member }), call(`/api/discovery/related/ticket:${first.id}`, { member })])))
  expect(answers[1]).toEqual(answers[0]!)
  expect(answers[2]).toEqual(answers[0]!)
  expect(await contents()).toEqual(before)
})

test("a question that nobody approved is in no answer, no count and no suggestion", async () => {
  // The second judgment asked the same as the published third Ticket, and its question still waits.
  const q = "scanner still load whole"
  const found = await discover({ q, limit: 200 })
  expect(byWords(found).filter(({ entity }) => entity.ref.kind === "ticket").map(({ entity }) => entity.key)).toEqual([`ticket:${third.id}`])
  expect(byWords(found).filter(({ entity }) => entity.ref.kind === "judgment").map(({ entity }) => entity.key)).toEqual(["judgment:investigate-1"])
  expect([found.counts.ticket, found.counts.judgment]).toEqual([1, 1])
  expect((await suggest("whole", "&kinds=ticket")).map(({ key }) => key)).toEqual([`ticket:${third.id}`])
})

describe("the coverage", () => {
  const rare = "zebra"

  test("without the index for meaning it says so, and nothing found is 0", async () => {
    const found = await discover({ q: "editor", limit: 200 })
    expect(coverageOf(found, "belief")).toEqual({ kind: "belief", state: "degraded", methods: ["words"], reason: "meaning_unavailable" })
    expect(found.counts.belief).toBeGreaterThan(0)
    const none = await discover({ q: rare })
    expect(none).toMatchObject({ items: [], total: 0, counts: { ticket: 0, belief: 0, source: 0, document: 0, judgment: 0, topic: 0, member: 0 } })
    expect(coverageOf(none, "ticket")).toEqual({ kind: "ticket", state: "complete", methods: ["words"], reason: null })
    // Nothing is searched for, so no index is missing.
    expect(coverageOf(await discover(), "belief")).toEqual({ kind: "belief", state: "complete", methods: ["words"], reason: null })
  })

  test("with the index it adds the nearest few after the hits by words, within the filters, and never more of them", async () => {
    await app.memory.sync.catchUp()
    const { belief } = await everything()
    const q = "attachments bulk zebra"
    const found = await discover({ q, limit: 200 })
    expect(coverageOf(found, "belief")).toEqual({ kind: "belief", state: "complete", methods: ["words", "meaning"], reason: null })
    expect(found.items.length).toBeGreaterThan(0)
    expect(found.items.length).toBeLessThanOrEqual(10)
    expect(found.items.every(({ matched, excerpt, entity }) => matched === "meaning" && excerpt === null && entity.ref.kind === "belief")).toBe(true)
    expect([found.total, found.counts.belief]).toEqual([found.items.length, found.items.length])
    const asserted = await discover({ q, beliefKind: "asserted", state: "active", limit: 200 })
    const allowed = belief.filter(({ kind, state }) => kind === "asserted" && state === "active").map(({ key }) => key)
    expect(asserted.items.length).toBeGreaterThan(0)
    for (const key of keysOf(asserted.items)) expect(allowed).toContain(key)
    const mixed = (await discover({ q: "editor", limit: 200 })).items.map(({ matched }) => matched)
    expect(mixed).toContain("meaning")
    expect(mixed.lastIndexOf("words")).toBeLessThan(mixed.indexOf("meaning"))
    const pages = await Promise.all([0, 4, 8, 12, 16, 20, 24, 28, 32].map(offset => discover({ q: "editor", limit: 4, offset })))
    expect(pages.flatMap(({ items }) => items)).toEqual((await discover({ q: "editor", limit: 36 })).items)
  })

  test("an index that is behind, or out of reach, never hides a hit by words", async () => {
    await finding.admit("late", "The zebra crossing accepts 5 MB\n", "zebra", { subject: "Crossing", claim: "The zebra crossing accepts files of 5 MB" })
    const behind = await discover({ q: rare, limit: 200 })
    expect(coverageOf(behind, "belief")).toEqual({ kind: "belief", state: "degraded", methods: ["words", "meaning"], reason: "index_behind" })
    expect(byWords(behind).map(({ entity }) => entity.ref.kind).sort()).toEqual(["belief", "source"])
    const { db } = app.memoryStorage.database
    const [index] = await db.execute<{ name: string }>(sql`select tablename as name from pg_tables where schemaname = 'public' and tablename like '%index%' limit 1`)
    await db.execute(sql`alter table ${sql.identifier(index!.name)} rename to away`)
    try {
      const without = await discover({ q: rare, limit: 200 })
      expect(coverageOf(without, "belief")).toEqual({ kind: "belief", state: "degraded", methods: ["words"], reason: "meaning_unavailable" })
      expect(without.items).toEqual(byWords(behind))
    } finally {
      await db.execute(sql`alter table away rename to ${sql.identifier(index!.name)}`)
    }
    await app.memory.sync.catchUp()
    expect(coverageOf(await discover({ q: rare }), "belief").state).toBe("complete")
  })

  test("a kind that cannot be read has no count, and the others still answer", async () => {
    const { db } = app.database
    const whole = await discover({ q: "editor", limit: 200 })
    await db.execute(sql`alter table intake_documents rename to intake_documents_away`)
    try {
      const found = await discover({ q: "editor", limit: 200 })
      expect(found.counts).toEqual({ ...whole.counts, document: null })
      expect(coverageOf(found, "document")).toEqual({ kind: "document", state: "not_searched", methods: [], reason: "unavailable" })
      expect(found.items).toEqual(whole.items.filter(({ entity }) => entity.ref.kind !== "document"))
      expect(found.total).toBe(found.items.length)
      expect(events.findLast(({ event }) => event === "discovery_kind_not_searched")).toEqual({ event: "discovery_kind_not_searched", fields: { kind: "document", code: expect.any(String) } })
      // An answer without a coverage does not hide it.
      expect((await call("/api/discovery/suggestions?q=upl")).status).toBe(503)
      expect((await call("/api/discovery/suggestions?q=upl&kinds=topic")).status).toBe(200)
    } finally {
      await db.execute(sql`alter table intake_documents_away rename to intake_documents`)
    }
  })

  test("a capture whose bytes are no text costs its kind only, and the question is not blamed", async () => {
    const { db } = app.database
    await db.execute(sql`insert into sources (id, media_type, content_hash, captured_at, origin_location, coverage, bytes) select 'S-broken', media_type, content_hash, captured_at, origin_location, coverage, '\\xff'::bytea from sources limit 1`)
    try {
      const found = await discover({ q: "editor" })
      expect([found.counts.source, coverageOf(found, "source").reason]).toEqual([null, "unavailable"])
      expect(found.counts.ticket).toBeGreaterThan(0)
    } finally {
      await db.execute(sql`delete from sources where id = 'S-broken'`)
    }
  })

  test("records that take too long are given up, and the others still answer", async () => {
    const { transaction } = app.database
    const locked = Promise.withResolvers<void>()
    const released = Promise.withResolvers<void>()
    const holding = transaction(async queries => {
      await queries.execute(sql`lock table intake_documents in access exclusive mode`)
      locked.resolve()
      await released.promise
    })
    await locked.promise
    try {
      const found = await discover({ q: "editor" })
      expect([found.counts.document, coverageOf(found, "document").reason]).toEqual([null, "unavailable"])
      expect(found.counts.ticket).toBeGreaterThan(0)
    } finally {
      released.resolve()
      await holding
    }
  })
})

test("with real accounts, a person who only stands in the records is found and opens too", async () => {
  const google = startGoogle()
  const installation = await createInstallation(google)
  try {
    const live = await installation.start()
    const mira = await setUp(live)
    const ticket = await publishedBy(live.interaction, await (await createFinding(live.database)).approve())
    await live.interaction.comment(ticket.id, { personId: "ghost-1", text: "It was meant so" })
    const { body } = await mira.call("GET", `/api/discovery/related/ticket:${ticket.id}`)
    expect(body.groups.find(({ relation }: any) => relation === "takes_part")).toMatchObject({ entities: [{ key: "member:ghost-1" }], total: 1 })
    expect((await mira.call("GET", "/api/discovery/related/member:ghost-1")).body.groups).toMatchObject([{ relation: "takes_part", entities: [{ key: `ticket:${ticket.id}` }] }])
    expect((await mira.call("GET", "/api/discovery?q=ghost")).body.items).toMatchObject([{ entity: { key: "member:ghost-1" } }])
    expect((await mira.call("GET", "/api/discovery?q=mira%40example.com&kinds=member")).body).toMatchObject({ total: 1, items: [{ excerpt: "mira@example.com", at: null }] })
    // Nobody gets an answer without a sign-in.
    expect((await live.api.request("/api/discovery?q=ghost")).status).toBe(401)
  } finally {
    await installation.drop()
    google.stop()
  }
})

test("another process answers the same after a restart", async () => {
  const query = { q: "editor", limit: 200 }
  const before = [await discover(query), await related(`ticket:${first.id}`), await suggest("upl")]
  await app.close()
  app = await start()
  expect([await discover(query), await related(`ticket:${first.id}`), await suggest("upl")]).toEqual(before)
})

// Topic Lifecycle, the Interaction module, Lifecycle and PostgreSQL are real. A person wrote the findings and their topic
// proposals, so these tests prove binding, promotion, counts and privacy, not which Topics a model would suggest.
import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { type Approved, type OutputPosition, OutputType, PublicationStatus, type TopicProposal } from "../../contracts"
import { createTopicSearch } from "../../src/application/topics"
import { type Application, compose, DEFAULT_SETTINGS } from "../../src/composition"
import { tags } from "../../src/infrastructure/postgres/schema/topics"
import { ControlledClock } from "../clock"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { conclude, createFinding, emptyEverything, NOTIFIED, ON_THE_BOARD, publishedBy, type SimulatedFinding } from "./interaction-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"
import { SIMULATED_IDENTITY } from "../identity"

setDefaultTimeout(30_000)
process.env[SIMULATED_KEY] = "sk-simulated"

let empty: Awaited<ReturnType<typeof createEmptyDatabase>>
let app: Application
// Another process: a pool of its own.
let other: Application
const start = (topicActiveAt = DEFAULT_SETTINGS.topicActiveAt) =>
  compose(
    { databaseUrl: empty.url, memoryDatabaseUrl: memoryUrlOf(empty.url), host: "127.0.0.1", port: 0 },
    { identity: SIMULATED_IDENTITY, log() {}, clock: new ControlledClock(), settings: { ...DEFAULT_SETTINGS, topicActiveAt }, modelConfig: simulatedModels("http://127.0.0.1:9") },
  )
beforeAll(async () => {
  empty = await createEmptyDatabase()
  app = await start()
  other = await start()
})
afterAll(async () => {
  await Promise.all([app.close(), other.close()])
  await empty.drop()
})
beforeEach(() => emptyEverything(app.database))

const uploads: TopicProposal = { name: "Upload limits", description: "How large a file may be" }
const scanning: TopicProposal = { name: "Virus scanning", description: "How files are checked" }

// The approved finding as if its judgment had suggested these.
function suggesting(approved: Approved, ...topics: TopicProposal[]): Approved {
  const { resultIndex, outputIndex } = approved.approval.disposition.candidate.output
  const record = structuredClone(approved.record)
  const output = record.results[resultIndex]!.outputs[outputIndex]!
  if (output.type === OutputType.Review && topics.length > 0) output.topics = topics
  return { ...approved, record }
}
const publish = async (finding: SimulatedFinding, output: OutputPosition, ...topics: TopicProposal[]) =>
  publishedBy(app.interaction, suggesting(await finding.approve(output), ...topics))

const countTags = () => app.database.db.$count(tags)

async function call(path: string, { member = "alex", application = app, ...init }: RequestInit & { member?: string; application?: Application } = {}) {
  const headers = { "X-Member-Id": member, ...(init.body ? { "Content-Type": "application/json" } : {}) }
  const response = await application.api.request(path, { ...init, headers })
  return { status: response.status, body: (await response.json()) as any }
}
const pin = (topicId: string, pinned: boolean, member = "alex") => call(`/api/topics/${topicId}/pin`, { method: "PUT", body: JSON.stringify({ pinned }), member })

test("a Topic becomes public with its second published finding, under the ID that the first one already carries", async () => {
  expect((await call("/api/topics")).body).toEqual({ items: [], total: 0, limit: 50, offset: 0 })
  const finding = await createFinding(app.database)
  const first = await publish(finding, NOTIFIED, uploads)
  const [topicId] = first.tags as [string]
  expect(first.tags).toHaveLength(1)
  // One supporter: private everywhere, and like an ID that does not exist.
  expect((await call("/api/topics")).body.total).toBe(0)
  expect((await call("/api/topics?text=upload")).body.total).toBe(0)
  expect(await app.topics.activeOf(first.tags)).toEqual([])
  expect(await app.topics.activeIds()).toEqual([])
  const unknown = "topic-unknown"
  expect(await call(`/api/topics/${topicId}`)).toEqual(await call(`/api/topics/${unknown}`))
  expect(await pin(topicId, true)).toEqual(await pin(unknown, true))
  expect((await pin(topicId, true)).status).toBe(404)
  expect(await app.topics.suggest("upload", 5)).toMatchObject([{ id: topicId, isActive: false, findings: 1 }])

  const second = await publish(finding, ON_THE_BOARD, { name: "  upload   LIMITS ", description: "Another text" }, scanning)
  expect(second.tags[0]).toBe(topicId)
  expect(second.tags).toHaveLength(2)
  // The target and the premises of both Tickets: the inference, the change and the rule.
  const expected = { id: topicId, name: "Upload limits", description: "How large a file may be", findings: 2, beliefs: { active: 3, retired: 0 }, unreadPriority: 1, isPinned: false }
  expect((await call("/api/topics")).body).toEqual({ items: [expected], total: 1, limit: 50, offset: 0 })
  expect((await call(`/api/topics/${topicId}`)).body).toEqual(expected)
  expect(await app.topics.activeOf([...second.tags, unknown])).toEqual([{ id: topicId, name: "Upload limits" }])
  expect(await app.interaction.get(first.id)).toMatchObject({ value: { ticket: first } })
})

test("findings and the global search show a Topic from the moment it is active", async () => {
  const finding = await createFinding(app.database)
  const first = await publish(finding, NOTIFIED, uploads, scanning)
  const [topicId, pendingId] = first.tags as [string, string]
  const topicsOfFirst = async () => (await call(`/api/tickets/${first.id}`)).body.finding.topics
  const filed = async (query: string) => (await call(`/api/findings?${query}`)).body
  const searched = async () => (await call("/api/search?q=large")).body.topics

  expect(await topicsOfFirst()).toEqual([])
  expect(await searched()).toEqual({ items: [], total: 0 })
  expect(await filed(`topic=${topicId}`)).toEqual(await filed("topic=topic-unknown"))
  expect(await filed("untagged=true")).toMatchObject({ total: 1 })

  await publish(finding, ON_THE_BOARD, uploads)
  expect(await topicsOfFirst()).toEqual([{ id: topicId, name: "Upload limits" }])
  expect(await searched()).toMatchObject({ items: [{ id: topicId, findings: 2 }], total: 1 })
  expect(await filed(`topic=${topicId}`)).toMatchObject({ total: 2 })
  expect(await filed(`topic=${pendingId}`)).toMatchObject({ items: [], total: 0 })
  expect(await filed("untagged=true")).toMatchObject({ total: 0 })
})

test("a resolved finding and a retired Belief still count", async () => {
  const finding = await createFinding(app.database)
  const first = await publish(finding, NOTIFIED, uploads)
  await publish(finding, ON_THE_BOARD, uploads)
  await conclude(app.interaction, first.id)
  await finding.retire(finding.beliefs.limit)
  const { items } = (await call("/api/topics")).body
  expect(items).toMatchObject([{ findings: 2, beliefs: { active: 2, retired: 1 } }])
})

test("a suppressed question, a replay and repeated names add no support", async () => {
  const finding = await createFinding(app.database)
  const suppressed = await finding.review("suppress", reads => ({
    decision: "suppress",
    candidate: { operationId: "investigate-1", output: ON_THE_BOARD },
    basis: { source_refs: [], premise_refs: [finding.beliefs.limit], reason: "Settled" },
    reads,
  }))
  await expect(app.interaction.publish(suggesting(suppressed, uploads))).rejects.toThrow()
  expect(await countTags()).toBe(0)

  const approved = suggesting(await finding.approve(), uploads, { name: "UPLOAD LIMITS", description: "Again" })
  const ticket = await publishedBy(app.interaction, approved)
  expect(ticket.tags).toHaveLength(1)
  const again = await Promise.all([app, other, app].map(({ interaction }) => publishedBy(interaction, approved)))
  expect(again).toEqual([ticket, ticket, ticket])
  expect(await countTags()).toBe(1)
  expect(await app.topics.activeIds()).toEqual([])
})

test("a question that can no longer be published gives its Topic no support", async () => {
  const finding = await createFinding(app.database)
  await publish(finding, ON_THE_BOARD, uploads)
  const approved = suggesting(await finding.approve(), uploads)
  await finding.retire(finding.beliefs.change)
  expect(await app.interaction.publish(approved)).toMatchObject({ status: PublicationStatus.Outdated })
  expect(await app.topics.activeIds()).toEqual([])
})

test("two processes that create one name at the same time get one Tag", async () => {
  for (let round = 0; round < 10; round += 1) {
    const spellings = [`Area ${round}`, `area  ${round}`, ` AREA ${round}`, `Ａrea ${round}`]
    const bound = await Promise.all(spellings.map((name, index) => (index % 2 ? other : app).topics.bind([{ name, description: name }])))
    expect(new Set(bound.flat()).size).toBe(1)
    expect(await countTags()).toBe(round + 1)
  }
})

test("a name that only waits for another transaction gets the row of that transaction", async () => {
  const tag = { id: "topic-held", key: "upload limits", name: "Upload limits", description: "Held", createdAt: "2026-01-01T00:00:00.000Z" }
  const written = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const holding = other.database.transaction(async queries => {
    await queries.insert(tags).values(tag)
    written.resolve()
    await release.promise
  })
  await written.promise
  let settled = false
  const waiting = app.topics.bind([uploads]).finally(() => (settled = true))
  await Bun.sleep(100)
  expect(settled).toBe(false)
  release.resolve()
  await holding
  expect(await waiting).toEqual(["topic-held"])
})

test("questions with several Topics and with none, and proposals of IDs that exist or not", async () => {
  const finding = await createFinding(app.database)
  expect((await publish(finding, NOTIFIED)).tags).toEqual([])
  expect(await countTags()).toBe(0)
  const [first, second] = await app.topics.bind([uploads, scanning])
  const ticket = await publish(finding, ON_THE_BOARD, { tagId: second! }, { tagId: "topic-unknown" }, uploads)
  expect(ticket.tags).toEqual([second!, first!])
})

test("pins and unread findings are personal, order the list and outlast a restart", async () => {
  const [one, two] = [await createFinding(app.database), await createFinding(app.database, "investigate-2")]
  const read = await publish(one, NOTIFIED, uploads, scanning)
  await publish(one, ON_THE_BOARD, uploads, scanning)
  await publish(two, NOTIFIED, uploads)
  const [uploadsId, scanningId] = read.tags as [string, string]
  await app.interaction.setRead([read.id], "robin", true)

  expect(await pin(scanningId, true)).toMatchObject({ status: 200, body: { id: scanningId, isPinned: true } })
  expect(await pin(scanningId, true)).toMatchObject({ status: 200, body: { isPinned: true } })
  const seen = async (member: string, query = "", application = app) =>
    ((await call(`/api/topics${query}`, { member, application })).body.items as any[]).map(({ id, unreadPriority, isPinned }) => [id, unreadPriority, isPinned])
  const alex = [[scanningId, 1, true], [uploadsId, 2, false]]
  expect(await seen("alex")).toEqual(alex)
  expect(await seen("robin")).toEqual([[uploadsId, 1, false], [scanningId, 0, false]])
  expect(await seen("alex", "?pinned=true")).toEqual([alex[0]!])
  expect(await seen("alex", "?pinned=false")).toEqual([alex[1]!])
  expect(await seen("robin", "?pinned=true")).toEqual([])

  const restarted = await start()
  expect(await seen("alex", "", restarted)).toEqual(alex)
  await restarted.close()
  await pin(scanningId, false)
  expect(await seen("alex", "?pinned=true")).toEqual([])
})

test("search needs every word in the name or the description, and pages count everything", async () => {
  const finding = await createFinding(app.database)
  for (const output of [NOTIFIED, ON_THE_BOARD]) await publish(finding, output, uploads, scanning)
  const search = createTopicSearch(app.topics)
  const names = async (text: string) => (await search(text, "alex", 5)).items.map(({ name }) => name)
  expect(await names("FILE")).toEqual(["Upload limits", "Virus scanning"])
  expect(await names("large limits")).toEqual(["Upload limits"])
  expect(await names("limits scanning")).toEqual([])
  expect(await names("%")).toEqual([])
  expect(await search("file", "alex", 1)).toMatchObject({ items: [{ name: "Upload limits" }], total: 2 })
  const page = await app.topics.list({ viewerId: "alex", limit: 1, offset: 1 })
  expect(page).toMatchObject({ topics: [{ name: "Virus scanning" }], total: 2 })
})

test.each([1, 3])("a Topic is active at the threshold of %d", async activeAt => {
  const custom = await start(activeAt)
  try {
    const [one, two] = [await createFinding(app.database), await createFinding(app.database, "investigate-2")]
    const active: number[] = []
    for (const [finding, output] of [[one, NOTIFIED], [one, ON_THE_BOARD], [two, NOTIFIED]] as const) {
      await publish(finding, output, uploads)
      active.push((await custom.topics.activeIds()).length)
    }
    expect(active).toEqual(activeAt === 1 ? [1, 1, 1] : [0, 0, 1])
  } finally {
    await custom.close()
  }
})

test("a role finds pending and active entries by the text of a Belief, a few at a time", async () => {
  await app.topics.bind([uploads, scanning, { name: "Billing", description: "Invoices and payments" }])
  const names = async (text: string, limit = 5) => (await app.topics.suggest(text, limit)).map(({ name }) => name)
  expect((await names("Web editor. Attachment limit. The change raises the upload limit of the web editor to 50 MB"))[0]).toBe("Upload limits")
  expect(await names("payments")).toEqual(["Billing"])
  expect(await names("zebra")).toEqual([])
  expect(await names("upload limits virus scanning", 1)).toHaveLength(1)
})


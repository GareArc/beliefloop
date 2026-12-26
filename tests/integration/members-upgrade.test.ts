// A deployment from before the sign-in existed, whose preset members left records, is upgraded and read through the API.
// Everybody is invented, the sign-in is SIMULATED, and no model is called.
import { expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { type Database, migrateDatabase, openDatabase } from "../../src/infrastructure/postgres/database"
import { createInteractionStore } from "../../src/infrastructure/postgres/interaction-store"
import { traceEvents, traceRuns } from "../../src/infrastructure/postgres/schema/trace"
import { createTopicStore } from "../../src/infrastructure/postgres/topic-store"
import { createInteraction } from "../../src/modules/interaction"
import { ControlledClock } from "../clock"
import { readMigrations } from "../migrations"
import { createStoredCore } from "./canonical"
import { createFinding, NOTIFIED, ON_THE_BOARD, publishedBy } from "./interaction-support"
import { migrateUpTo } from "./legacy"
import { ADA, errorOf, identityOf, serveMembers } from "./member-support"
import { createEmptyDatabase, MIGRATIONS_FOLDER } from "./support"

setDefaultTimeout(30_000)

const LAST_WITHOUT_ACCOUNTS = 8
const AT = "2026-01-01T00:00:00.000Z"

type Columns = Record<string, string[]>
async function columnsOf({ db }: Database): Promise<Columns> {
  const found = await db.execute<{ table: string; columns: string[] }>(sql`
    select table_name as table, json_agg(column_name order by ordinal_position) as columns
    from information_schema.columns where table_schema = 'public' group by table_name`)
  return Object.fromEntries([...found].map(({ table, columns }) => [table, columns]))
}
// The exact text of every row, in the columns that there were.
async function textOf({ db }: Database, columns: Columns): Promise<Record<string, string[]>> {
  const texts: Record<string, string[]> = {}
  for (const [table, names] of Object.entries(columns)) {
    const row = sql.join(names.map(name => sql`${sql.identifier(name)}`), sql`, `)
    const found = await db.execute<{ text: string }>(sql`select row(${row})::text as text from ${sql.identifier(table)} order by 1`)
    texts[table] = [...found].map(({ text }) => text)
  }
  return texts
}

// What people did while a preset member was chosen by hand. The services are those of today. They write one column that came
// later, which is there only meanwhile, so the upgrade starts from the tables of that version. The rows of the data sources are written as that version stored them.
async function fillHistory(database: Database) {
  const { db } = database
  await db.execute(sql`alter table ticket_resolutions add column settled_at timestamp(3) with time zone`)
  const [clock, topics] = [new ControlledClock(), createTopicStore(database)]
  await topics.add({ id: "topic-limits", key: "upload limits", name: "Upload limits", description: "How large a file may be", createdAt: AT })
  const interaction = createInteraction({
    store: createInteractionStore(database),
    beliefs: createStoredCore(database),
    deliver: async () => ({ status: "failed", failure: { code: "refused", message: "Not today", retryable: false } }),
    tagsOf: async () => ["topic-limits"],
    clock,
    attempts: 1,
    retryDelayMs: 1,
    leaseMs: 60_000,
  })
  const finding = await createFinding(database)
  const [resolved, open] = [await publishedBy(interaction, await finding.approve(NOTIFIED)), await publishedBy(interaction, await finding.approve(ON_THE_BOARD))]
  await interaction.comment(resolved.id, { personId: "alex", text: "Robin, was this meant?", mentions: ["robin"], references: [finding.beliefs.limit] })
  await interaction.comment(resolved.id, { personId: "robin", text: "It was" })
  await interaction.resolve(resolved.id, { personId: "robin", conclusion: "The web editor takes 50 MB" })
  await interaction.processResolutions()
  // Somebody who has left workspace.yaml since.
  await interaction.comment(open.id, { personId: "alex", text: "Who knows?", mentions: ["taylor"] })
  await interaction.setRead([resolved.id, open.id], "alex", true)
  await topics.setPin("topic-limits", "alex", true)
  await db.execute(sql`insert into intake_repositories (repository, enabled, access_status, collect_from, synced_to, next_sync_at) values ('example/harbor', true, 'authorized', ${AT}, ${AT}, ${AT})`)
  await db.execute(sql`insert into intake_deliveries (id, state, attempts, claimable_at) values ('delivery-1', 'pending', 0, ${AT})`)
  await db.execute(sql`insert into intake_documents (name, guidance, added_at) values ('uploads.md', true, ${AT})`)
  await db.execute(sql`insert into intake_document_versions (document, version, delivery_id, format, media_type, text, content_hash, lines, bytes, coverage, added_at)
    values ('uploads.md', 1, 'delivery-1', 'markdown', 'text/markdown', 'At most 20 MB', ${`sha256:${"0".repeat(64)}`}, 1, 13, 'The whole text.', ${AT})`)
  // PostgreSQL can store this text and not take it apart, so no migration may look inside.
  await db.insert(traceRuns).values({ runId: "run-nul", taskId: "investigate-nul", nextSequence: 1 })
  const data = { callId: "call-1", output: `An answer with ${String.fromCharCode(0)}`, failure: null, model: { model: "deepseek/simulated", usage: null } }
  await db.insert(traceEvents).values({ runId: "run-nul", sequence: 0, timestamp: AT, name: "call.ended", links: [], data })
  await db.execute(sql`alter table ticket_resolutions drop column settled_at`)
  return { resolved, open }
}

test("preset history survives the upgrade to accounts as it was, and belongs to nobody new", async () => {
  const empty = await createEmptyDatabase()
  await migrateUpTo(empty.url, LAST_WITHOUT_ACCOUNTS)
  const old = openDatabase(empty.url)
  const { resolved, open } = await fillHistory(old)
  const columns = await columnsOf(old)
  expect(columns).not.toHaveProperty("members")
  const before = await textOf(old, columns)
  for (const table of ["tickets", "ticket_turns", "ticket_resolutions", "ticket_receipts", "tag_pins", "intake_repositories", "intake_documents", "belief_revisions", "sources", "trace_events"]) {
    expect([table, before[table]!.length > 0]).toEqual([table, true])
  }
  await old.close()

  await migrateDatabase(empty.url, MIGRATIONS_FOLDER)
  const database = openDatabase(empty.url)
  try {
    const { tables } = await readMigrations()
    expect(Object.keys(await columnsOf(database)).sort()).toEqual(tables)
    expect(await textOf(database, columns)).toEqual(before)

    const { signIn, logged } = serveMembers(database)
    // Nobody has an account yet, so the history alone is there.
    const ada = await signIn(ADA)
    // The same name, and an address that looks like the preset ID.
    const alex = await signIn(identityOf("Alex Chen", "alex@example.com"))
    expect(alex.id).toMatch(/^member-/)
    expect(await alex.get("/api/members")).toMatchObject({
      members: [{ id: ada.id, role: "admin" }, { id: alex.id, name: "Alex Chen", role: "member" }],
      historical: [{ id: "alex", name: "Alex Chen" }, { id: "robin", name: "Robin Park" }, { id: "taylor", name: "taylor" }],
    })

    // The old records name who they named, and the new account owns none of them.
    const detail = await alex.get(`/api/tickets/${resolved.id}`)
    expect(detail).toMatchObject({
      discussion: [{ speaker: { id: "alex" }, mentions: [{ id: "robin" }] }, { speaker: { id: "robin" } }],
      resolution: { resolver: { id: "robin" }, conclusion: "The web editor takes 50 MB", processing: { state: "failed" } },
    })
    for (const { belief } of detail.cited) expect(belief).not.toBeNull()
    const involving = async (id: string) => (await alex.get(`/api/findings?participant=${id}`)).items.map((found: { id: string }) => found.id).sort()
    expect(await involving("alex")).toEqual([resolved.id, open.id].sort())
    expect(await involving("robin")).toEqual([resolved.id])
    expect(await involving("taylor")).toEqual([open.id])
    expect(await involving(alex.id)).toEqual([])
    expect(errorOf(await alex.call("GET", "/api/findings?participant=sam"))).toEqual([400, "invalid_input"])
    expect(errorOf(await alex.call("POST", `/api/tickets/${open.id}/comments`, { text: "Hello", mentions: ["robin"] }))).toEqual([400, "invalid_input"])
    // The receipts and the pin of the preset Alex are not theirs.
    expect(await alex.get("/api/findings/counts")).toMatchObject({ total: 2, unread: 2 })
    expect((await alex.get("/api/topics?pinned=true")).total).toBe(0)
    expect((await alex.get("/api/topics")).items).toMatchObject([{ id: "topic-limits", isPinned: false, findings: 2 }])
    expect((await alex.get("/api/integrations/github/repositories")).repositories).toMatchObject([{ repository: "example/harbor", enabled: true }])
    expect((await alex.get("/api/documents")).documents).toMatchObject([{ name: "uploads.md", guidance: true }])

    // Reading changed nothing, and what the new account does stands beside the old rows.
    expect(await textOf(database, columns)).toEqual(before)
    await alex.call("PUT", "/api/findings/read", { ticketIds: [open.id], read: true })
    expect((await alex.call("POST", `/api/tickets/${open.id}/comments`, { text: "I am new here" })).body.discussion).toMatchObject([{ speaker: { id: "alex" } }, { speaker: { id: alex.id } }])
    const after = await textOf(database, columns)
    for (const [table, texts] of Object.entries(before)) expect([table, texts.filter(text => !after[table]!.includes(text))]).toEqual([table, []])
    expect(logged).toEqual([])
  } finally {
    await database.close()
    await empty.drop()
  }
})

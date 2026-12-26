// What `serve` does in the background while the sign-in is not configured: nothing. The queue is filled before, and a
// start with the corrected settings works it off once. SIMULATED: the model, GitHub and the cognitive roles.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { CONCLUSIONS, DOCUMENTS, PULL_REQUESTS } from "../../evals/development/scenario"
import { githubDouble } from "../../scripts/github-double"
import type { Database } from "../../src/infrastructure/postgres/database"
import { createGitHubReader } from "../../src/infrastructure/github/reader"
import { compose } from "../../src/composition"
import { ControlledClock } from "../clock"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import type { ProcessOptions } from "./dispatch-process"
import { conclude, createFinding, discuss, publishedBy } from "./interaction-support"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf, spawnApp } from "./support"

setDefaultTimeout(90_000)
process.env[SIMULATED_KEY] = "sk-simulated"
const HARBOR = `${PULL_REQUESTS.webLimit.repository}#${PULL_REQUESTS.webLimit.number}`
// Longer than any interval at which the server looks for work.
const WATCHED_MS = 6_000

// Every request that a server sends to an outside service.
const prompts: string[] = []
const github = githubDouble(["webLimit"])
const asked = { github: 0 }
const vendor = Bun.serve({
  port: 0,
  async fetch(request) {
    const { messages } = (await request.json()) as { messages: { content: string }[] }
    const prompt = messages.map(({ content }) => content).join("\n")
    prompts.push(prompt)
    const content = JSON.stringify(prompt.includes("Simulated") ? { answer: "Yes" } : { beliefs: [] })
    return Response.json({ model: "served", choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } })
  },
})
const double = Bun.serve({
  port: 0,
  fetch(request) {
    asked.github++
    return github.fetch(request)
  },
})
afterAll(() => Promise.all([vendor.stop(true), double.stop(true)]))

const vendorUrl = `${vendor.url.origin}/v1`
const serve = (databaseUrl: string, environment: Record<string, string | undefined>) => {
  const simulation: ProcessOptions = { vendorUrl, githubUrl: double.url.origin, ticketUrl: "http://127.0.0.1:1" }
  return spawnApp({ DATABASE_URL: databaseUrl, BACKGROUND_WORK: "full", [SIMULATED_KEY]: "sk-simulated", SIMULATION: JSON.stringify(simulation), ...environment }, ["tests/integration/dispatch-process.ts", "serve"])
}

const TABLES = ["intake_deliveries", "intake_pull_requests", "intake_repositories", "tickets", "ticket_resolutions", "commits", "belief_revisions", "sources", "seeds", "dispatches", "candidates", "trace_runs", "trace_events"]
const contentsOf = async ({ db }: Database) =>
  Object.fromEntries(await Promise.all(TABLES.map(async table => [table, (await db.execute(sql.raw(`select to_jsonb(t) as row from ${table} t order by to_jsonb(t)::text`))).map(({ row }) => row)] as const)))

// A document that nobody read, a due repository with an earlier pull request, a conclusion that nobody admitted, and Beliefs
// that nobody investigated.
async function fillQueue(databaseUrl: string) {
  const app = await compose(
    { databaseUrl, memoryDatabaseUrl: memoryUrlOf(databaseUrl), host: "127.0.0.1", port: 0 },
    { log: () => {}, clock: new ControlledClock(Date.now()), github: createGitHubReader({ apiUrl: double.url.origin }), encoder: encoderA(), modelConfig: simulatedModels(vendorUrl) },
  )
  const { repository, mergedAt } = PULL_REQUESTS.webLimit
  await app.sources.addDocument({ name: DOCUMENTS.exception.name, content: DOCUMENTS.exception.text })
  await app.sources.addRepository(repository)
  await app.sources.backfill(repository, { since: new Date(mergedAt) })
  const finding = await createFinding(app.database)
  const ticket = await publishedBy(app.interaction, await finding.approve())
  await discuss(app.interaction, ticket.id)
  await conclude(app.interaction, ticket.id)
  return { app, ticketId: ticket.id }
}

const WRONG: [string, Record<string, string | undefined>, string][] = [
  ["the domain is missing", { GOOGLE_ALLOWED_DOMAIN: undefined }, "GOOGLE_ALLOWED_DOMAIN is required"],
  ["the first Admin is missing", { BOOTSTRAP_ADMIN_EMAIL: undefined }, "BOOTSTRAP_ADMIN_EMAIL is required while no active account of GOOGLE_ALLOWED_DOMAIN is an Admin"],
]

test.each(WRONG)("while %s, nothing outside is asked and nothing that waits changes, and the corrected start does it all once", async (_, environment, problem) => {
  const database = await createEmptyDatabase()
  const { app, ticketId } = await fillQueue(database.url)
  try {
    Object.assign(asked, { github: 0 })
    prompts.length = 0
    delete github.reads[HARBOR]
    const before = await contentsOf(app.database)

    const wrong = serve(database.url, environment)
    const url = await wrong.waitUntilListening()
    await Bun.sleep(WATCHED_MS)
    const probe = await fetch(`${url}/readyz`)
    expect([probe.status, ((await probe.json()) as any).auth]).toEqual([503, { ready: false, problems: [problem], state: "misconfigured" }])
    expect((await fetch(`${url}/api/findings`)).status).toBe(503)
    expect((await wrong.exit("SIGTERM")).code).toBe(0)
    expect([asked.github, prompts]).toEqual([0, []])
    expect(await contentsOf(app.database)).toEqual(before)

    const corrected = serve(database.url, {})
    expect((await fetch(`${await corrected.waitUntilListening()}/readyz`)).status).toBe(200)
    const progress = async () => {
      const [row] = await app.database.db.execute(sql`select
        (select count(*)::int from intake_deliveries where settled_at is not null) as deliveries,
        (select count(*)::int from ticket_resolutions where admission is not null) as conclusions,
        exists (select from dispatches where state = 'completed') and not exists (select from dispatches where state <> 'completed') as "isInvestigated"`)
      return row!
    }
    const done = { deliveries: 2, conclusions: 1, isInvestigated: true }
    for (const end = Date.now() + 40_000; Date.now() < end && !Bun.deepEquals(await progress(), done); ) await Bun.sleep(200)
    expect(await progress()).toEqual(done)
    expect((await corrected.exit("SIGTERM")).code).toBe(0)

    // Another start finds nothing of it left.
    const again = serve(database.url, {})
    await again.waitUntilListening()
    await Bun.sleep(WATCHED_MS)
    await again.exit("SIGTERM")
    const readings = (text: string) => prompts.filter(prompt => !prompt.includes("Simulated") && prompt.includes(text)).length
    expect(["Its files never pass the virus scanner", "+max_attachment_mb: 50", CONCLUSIONS.scoped.text].map(readings)).toEqual([1, 1, 1])
    expect(github.reads[HARBOR]).toBe(1)
    const found = await app.interaction.inspect(ticketId)
    expect(found).toMatchObject({ value: { intake: { admission: { status: "empty" } } } })
  } finally {
    await app.close()
    await database.drop()
  }
})

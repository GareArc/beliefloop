// REAL MODELS, REAL SERVICES. Counts which Topics the roles suggest, reuse and promote when the catalog starts empty: all
// inputs of the development scenario, in two waves with the final review after each, on a database of its own. SIMULATED:
// GitHub and the clock, which is moved ahead instead of waiting. One run of one invented story, so the numbers show what
// happens and prove no quality. The first wave took 0.9 million tokens while each role still repeated its questions, and
// nothing caps the second. Exits with 2, without a call, if the key of the profile is not set.
//
//   bun scripts/topics-cold-start.ts
import { type InvocationContext, type JudgmentRecord, outputsOf, OutputType, topicsOf, type TraceEvent, TraceEventName } from "../contracts"
import { DOCUMENTS, PULL_REQUESTS } from "../evals/development/scenario"
import { compose, DEFAULT_SETTINGS } from "../src/composition"
import { candidates } from "../src/infrastructure/postgres/schema/scheduling"
import { tags } from "../src/infrastructure/postgres/schema/topics"
import { traceRuns } from "../src/infrastructure/postgres/schema/trace"
import { createPostgresTraceStore } from "../src/infrastructure/postgres/trace-store"
import { breakDownUsage } from "../src/modules/trace"
import { systemClock } from "../src/shared/clock"
import { logToConsole } from "../src/shared/log"
import { FakeGitHub, fromScenario } from "../tests/github"
import { createEmptyDatabase, memoryUrlOf } from "../tests/integration/support"

const PENDING = 2
const REPOSITORY = PULL_REQUESTS.webLimit.repository
const WAVES = [
  { documents: ["rule"], pullRequests: ["webLimit"] },
  { documents: ["exception", "products"], pullRequests: ["importLimit", "liteRetention", "uncovered", "mobileLimit"] },
] as const

const settings = { ...DEFAULT_SETTINGS, pollMs: 200 }
let ahead = 0
const clock = { ...systemClock, now: () => new Date(Date.now() + ahead) }
const github = new FakeGitHub([])
const database = await createEmptyDatabase()
const app = await compose(
  { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
  { log: logToConsole, clock, settings, github },
)
const traces = createPostgresTraceStore(app.database)

async function eventsOfAllRuns(): Promise<TraceEvent[]> {
  const runs = await app.database.db.select({ runId: traceRuns.runId }).from(traceRuns)
  return (await Promise.all(runs.map(({ runId }) => traces.findRun(runId)))).flatMap(found => found?.events ?? [])
}
const callsOf = (events: TraceEvent[], operation: string) => events.filter(({ name, data }) => name === TraceEventName.CallStarted && (data as { operation?: string }).operation === operation).length

async function report(wave: number) {
  const events = await eventsOfAllRuns()
  const actors = new Map(events.flatMap(({ name, runId, data }) => (name === TraceEventName.RunStarted ? [[runId, (data as unknown as { invocation: InvocationContext }).invocation.actor.kind] as const] : [])))
  const staged = await app.database.db.select().from(candidates)
  const questions = events.flatMap(({ name, runId, data }) => {
    if (name !== TraceEventName.JudgmentRecorded) return []
    const record = data as unknown as JudgmentRecord
    return outputsOf(record, OutputType.Review).map(({ position, output }) => ({
      role: actors.get(runId),
      state: staged.find(row => row.operationId === record.operationId && row.resultIndex === position.resultIndex && row.outputIndex === position.outputIndex)?.state,
      question: output.intent.question,
      topics: topicsOf(record, position),
    }))
  })
  const stored = await app.database.db.select().from(tags)
  const { findings } = await app.interaction.list({ limit: 200 })
  const support = stored.map(({ id, name, description }) => ({ id, name, description, findings: findings.filter(({ ticket }) => ticket.tags.includes(id)).length }))
  const proposals = questions.flatMap(({ topics }) => topics)
  const totals = {
    questions: questions.length,
    questionsWithoutTopic: questions.filter(({ topics }) => topics.length === 0).length,
    published: findings.length,
    proposedNew: proposals.filter(proposal => "name" in proposal).length,
    proposedExisting: proposals.filter(proposal => "tagId" in proposal).length,
    tags: stored.length,
    active: (await app.topics.activeIds()).length,
    topicSearches: callsOf(events, "topics.search"),
    topicReads: callsOf(events, "topics.get"),
  }
  const usage = Object.fromEntries([...new Set(actors.values())].map(role => [role, breakDownUsage(events.filter(({ runId }) => actors.get(runId) === role))]))
  console.log(JSON.stringify({ step: "topics", wave, totals, questions, tags: support, usage }, null, 2))
}

try {
  if (app.models.missingSecrets.length > 0) {
    console.log(`PENDING: no live call was made. Set ${app.models.missingSecrets.join(", ")} and run this command again.`)
    process.exitCode = PENDING
  } else {
    await app.sources.addRepository(REPOSITORY)
    for (const [index, wave] of WAVES.entries()) {
      for (const name of wave.documents) await app.sources.addDocument({ name: DOCUMENTS[name].name, content: DOCUMENTS[name].text, guidance: DOCUMENTS[name].guidance })
      github.pullRequests.push(...wave.pullRequests.map(name => fromScenario(name)))
      await app.sources.backfill(REPOSITORY)
      await app.sources.drain()
      await app.investigations.runtime.drain()
      ahead += settings.candidates.quietMs
      await app.investigations.runtime.drain()
      await report(index + 1)
    }
  }
} finally {
  await app.investigations.runtime.stop()
  await app.close()
  await database.drop()
}

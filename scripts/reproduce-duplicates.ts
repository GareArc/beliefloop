// REAL MODELS, REAL SERVICES. The development scenario once from end to end on a database of its own, with everything that
// a normal start binds: a document and a merged pull request come in, the Investigator and the Skeptic look into them, the
// questions wait for their quiet window and the final review, and what is approved becomes a Ticket. Two invented people
// discuss the first Ticket and one resolves it. The Human Provider reads the conclusion, and a later pull request departs
// from it. It ends with one round of exploration. SIMULATED: GitHub, the people, and the clock, which is moved ahead
// instead of waiting. It judges nothing and proves nothing: read what it prints. Not part of any evaluation.
//
//   bun run investigate:demo [--fix] [--empty]
//
// `--fix` merges a fix during the quiet window. `--empty` resolves with a conclusion that states nothing.
// Exits with 2, without a call, if the key of the profile is not set.
import { parseArgs } from "node:util"
import { type ActorKind, type Belief, type BeliefRef, type JudgmentRecord, OutputType, ReadStatus, type InvocationContext, type TraceEvent, TraceEventName } from "../contracts"
import { CONCLUSIONS, DISCUSSION, DOCUMENTS, PULL_REQUESTS } from "../evals/development/scenario"
import { compose, DEFAULT_SETTINGS } from "../src/composition"
import { candidates } from "../src/infrastructure/postgres/schema/scheduling"
import { traceRuns } from "../src/infrastructure/postgres/schema/trace"
import { createPostgresTraceStore } from "../src/infrastructure/postgres/trace-store"
import { breakDownUsage } from "../src/modules/trace"
import { systemClock } from "../src/shared/clock"
import { logToConsole } from "../src/shared/log"
import { FakeGitHub, fromScenario } from "../tests/github"
import { createEmptyDatabase, memoryUrlOf } from "../tests/integration/support"

const PENDING = 2
const REPOSITORY = PULL_REQUESTS.webLimit.repository
const { values } = parseArgs({ options: { fix: { type: "boolean", default: false }, empty: { type: "boolean", default: false } } })
const conclusion = values.empty ? CONCLUSIONS.empty : CONCLUSIONS.scoped

const settings = { ...DEFAULT_SETTINGS, pollMs: 200 }
let ahead = 0
const clock = { ...systemClock, now: () => new Date(Date.now() + ahead) }
let running = 0
let explored = false
const database = await createEmptyDatabase()
const github = new FakeGitHub([fromScenario("webLimit")])
const app = await compose(
  { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
  {
    log(event, fields) {
      if (event === "attempt_started") running += 1
      if (event === "attempt_settled") running -= 1
      if (event === "exploration_started") explored = true
      logToConsole(event, fields)
    },
    clock,
    settings,
    github,
  },
)
const { core, interaction, sources, investigations } = app
const store = createPostgresTraceStore(app.database)

const show = (step: string, content: object) => console.log(JSON.stringify({ step, ...content }, null, 2))

async function claimOf(ref: BeliefRef) {
  const found = await core.get(ref)
  return found.status === ReadStatus.Ok ? found.value.belief.claim : `${found.status}: ${ref.belief_id}`
}
const claimsOf = (refs: BeliefRef[]) => Promise.all(refs.map(claimOf))
const describe = ({ kind, claim, scope }: Belief) => ({ kind, claim, scope })

async function eventsOfAllRuns(): Promise<TraceEvent[]> {
  const runs = await app.database.db.select({ runId: traceRuns.runId }).from(traceRuns)
  return (await Promise.all(runs.map(({ runId }) => store.findRun(runId)))).flatMap(found => found?.events ?? [])
}

let watermark = 0
// What the last step added to the Belief Space.
async function newBeliefs() {
  const commits = await core.read({ after: watermark, limit: 1_000 })
  watermark = commits.at(-1)?.commit.watermark ?? watermark
  return commits.flatMap(({ revisions }) => revisions.map(describe))
}

async function admit(step: string) {
  const result = await sources.drain()
  show(step, { result, beliefs: await newBeliefs() })
}
async function merge(name: keyof typeof PULL_REQUESTS) {
  github.pullRequests.push(fromScenario(name))
  await sources.backfill(REPOSITORY)
  await admit(`merged pull request ${name}`)
}

async function investigate(step: string) {
  const result = await investigations.runtime.drain()
  const rows = await app.database.db.select().from(candidates)
  const events = await eventsOfAllRuns()
  const questions = await Promise.all(
    rows.map(async ({ operationId, resultIndex, outputIndex, state, round, reason, dependencies }) => {
      const judgment = events.find(({ name, data }) => name === TraceEventName.JudgmentRecorded && (data as unknown as JudgmentRecord).operationId === operationId)
      const output = (judgment?.data as unknown as JudgmentRecord).results[resultIndex]?.outputs[outputIndex]
      const question = output?.type === OutputType.Review ? { classification: output.classification, question: output.intent.question } : {}
      return { operationId, state, round, reason, ...question, about: await claimsOf(dependencies) }
    }),
  )
  show(step, { result, beliefs: await newBeliefs(), questions })
}
async function review(step: string) {
  ahead += settings.candidates.quietMs
  logToConsole("clock_moved", { aheadMs: ahead })
  await investigate(step)
}

async function run() {
  const { rule } = DOCUMENTS
  await sources.addDocument({ name: rule.name, content: rule.text, guidance: rule.guidance })
  await admit("background rule")
  await sources.addRepository(REPOSITORY)
  await sources.backfill(REPOSITORY)
  await admit("merged pull request webLimit")
  await investigate("investigation, questions still private")
  if (values.fix) {
    await merge("webFix")
    await investigate("investigation of the fix")
  }
  await review("final review after the quiet window")

  const [first] = (await interaction.list()).findings
  if (first) {
    const { ticket } = first
    for (const { speaker, text } of DISCUSSION) await interaction.comment(ticket.id, { personId: speaker, text })
    const { status } = await interaction.resolve(ticket.id, { personId: conclusion.resolver, conclusion: conclusion.text })
    show("resolution", { question: ticket.question, status, conclusion: conclusion.text, intake: await interaction.processResolutions(), beliefs: await newBeliefs() })
    await investigate("investigation of the answer")
    await merge("mobileLimit")
    await investigate("investigation of the later change")
    await review("final review of the later questions")
    const traced = await investigations.reader.resolve({ ticketId: ticket.id })
    show("trace of the first Ticket", {
      sources: traced.sources.map(({ origin }) => origin.location),
      beliefs: traced.beliefs.map(describe),
      reuse: await Promise.all(traced.reuse.map(async use => ({ ...use, belief: await claimOf(use.belief) }))),
      unavailable: traced.unavailable,
      runs: new Set(traced.events.map(({ runId }) => runId)).size,
    })
  } else show("no Ticket", { note: "Nothing was approved, so there is nothing to discuss." })

  await explore()
  await usage()
}

// Without any new input, as the server would after six hours. Only the timer explores, so this starts it.
async function explore() {
  ahead += settings.exploration.everyMs
  logToConsole("clock_moved", { aheadMs: ahead })
  const until = Date.now() + 2 * settings.limits.timeoutMs
  investigations.runtime.start()
  while (!(explored && running === 0) && Date.now() < until) await Bun.sleep(settings.pollMs)
  await review("exploration without new input, and its review")
}

// Tokens by the role that acted and the model. A call that reported nothing counts as unknown.
async function usage() {
  const events = await eventsOfAllRuns()
  const roleOf = new Map(events.flatMap(({ name, runId, data }) => (name === TraceEventName.RunStarted ? [[runId, (data as unknown as { invocation: InvocationContext }).invocation.actor.kind] as const] : [])))
  const roles = [...new Set(roleOf.values())] as ActorKind[]
  show("usage", Object.fromEntries(roles.map(role => [role, breakDownUsage(events.filter(({ runId }) => roleOf.get(runId) === role))])))
}

try {
  if (app.models.missingSecrets.length > 0) {
    console.log(`PENDING: no live call was made. Set ${app.models.missingSecrets.join(", ")} and run this command again.`)
    process.exitCode = PENDING
  } else await run()
} finally {
  await investigations.runtime.stop()
  await app.close()
  // OBSERVATION ONLY: both databases are kept for the export. `clock_moved` in the log says how far the clock was ahead.
  console.log(JSON.stringify({ time: new Date().toISOString(), event: "database_kept", name: new URL(database.url).pathname.slice(1) }))
}

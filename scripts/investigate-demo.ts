// REAL MODEL, NO REVIEW. One small invented scenario from end to end on a database of its own: the real
// Providers admit a handbook page, a person's decision and earlier code, then one change arrives and the real
// Investigator looks into it. Its questions stay private candidates, because nothing here waits for their quiet
// window, so the reviewer and the Tickets are doubles that are never reached. It judges nothing and proves nothing: read
// what it prints. Not part of any evaluation.
//
//   bun run investigate:demo [--tokens <n>] [--calls <n>]
//
// The limits are those of the application unless given. Exits with 2, without a call, if the key of the profile is not set.
import { parseArgs } from "node:util"
import { ActorKind, AdmissionStatus, type AdmissionResult, OutputType, outputsOf, ReadStatus } from "../contracts"
import { compose, DEFAULT_SETTINGS } from "../src/composition"
import { createPostgresTraceStore } from "../src/infrastructure/postgres/trace-store"
import { OUTCOME, PLAN } from "../src/modules/investigation"
import { breakDownUsage, createTraceReader } from "../src/modules/trace"
import { createCanonicalStores } from "../src/infrastructure/postgres/canonical-stores"
import { logToConsole } from "../src/shared/log"
import { RecordingTickets, simulatedReviewer } from "../tests/doubles/tickets"
import { createEmptyDatabase, memoryUrlOf } from "../tests/integration/support"
import { wireIngestion } from "./ingestion"

const PENDING = 2
const TASK = "investigate-demo"
const AUTHOR = { kind: ActorKind.Human, id: "security-lead" }

const HANDBOOK = `# Sessions
Signed-in sessions end after 30 minutes without activity in every staff application.
Support tools show a customer's full address only after a second sign-in.
`
const DECISION = "The packing kiosks in the warehouse stay signed in for one shift of 12 hours. This holds only for packing kiosks."
const EARLIER = `diff --git a/kiosk/session.yaml b/kiosk/session.yaml
--- /dev/null
+++ b/kiosk/session.yaml
@@ -0,0 +1,2 @@
+app: packing-kiosk
+idle_timeout: 12h
`
const CHANGE = `diff --git a/support-console/session.yaml b/support-console/session.yaml
--- a/support-console/session.yaml
+++ b/support-console/session.yaml
@@ -1,2 +1,2 @@
 app: support-console
-idle_timeout: 30m
+idle_timeout: 12h
`

const { values } = parseArgs({ options: { tokens: { type: "string" }, calls: { type: "string" } } })
const tokens = values.tokens ? Number(values.tokens) : undefined
const { limits } = DEFAULT_SETTINGS
const settings = {
  ...DEFAULT_SETTINGS,
  limits: {
    ...limits,
    tokensForOneSeed: tokens ?? limits.tokensForOneSeed,
    tokensForManySeeds: tokens ?? limits.tokensForManySeeds,
    modelCalls: values.calls ? Number(values.calls) : limits.modelCalls,
  },
}

const database = await createEmptyDatabase()
const tickets = new RecordingTickets()
const app = await compose(
  { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
  { log: logToConsole, settings, bindServices: ({ memory }) => ({ reviewer: simulatedReviewer(memory.read), publisher: tickets, tickets }) },
)
try {
  if (app.models.missingSecrets.length > 0) {
    console.log(`PENDING: no live call was made. Set ${app.models.missingSecrets.join(", ")} and run this command again.`)
    process.exitCode = PENDING
  } else await run()
} finally {
  await app.close()
  await database.drop()
}

function admitted(result: AdmissionResult) {
  if (result.status !== AdmissionStatus.Admitted) throw new Error(`A Provider did not admit its signal: ${JSON.stringify(result)}`)
  return result.commit.changes.map(({ after }) => after)
}

async function run() {
  const { ingestion } = wireIngestion(app)
  const pullRequest = (number: number, diff: string) => ({ repository: "example/shop", number, headRevision: `r${number}`, coverage: "The complete diff.", diff })
  await Promise.all([
    ingestion.text.deliver({ location: "handbook/sessions.md", version: "v7", mediaType: "text/markdown", coverage: "The complete page.", content: HANDBOOK }).then(admitted),
    ingestion.human.deliver({ submissionId: "demo-decision", author: AUTHOR, turns: [{ speaker: AUTHOR, text: DECISION }] }).then(admitted),
    ingestion.pullRequest.deliver(pullRequest(1, EARLIER)).then(admitted),
  ])
  const seeds = admitted(await ingestion.pullRequest.deliver(pullRequest(2, CHANGE)))
  await app.investigations!.investigate(TASK, seeds)

  const store = createPostgresTraceStore(app.database)
  const events = (await Promise.all((await store.runsOf(TASK)).map(runId => store.findRun(runId)))).flatMap(run => run?.events ?? [])
  const recorded = (operation: string) => {
    const start = events.map(({ data }) => data as any).find(data => data.operation === operation)
    return { input: start?.input, output: events.map(({ data }) => data as any).find(data => data.callId === start?.callId && "output" in data)?.output }
  }
  const reader = createTraceReader({ store, facts: createCanonicalStores(app.database), tickets })
  const judgment = await reader.findJudgment(TASK)
  if (judgment.status !== ReadStatus.Ok) throw new Error("No judgment was recorded")
  const { record } = judgment.value
  console.log(JSON.stringify({ plan: recorded(PLAN).output, outcome: recorded(OUTCOME) }, null, 2))
  console.log(JSON.stringify({ results: record.results }, null, 2))
  logToConsole("investigate_demo_ended", {
    simulated: ["Reviewer (M5)", "Tickets (M6)"],
    seeds: seeds.length,
    inferences: outputsOf(record, OutputType.Inferred).length,
    questions: outputsOf(record, OutputType.Review).map(({ output }) => ({ delivery: output.intent.delivery, question: output.intent.question })),
    usage: breakDownUsage(events),
  })
}

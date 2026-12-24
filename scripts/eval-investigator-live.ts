// REAL MODEL, REAL EXTRACTION, SIMULATED REVIEW DESK. The whole path once, with nothing replayed: Providers, Lifecycle,
// Commit Log, Memory, Runtime dispatch, Investigator, recorded Judgment, completion and publication. Runtime chooses the
// Seeds and forms the units. The inputs are the refund captures of evals/investigator/inputs.json. It judges nothing: read
// what it prints. `STANDS_FOR` says what the double shows and what T11 still has to build.
//
//   bun run eval:investigator:live --out <file> [--limits default|enlarged]
//
// Exits without a call: with 2 if the key of a profile is not set, and with 3 if the checkout has no Investigator.
import { parseArgs } from "node:util"
import { ActorKind, type AdmissionResult, AdmissionStatus, type BeliefRef, beliefKey, type CognitiveRead, type Investigator, type ModelGateway, OutputType, ReadStatus, SeedStatus } from "../contracts"
import { compose, DEFAULT_SETTINGS } from "../src/composition"
import { createPostgresTraceStore } from "../src/infrastructure/postgres/trace-store"
import { breakDownUsage } from "../src/modules/trace"
import { RecordingReviewDesk } from "../tests/doubles/interaction"
import { createEmptyDatabase, memoryUrlOf } from "../tests/integration/support"
import { wireIngestion } from "./ingestion"

const { values } = parseArgs({ options: { out: { type: "string" }, limits: { type: "string", default: "enlarged" } } })
if (!values.out) throw new Error("--out <file> is required")
const enlarged = { tokensForOneSeed: 60_000, tokensForManySeeds: 150_000, modelCalls: 14, timeoutMs: 600_000 }
const settings = { ...DEFAULT_SETTINGS, limits: { ...DEFAULT_SETTINGS.limits, ...(values.limits === "enlarged" && enlarged) } }

type Input = { id: string; location: string; version: string; media_type: string; repository: string; number: number; head_revision: string; coverage: string; lines: string[]; text: string }
const { captures } = (await Bun.file(new URL("../evals/investigator/inputs.json", import.meta.url)).json()) as { captures: Input[] }
const input = (id: string) => captures.find(capture => capture.id === id)!

// T10 adds it. The path is computed so that this file also compiles without it.
type InvestigationModule = { OUTCOME: string; createInvestigator(ports: { read: CognitiveRead; gateway: ModelGateway }): Investigator }
const investigation = (await import(["..", "src", "modules", "investigation", "index.ts"].join("/")).catch(() => null)) as InvestigationModule | null
if (!investigation) {
  console.error("PENDING: this checkout has no createInvestigator in src/modules/investigation. Merge T10.")
  process.exit(3)
}
const { OUTCOME, createInvestigator } = investigation

// Written into the result, so that nobody reads more into it.
const STANDS_FOR = {
  shown: [
    "Every published Review reached the desk with its question, target, delivery and grounds. An Alert can show that Review.",
    "One typed feedback submission went once through the real Human Provider and became ordinary Beliefs that a later Judgment can retrieve.",
  ],
  notShown: [
    "Alerts, the feed, a Conversation and an explicit confirmation do not exist here. T11 has to build them.",
    "No person took part. The script wrote the submission, so it shows nothing about how people discuss, confirm or correct.",
    "A closed Review or a delivered submission is no evidence of learning. Only a later Judgment that adopts the new Beliefs is.",
  ],
  transitional: "The submission names its Review (HumanSignal.reviewId), and a Review has a state. Both belong to the present contract, which T11 changes.",
}

const problems: string[] = []
const log = (event: string, fields?: object) => {
  if (/failed|unavailable|halted|not_/.test(event)) problems.push(`${event} ${JSON.stringify(fields ?? {})}`)
}
const database = await createEmptyDatabase()
const desk = new RecordingReviewDesk()
const app = await compose(
  { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
  { log, settings, bindServices: () => ({ desk, investigator: { investigate: (unit, context) => investigator.investigate(unit, context) } }) },
)
const investigator = createInvestigator({ read: app.memory.read, gateway: app.models.generation(ActorKind.Investigator) })
const steps: Record<string, unknown>[] = []
try {
  if (app.models.missingSecrets.length > 0) {
    console.error(`PENDING: no live call was made. Set ${app.models.missingSecrets.join(", ")}.`)
    process.exitCode = 2
  } else await run()
} finally {
  await app.close()
  await database.drop()
}

async function run() {
  const { ingestion, usageOf } = wireIngestion(app, log)
  const store = createPostgresTraceStore(app.database)
  const known = new Set<string>()

  const admitted = async (taskId: string, result: AdmissionResult) => {
    if (result.status !== AdmissionStatus.Admitted) throw new Error(`${taskId}: ${JSON.stringify(result)}`)
    return { taskId, beliefs: result.commit.changes.length, usage: await usageOf(taskId) }
  }
  const text = async (id: string) => {
    const { location, version, media_type: mediaType, coverage, lines } = input(id)
    const signal = { location, version, mediaType, coverage, content: `${lines.join("\n")}\n` }
    return admitted(await ingestion.text.taskIdOf(signal), await ingestion.text.deliver(signal))
  }
  const pullRequest = async (id: string) => {
    const { repository, number, head_revision: headRevision, coverage, lines } = input(id)
    const signal = { repository, number, headRevision, coverage, diff: `${lines.join("\n")}\n` }
    return admitted(await ingestion.pullRequest.taskIdOf(signal), await ingestion.pullRequest.deliver(signal))
  }

  // Lets Runtime dispatch and finish whatever the Commit Log holds, and describes every task that it ran.
  async function drain(step: string, deliveries: unknown[]) {
    const started = performance.now()
    const outcome = await app.investigations!.runtime.drain()
    const ms = Math.round(performance.now() - started)
    const rows = await app.database.db.execute<{ task: string }>("select task_id as task from dispatches order by task_id")
    const tasks = []
    for (const { task } of rows) {
      if (known.has(task)) continue
      known.add(task)
      const events = (await Promise.all((await store.runsOf(task)).map(runId => store.findRun(runId)))).flatMap(found => found?.events ?? [])
      const data = events.map(event => event.data as Record<string, any>)
      const end = data.find(({ operation }) => operation === OUTCOME)
      const recorded = events.find(({ name }) => name === "judgment.recorded")?.data as { results: any[] } | undefined
      const reviews = await desk.findByOperation(task)
      const commit = await app.core.findCommit(task)
      tasks.push({
        task,
        termination: end?.input?.termination ?? null,
        limit: end?.input?.limit ?? null,
        rounds: end?.input?.rounds ?? null,
        results: await Promise.all(
          (recorded?.results ?? []).map(async result => ({
            seed: await claimOf(result.seed),
            status: result.status,
            ...(result.status === SeedStatus.Unresolved && { reason: result.reason }),
            ...(result.basis && { basis: await describe(result.basis) }),
            outputs: await Promise.all(
              result.outputs.map(async (output: any) =>
                output.type === OutputType.Inferred
                  ? { inferred: output.draft.claim, state: output.draft.state, confidence: output.draft.confidence, basis: await describe(output.draft.basis) }
                  : { question: output.intent.question, delivery: output.intent.delivery, reason: output.intent.reason, ...(output.basis && { basis: await describe(output.basis) }) },
              ),
            ),
          })),
        ),
        commit: commit.status === ReadStatus.Ok ? { watermark: commit.value.watermark, actor: commit.value.actor.kind, created: commit.value.changes.length } : null,
        reviews: reviews.status === ReadStatus.Ok ? reviews.value.map(({ id, delivery, question }) => ({ id, delivery, question })) : [],
        tools: Object.fromEntries(Object.entries(Object.groupBy(data.filter(({ operation }) => String(operation).startsWith("read.")), ({ operation, input }) => (operation === "read.invoke" ? `invoke ${input.capability}` : operation))).map(([name, calls]) => [name, calls!.length])),
        usage: breakDownUsage(events),
      })
    }
    const watermark = (await app.core.snapshot()).watermark
    steps.push({ step, deliveries, drained: outcome, ms, watermark, memory: await app.memory.read.waitFor(watermark, 0), tasks })
    const asked = tasks.flatMap(({ reviews }) => reviews.map(({ question }) => question))
    console.error(`${step}: ${JSON.stringify(outcome)}, ${tasks.length} tasks, ${asked.length} questions, ${Math.round(ms / 1000)} s`)
    return tasks
  }

  await drain("background: the handbook page and the web desk", await Promise.all([text("R-1"), text("R-2")]))
  const phone = await drain("the phone desk change comes in", [await pullRequest("R-3")])

  // SIMULATED feedback submission about the first question on the phone desk: the whole typed transcript, sent once.
  const review = (await Promise.all(phone.map(({ task }) => desk.findByOperation(task)))).flatMap(found => (found.status === ReadStatus.Ok ? found.value : [])).at(0)
  const author = { kind: ActorKind.Human, id: "head-of-support" }
  const statement = { speaker: author, text: input("F-2").text }
  const signal = review
    ? { submissionId: "live-submission", author, reviewId: review.id, target: review.target, turns: [{ speaker: { kind: ActorKind.Investigator, id: "investigator" }, text: review.question }, statement] }
    : { submissionId: "live-submission", author, turns: [statement] }
  const delivered = await admitted(await ingestion.human.taskIdOf(signal), await ingestion.human.deliver(signal))
  await drain(review ? "a simulated feedback submission about the question comes in" : "a simulated Teach comes in, because nothing was asked", [delivered])
  await drain("the market stall change comes in", [await pullRequest("R-4")])
  console.error(`This does not show: ${STANDS_FOR.notShown.join(" ")}`)
  await Bun.write(values.out!, `${JSON.stringify({ stands_for: STANDS_FOR, limits: settings.limits, problems, steps }, null, 2)}\n`)

  async function claimOf(ref: BeliefRef) {
    const read = await app.core.get(ref)
    return read.status === ReadStatus.Ok ? { ref: beliefKey(ref), kind: read.value.belief.kind, claim: read.value.belief.claim } : { ref: beliefKey(ref) }
  }
  async function describe(basis: { premise_refs: BeliefRef[]; source_refs: { source_id: string; locator?: string }[]; reason: string }) {
    return { reason: basis.reason, premises: await Promise.all(basis.premise_refs.map(claimOf)), sources: basis.source_refs.map(({ source_id, locator }) => `${source_id} ${locator ?? "whole"}`) }
  }
}

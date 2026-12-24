// Admits one authorized signal through its Provider: background text, a sanitized pull request diff, or a Teach.
// Uses the real Lifecycle, the generation profile bound to Providers in models.yaml, the Runner and Trace.
//
//   bun run ingest text --file <path> --location <where> --coverage <what was captured> [--version <v>] [--media-type text/markdown]
//   bun run ingest pull-request --file <diff> --repository <name> --number <n> --head-revision <rev> --coverage <what>
//   bun run ingest teach --submission <id> --author <kind>:<id> (--content <text> | --turns <turns.json>) [--review <id> --target <belief>@<revision>]
//
// `--content` is a standalone statement: one turn by the author. `--turns` names a JSON array of { speaker, text } turns,
// each with optional `references` to exact Beliefs, earliest first, whose final turn is the author's. An Answer (--review) needs the question as an earlier turn.
//
// Needs DATABASE_URL, MEMORY_DATABASE_URL and the key of the profile. Prints the admission result and the usage of its runs. Exits with 0 when
// the signal was admitted or legitimately empty, and with 1 otherwise.
import { parseArgs } from "node:util"
import { ActorKind, type AdmissionResult, AdmissionStatus, BeliefRef, type HumanSignal, type Id, type JsonValue, TraceEventName } from "../contracts"
import { type Application, compose } from "../src/composition"
import { createPostgresTraceStore } from "../src/infrastructure/postgres/trace-store"
import { createIngestion, type Ingestion } from "../src/modules/ingestion"
import { breakDownUsage, createTraceRecorder, type UsageLine } from "../src/modules/trace"
import { createRunner } from "../src/runtime/runner"
import { loadConfig } from "../src/shared/config"
import { type Log, logToConsole } from "../src/shared/log"

const GRACE_MS = 2_000

// Builds the Ingestion module from the application's parts. The Runner records every run in PostgreSQL.
export function wireIngestion(app: Application, log: Log) {
  const store = createPostgresTraceStore(app.database)
  const now = () => app.clock.now()
  const runner = createRunner({
    clock: app.clock,
    log,
    graceMs: GRACE_MS,
    recorderOf: run => createTraceRecorder({ store, now }, run),
  })
  const ingestion = createIngestion({ lifecycle: app.core, gateway: app.models.generation(ActorKind.Provider), runner, now })
  // Model usage of every run of one operation, by model, operation and purpose. Unknown counts stay unknown.
  async function usageOf(operationId: Id): Promise<UsageLine[]> {
    const runs = await Promise.all((await store.runsOf(operationId)).map(runId => store.findRun(runId)))
    return breakDownUsage(runs.flatMap(run => run?.events ?? []))
  }
  // The profile and actual model of every model call of one operation, in order, as the gateway recorded them. A repair
  // call also shows the problems that the Provider found in the answer before it, which are the Provider's own words.
  async function callsOf(operationId: Id): Promise<{ profile: string; model: string; purpose: string | null; problems?: string }[]> {
    const runs = await Promise.all((await store.runsOf(operationId)).map(runId => store.findRun(runId)))
    return runs.flatMap(run =>
      (run?.events ?? []).flatMap(({ name, data }) => {
        const { model, input } = data as {
          model?: { profile?: string; model?: string; purpose?: string | null }
          input?: { messages?: { role: string; content: unknown }[] }
        }
        if (name !== TraceEventName.CallStarted || !model?.profile) return []
        const call = { profile: model.profile, model: model.model ?? "unknown", purpose: model.purpose ?? null }
        const last = input?.messages?.at(-1)
        const problems = model.purpose === "repair" && last?.role === "user" ? String(last.content).split("\n\n")[0] : undefined
        return [{ ...call, ...(problems && { problems }) }]
      }),
    )
  }
  // What became of every candidate that a Pull Request delivery extracted, or null if it recorded nothing.
  async function groundingOf(operationId: Id): Promise<JsonValue> {
    const events = await eventsOf(operationId)
    const calls = events.filter(({ data }) => (data as { operation?: string }).operation === "ingestion.grounding")
    const last = (calls.at(-1)?.data as { callId: string } | undefined)?.callId
    const end = events.find(({ name, data }) => name === TraceEventName.CallEnded && (data as { callId: string }).callId === last)
    return (end?.data as { output: JsonValue } | undefined)?.output ?? null
  }
  // Every recorded event of one operation, for diagnosis outside git: it holds the model's raw answers.
  async function eventsOf(operationId: Id) {
    const runs = await Promise.all((await store.runsOf(operationId)).map(runId => store.findRun(runId)))
    return runs.flatMap(run => run?.events ?? [])
  }
  return { ingestion, usageOf, callsOf, groundingOf, eventsOf }
}

const parseTarget = (value: string) => {
  const [belief_id, revision] = value.split("@")
  return BeliefRef.parse({ belief_id, revision: Number(revision) })
}

async function deliver(ingestion: Ingestion, [command, ...argv]: string[]): Promise<{ taskId: Id; result: AdmissionResult }> {
  const options = {
    file: { type: "string" },
    location: { type: "string" },
    version: { type: "string" },
    "media-type": { type: "string" },
    coverage: { type: "string" },
    repository: { type: "string" },
    number: { type: "string" },
    "head-revision": { type: "string" },
    submission: { type: "string" },
    author: { type: "string" },
    content: { type: "string" },
    turns: { type: "string" },
    review: { type: "string" },
    target: { type: "string" },
  } as const
  const { values } = parseArgs({ args: argv, options })
  const read = async () => (values.file ? Bun.file(values.file).text() : "")
  if (command === "text") {
    const signal = {
      location: values.location!,
      version: values.version,
      mediaType: values["media-type"],
      coverage: values.coverage!,
      content: await read(),
    }
    return { taskId: await ingestion.text.taskIdOf(signal), result: await ingestion.text.deliver(signal) }
  }
  if (command === "pull-request") {
    const signal = {
      repository: values.repository!,
      number: Number(values.number),
      headRevision: values["head-revision"]!,
      coverage: values.coverage!,
      diff: await read(),
    }
    return { taskId: await ingestion.pullRequest.taskIdOf(signal), result: await ingestion.pullRequest.deliver(signal) }
  }
  if (command === "teach") {
    const [kind, id] = (values.author ?? "").split(":")
    const author = { kind, id }
    const turns = values.turns ? await Bun.file(values.turns).json() : [{ speaker: author, text: values.content }]
    const signal = {
      submissionId: values.submission!,
      author,
      turns,
      ...(values.review && { reviewId: values.review }),
      ...(values.target && { target: parseTarget(values.target) }),
    } as HumanSignal
    return { taskId: await ingestion.human.taskIdOf(signal), result: await ingestion.human.deliver(signal) }
  }
  throw new Error("Use one of: text, pull-request, teach")
}

if (import.meta.main) {
  const app = await compose(loadConfig(process.env), { log: logToConsole })
  try {
    const { ingestion, usageOf, callsOf, groundingOf } = wireIngestion(app, logToConsole)
    const { taskId, result } = await deliver(ingestion, process.argv.slice(2))
    logToConsole("ingested", {
      taskId,
      result,
      // Admitted does not mean complete: this names the candidates that were omitted.
      grounding: await groundingOf(taskId).catch(() => null),
      calls: await callsOf(taskId).catch(() => null),
      usage: await usageOf(taskId).catch(() => null),
    })
    process.exitCode = result.status === AdmissionStatus.Admitted || result.status === AdmissionStatus.Empty ? 0 : 1
  } finally {
    await app.close()
  }
}

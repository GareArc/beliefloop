// REAL MODEL, INVENTED RECORDS. Compares two policies on the development cases of evals/skeptic: the Investigator alone,
// where every question would be published, and the Investigator with the Skeptic, which looks for conflicts itself and
// makes the final review. Both start from the same frozen cognition, and the review sees the questions of the same
// judgments. See evals/skeptic/README.md.
//
//   bun run eval:skeptic run --out <dir> [--runs 3] [--only <case>,<case>] [--parallel 3]
//   bun run eval:skeptic score --out <dir>
//
// Every run gets a database of its own and drops it. `--out` belongs outside the repository, because the recorded events
// hold the raw answers of the model. Exits with 2, without a call, if the key of the profile is not set.
import { mkdir, readdir } from "node:fs/promises"
import { parseArgs } from "node:util"
import {
  type ActorKind as Kind,
  ActorKind,
  beliefKey,
  type BeliefRef,
  type CandidateReview,
  Classification,
  type Commit,
  createsOf,
  type EmbeddingModel,
  evidenceOf,
  type ExecutionContext,
  type InvocationContext,
  MutationStatus,
  type Mutation,
  MutationType,
  outputsOf,
  OutputType,
  type PreparedSource,
  type RecordedJudgment,
  reviewTarget,
  type RunBudget,
  ReadStatus,
  type TraceEvent,
} from "../contracts"
import { type Capture, type Case, type CaseRun, Cases, Expectations, type Finding, Proposer, scoreArms, scoreDispositions } from "../evals/skeptic/evaluation"
import { type Application, compose } from "../src/composition"
import { createModels, parseModelConfig } from "../src/infrastructure/models"
import { createCanonicalStores } from "../src/infrastructure/postgres/canonical-stores"
import { createPostgresTraceStore } from "../src/infrastructure/postgres/trace-store"
import { createCandidateReviewer, createInvestigator, createSkeptic, REVIEW } from "../src/modules/investigation"
import { breakDownUsage, createTraceReader, createTraceRecorder, traceReads } from "../src/modules/trace"
import { createRunner } from "../src/runtime/runner"
import { systemClock } from "../src/shared/clock"
import { RecordingReviewDesk } from "../tests/doubles/interaction"
import { createEmptyDatabase, memoryUrlOf } from "../tests/integration/support"
import { indexCorpus } from "./joint-corpus"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, runs: { type: "string", default: "3" }, only: { type: "string" }, parallel: { type: "string", default: "3" } },
})
const DISCOVERY: RunBudget = { maxTokens: 60_000, maxModelCalls: 8, timeoutMs: 300_000 }
const FINAL_REVIEW: RunBudget = { maxTokens: 40_000, maxModelCalls: 6, timeoutMs: 300_000 }

const load = async (name: string): Promise<unknown> => Bun.file(new URL(`../evals/skeptic/${name}.json`, import.meta.url)).json()
const { background, cases } = Cases.parse(await load("cases"))
const { cases: expectations } = Expectations.parse(await load("expectations"))

// What one run leaves on disk. `events` are by the role that spent them, for the usage and for diagnosis.
type Stored = CaseRun & { events: Record<string, TraceEvent[]> }

if (!values.out) throw new Error("--out <dir> is required")
const out = values.out
if (positionals[0] === "run") await run()
else if (positionals[0] !== "score") throw new Error("Use run or score")
await score()

async function run() {
  const models = createModels(parseModelConfig(await Bun.file(new URL("../models.yaml", import.meta.url)).text()), process.env)
  if (models.missingSecrets.length > 0) {
    console.error(`PENDING: no live call was made. Set ${models.missingSecrets.join(", ")}.`)
    process.exit(2)
  }
  const wanted = values.only?.split(",") ?? cases.map(({ id }) => id)
  const chosen = cases.filter(({ id }) => wanted.includes(id))
  if (chosen.length < wanted.length) throw new Error("--only names an unknown case")
  await mkdir(out, { recursive: true })
  const waiting = Array.from({ length: Number(values.runs) }, (_, repeat) => chosen.map(own => ({ own, repeat }))).flat()
  await Promise.all(
    Array.from({ length: Number(values.parallel) }, async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        const { own, repeat } = next
        const started = performance.now()
        // A run that breaks must not take the others with it: they cost money.
        const stored = await perform(own, repeat, models.embedding).catch((error): Stored => ({ case: own.id, repeat, findings: [], errors: [String(error)], events: {} }))
        await Bun.write(`${out}/${own.id}_${repeat}.json`, JSON.stringify(stored))
        console.error(`${own.id} #${repeat + 1}: ${Math.round((performance.now() - started) / 1000)} s ${stored.errors.join("; ")}`)
      }
    }),
  )
  await models.close()
}

async function perform(own: Case, repeat: number, encoder: EmbeddingModel): Promise<Stored> {
  const database = await createEmptyDatabase()
  const app = await compose({ databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 }, { log: () => {}, encoder })
  try {
    return await investigateAndReview(own, repeat, app)
  } finally {
    await app.close()
    await database.drop()
  }
}

async function investigateAndReview(own: Case, repeat: number, app: Application): Promise<Stored> {
  const store = createPostgresTraceStore(app.database)
  const reader = createTraceReader({ store, facts: createCanonicalStores(app.database), reviews: new RecordingReviewDesk() })
  const now = () => new Date()
  const runner = createRunner({ clock: systemClock, log: () => {}, graceMs: 5_000, recorderOf: run => createTraceRecorder({ store, now }, run) })
  const ports = { read: app.memory.read, gateway: app.models.generation(ActorKind.Skeptic) }
  const names = new Map<string, string>()
  const refs = new Map<string, BeliefRef>()
  const errors: string[] = []
  const tasks: { role: string; taskId: string }[] = []

  const attempt = async <T>(role: string, kind: Kind, budget: RunBudget, work: (context: ExecutionContext) => Promise<T>): Promise<{ taskId: string; result: T | null }> => {
    // A neutral ID, because it reaches the recorded invocation.
    const taskId = `task-${crypto.randomUUID()}`
    tasks.push({ role, taskId })
    const invocation: InvocationContext = { taskId, causes: [], actor: { kind, id: kind }, budget }
    const result = await runner.run(invocation, work).catch((error: unknown) => (errors.push(`${role}: ${String(error)}`), null))
    return { taskId, result }
  }
  const commit = async (kind: Kind, operation_id: string, mutations: Mutation[], sources?: PreparedSource[]): Promise<Commit> => {
    const actor = { kind, id: kind }
    const result = await app.core.commit({ operation_id, actor, causes: [], sources, mutations }, { actor })
    if (result.status !== MutationStatus.Committed) throw new Error(`${operation_id} was ${result.status}`)
    return result.commit
  }
  // Commits written records as a Provider would, each citing its own line of the capture.
  async function admit({ id, location, beliefs }: Capture) {
    const bytes = new TextEncoder().encode(beliefs.map(({ claim }) => `${claim}\n`).join(""))
    const content_hash = `sha256:${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}`
    const source = { id: `source-${id}`, media_type: "text/plain", content_hash, captured_at: now().toISOString(), origin: { location }, coverage: "The complete file" }
    const { changes } = await commit(
      ActorKind.Provider,
      `admit-${id}`,
      beliefs.map(({ name: _, ...stated }, line) => ({
        type: MutationType.Create,
        draft: { ...stated, state: "active", confidence: "high", basis: { source_refs: [{ source_id: source.id, locator: `L${line + 1}` }], premise_refs: [], reason: "The line states it" } },
      })),
      [{ source, bytes }],
    )
    changes.forEach(({ after }, index) => (names.set(beliefKey(after), beliefs[index]!.name), refs.set(beliefs[index]!.name, after)))
  }

  for (const capture of [...background, own.change]) await admit(capture)
  await indexCorpus(app)
  await app.memory.clusters.refresh()
  const seeds = own.change.beliefs.map(({ name }) => refs.get(name)!)
  const unit = { seeds, minWatermark: 0 }

  // Neither sees anything of the other: nothing is committed before both have ended.
  const { about, evidence, question, reason, argument } = own.candidate
  const [investigated, sought, prepared] = await Promise.all([
    attempt("investigator", ActorKind.Investigator, DISCOVERY, context => createInvestigator({ ...ports, gateway: app.models.generation(ActorKind.Investigator) }).investigate(unit, context)),
    attempt("skeptic discovery", ActorKind.Skeptic, DISCOVERY, context => createSkeptic(ports).investigate(unit, context)),
    // Written by a person and recorded like a judgment of the Investigator. It calls no model.
    attempt("prepared", ActorKind.Investigator, { ...DISCOVERY, maxModelCalls: 0 }, async context => {
      const reads = traceReads(ports.read, context)
      const opened = await Promise.all(evidence.map(name => reads.get(refs.get(name)!)))
      const output = {
        type: OutputType.Review,
        classification: Classification.OpenQuestion,
        intent: { target: { ref: refs.get(about)! }, question, reason, delivery: "board" as const },
        basis: { source_refs: [], premise_refs: evidence.map(name => refs.get(name)!), reason: argument },
        reads: opened.map(({ trace }) => trace),
      }
      return context.trace.recordJudgment(unit, { results: seeds.map((seed, index) => ({ seed, status: "covered", outputs: index === 0 ? [output] : [] })) })
    }),
  ])

  const candidates: { proposer: Proposer; review: CandidateReview }[] = []
  const collect = async (proposer: Proposer, kind: Kind, taskId: string) => {
    const found = await reader.findJudgment(taskId)
    if (found.status !== ReadStatus.Ok) return
    const recorded: RecordedJudgment = found.value
    const mutations = createsOf(recorded.record)
    const committed = mutations.length > 0 ? await commit(kind, taskId, mutations) : null
    for (const { position } of outputsOf(recorded.record, OutputType.Review)) {
      candidates.push({ proposer, review: { candidate: { operationId: taskId, output: position }, recorded, commit: committed } })
    }
  }
  await collect(Proposer.Investigator, ActorKind.Investigator, investigated.taskId)
  await collect(Proposer.Skeptic, ActorKind.Skeptic, sought.taskId)
  await collect(Proposer.Prepared, ActorKind.Investigator, prepared.taskId)
  if (own.later) await admit(own.later)
  await indexCorpus(app)

  const findings = await Promise.all(
    candidates.map(async ({ proposer, review }): Promise<Finding> => {
      const { candidate, recorded, commit } = review
      const role = proposer === Proposer.Prepared ? "final review of prepared" : "final review"
      const { taskId, result } = await attempt(role, ActorKind.Skeptic, FINAL_REVIEW, context => createCandidateReviewer(ports).review(review, context))
      const position = candidate.output
      const cited = [...evidenceOf(recorded.record, position).basis.premise_refs, reviewTarget(recorded.record, position, commit)]
      const asked = outputsOf(recorded.record, OutputType.Review).find(({ position: at }) => at.resultIndex === position.resultIndex && at.outputIndex === position.outputIndex)!
      const ended = callOutput(await eventsOf(taskId), REVIEW)
      const disposition = result?.disposition
      return {
        proposer,
        question: asked.output.intent.question,
        cites: [...new Set(cited.map(ref => names.get(beliefKey(ref)) ?? "inference"))],
        decision: disposition?.decision ?? null,
        verdict: ended?.verdict ?? null,
        reason: disposition ? ("basis" in disposition ? disposition.basis.reason : disposition.reason) : null,
      }
    }),
  )

  async function eventsOf(taskId: string): Promise<TraceEvent[]> {
    return (await Promise.all((await store.runsOf(taskId)).map(runId => store.findRun(runId)))).flatMap(run => run?.events ?? [])
  }
  const events: Stored["events"] = {}
  for (const { role, taskId } of tasks) (events[role] ??= []).push(...(await eventsOf(taskId)))
  return { case: own.id, repeat, findings, errors, events }
}

function callOutput(events: TraceEvent[], operation: string): any {
  const data = events.map(event => event.data as Record<string, any>)
  const callId = data.find(call => call.operation === operation)?.callId
  return data.find(call => call.callId === callId && "output" in call)?.output
}

async function score() {
  const files = (await readdir(out)).filter(name => name.endsWith(".json")).sort()
  const runs: Stored[] = await Promise.all(files.map(name => Bun.file(`${out}/${name}`).json()))
  const byRole = new Map<string, TraceEvent[]>()
  for (const { events } of runs) for (const [role, own] of Object.entries(events)) byRole.set(role, [...(byRole.get(role) ?? []), ...own])
  console.log(
    JSON.stringify(
      {
        runs: runs.length,
        errors: runs.flatMap(({ case: id, repeat, errors }) => errors.map(error => `${id} #${repeat + 1}: ${error}`)),
        arms: scoreArms(runs, expectations),
        dispositions: { prepared: scoreDispositions(runs, expectations, true), found: scoreDispositions(runs, expectations, false) },
        findings: runs.map(({ case: id, repeat, findings }) => ({ run: `${id} #${repeat + 1}`, findings: findings.map(({ proposer, cites, decision, verdict }) => `${proposer} [${cites.join(", ")}] ${verdict ?? "-"} -> ${decision ?? "failed"}`) })),
        // Unknown counters stand beside what was reported and are never counted as zero.
        usage: [...byRole].flatMap(([role, events]) => breakDownUsage(events).map(({ model, purpose, calls, failed, unfinished, tokens }) => ({ role, model, purpose, calls, failed, unfinished, tokens }))),
      },
      null,
      2,
    ),
  )
}

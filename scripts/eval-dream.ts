// REAL MODEL, INVENTED RECORDS. Lets Dream check one record per development case of evals/dream and compares what it
// changed with what a person expects. Search, exact reads, Lifecycle and Trace are real. See evals/dream/README.md.
//
//   bun run eval:dream run --out <dir> [--runs 2] [--only <case>,<case>] [--parallel 3]
//   bun run eval:dream score --out <dir>
//
// Every run gets a database of its own and drops it. `--out` belongs outside the repository, because the recorded events
// hold the raw answers of the model. Exits with 2, without a call, if the key of the profile is not set.
import { mkdir, readdir } from "node:fs/promises"
import { parseArgs } from "node:util"
import { z } from "zod"
import {
  type ActorKind as Kind,
  ActorKind,
  BeliefDraft,
  beliefKey,
  type BeliefRef,
  type Commit,
  type EmbeddingModel,
  type Mutation,
  MutationStatus,
  MutationType,
  type PreparedSource,
  ReadStatus,
  Text,
  type TraceEvent,
} from "../contracts"
import { type Application, compose, DEFAULT_SETTINGS } from "../src/composition"
import { createModels, parseModelConfig } from "../src/infrastructure/models"
import { createPostgresTraceStore } from "../src/infrastructure/postgres/trace-store"
import { createDream, MaintenanceResult, MaintenanceTrigger } from "../src/modules/dream"
import { breakDownUsage, createTraceRecorder } from "../src/modules/trace"
import { createRunner } from "../src/runtime/runner"
import { systemClock } from "../src/shared/clock"
import { createEmptyDatabase, memoryUrlOf } from "../tests/integration/support"
import { indexCorpus } from "./joint-corpus"

const Stated = z.strictObject({ name: Text, ...BeliefDraft.shape }).pick({ name: true, subject: true, aspect: true, claim: true, scope: true })
const Capture = z.strictObject({
  id: z.string(),
  location: Text,
  version: Text.optional(),
  // `line` is what the source says, if it is not the claim itself.
  beliefs: z.array(Stated.extend({ kind: z.enum(["observed", "asserted"]), line: Text.optional() })),
})
type Capture = z.infer<typeof Capture>
const Case = z.strictObject({
  id: z.string(),
  trigger: z.enum(MaintenanceTrigger),
  target: z.string(),
  // In the order in which they are recorded.
  captures: z.array(Capture),
  inferences: z.array(Stated.extend({ premises: z.array(z.string()), reason: Text })).default([]),
  withdrawn: z.array(z.strictObject({ record: z.string(), by: z.string(), reason: Text })).default([]),
})
type Case = z.infer<typeof Case>
const Expected = z.strictObject({
  result: z.enum(MaintenanceResult),
  retired: z.record(z.string(), z.string().nullable()),
  anyReplacement: z.boolean().default(false),
})

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, runs: { type: "string", default: "2" }, only: { type: "string" }, parallel: { type: "string", default: "3" } },
})
const load = async (name: string): Promise<unknown> => Bun.file(new URL(`../evals/dream/${name}.json`, import.meta.url)).json()
const { background, cases } = z.strictObject({ about: z.string(), background: z.array(Capture), cases: z.array(Case) }).parse(await load("cases"))
const { cases: expectations } = z.strictObject({ about: z.string(), cases: z.record(z.string(), Expected) }).parse(await load("expectations"))

// What one run leaves on disk. `retired` has the form of the expectations, and "new" is a Belief that the run created.
type Stored = { case: string; repeat: number; result: MaintenanceResult | null; reason: string; retired: Record<string, string | null>; error: string | null; events: TraceEvent[] }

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
        // A run that breaks must not take the others with it: they cost money.
        const stored = await perform(own, repeat, models.embedding).catch((error): Stored => ({ case: own.id, repeat, result: null, reason: "", retired: {}, error: String(error), events: [] }))
        await Bun.write(`${out}/${own.id}_${repeat}.json`, JSON.stringify(stored))
        console.error(`${own.id} #${repeat + 1}: ${stored.error ?? stored.result}`)
      }
    }),
  )
  await models.close()
}

async function perform(own: Case, repeat: number, encoder: EmbeddingModel): Promise<Stored> {
  const database = await createEmptyDatabase()
  const app = await compose({ databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 }, { log: () => {}, encoder })
  try {
    return await maintain(own, repeat, app)
  } finally {
    await app.close()
    await database.drop()
  }
}

async function maintain(own: Case, repeat: number, app: Application): Promise<Stored> {
  const store = createPostgresTraceStore(app.database)
  const now = () => new Date()
  const names = new Map<string, string>()
  const refs = new Map<string, BeliefRef>()

  const commit = async (kind: Kind, operation_id: string, mutations: Mutation[], sources?: PreparedSource[]): Promise<Commit> => {
    const actor = { kind, id: kind }
    const result = await app.core.commit({ operation_id, actor, causes: [], sources, mutations }, { actor })
    if (result.status !== MutationStatus.Committed) throw new Error(`${operation_id} was ${result.status}`)
    return result.commit
  }
  const name = (ref: BeliefRef, own: string) => (names.set(ref.belief_id, own), refs.set(own, ref))
  // Commits written records as a Provider would, each citing its own line of the capture.
  async function admit({ id, location, version, beliefs }: Capture) {
    const bytes = new TextEncoder().encode(beliefs.map(({ claim, line = claim }) => `${line}\n`).join(""))
    const content_hash = `sha256:${new Bun.CryptoHasher("sha256").update(bytes).digest("hex")}`
    const source = { id: `source-${id}`, media_type: "text/plain", content_hash, captured_at: now().toISOString(), origin: { location, ...(version && { version }) }, coverage: "The complete file" }
    const { changes } = await commit(
      ActorKind.Provider,
      `admit-${id}`,
      beliefs.map(({ name: _, line: __, ...stated }, index) => ({
        type: MutationType.Create,
        draft: { ...stated, state: "active", confidence: "high", basis: { source_refs: [{ source_id: source.id, locator: `L${index + 1}` }], premise_refs: [], reason: "The line states it" } },
      })),
      [{ source, bytes }],
    )
    changes.forEach(({ after }, index) => name(after, beliefs[index]!.name))
  }

  for (const capture of [...background, ...own.captures]) await admit(capture)
  for (const { name: own_, premises, reason, ...stated } of own.inferences) {
    const basis = { source_refs: [], premise_refs: premises.map(premise => refs.get(premise)!), reason }
    const { changes } = await commit(ActorKind.Investigator, `infer-${own_}`, [{ type: MutationType.Create, draft: { ...stated, kind: "inferred", state: "active", confidence: "medium", basis } }])
    name(changes[0]!.after, own_)
  }
  for (const { record, by, reason } of own.withdrawn) {
    await commit(ActorKind.Dream, `withdraw-${record}`, [{ type: MutationType.Retire, target: refs.get(record)!, reason, replacement: { ref: refs.get(by)! } }])
  }
  await indexCorpus(app)

  // A neutral ID, because it reaches the recorded invocation.
  const taskId = `task-${crypto.randomUUID()}`
  const runner = createRunner({ clock: systemClock, log: () => {}, graceMs: 5_000, recorderOf: run => createTraceRecorder({ store, now }, run) })
  const { tokens: maxTokens, modelCalls: maxModelCalls, timeoutMs } = DEFAULT_SETTINGS.maintenanceLimits
  const dream = createDream({ read: app.memory.read, lifecycle: app.core, gateway: app.models.generation(ActorKind.Dream) })
  let error: string | null = null
  const outcome = await runner
    .run({ taskId, causes: [], actor: { kind: ActorKind.Dream, id: ActorKind.Dream }, budget: { maxTokens, maxModelCalls, timeoutMs } }, context =>
      dream.maintain({ target: refs.get(own.target)!, trigger: own.trigger, recorded: null }, context),
    )
    .catch((failure: unknown) => ((error = String(failure)), null))

  const retired: Stored["retired"] = {}
  for (const ref of outcome?.retired ?? []) {
    const read = await app.core.get(ref)
    if (read.status !== ReadStatus.Ok) throw new Error(`${beliefKey(ref)} is lost`)
    const { replaced_by } = read.value.belief
    retired[names.get(ref.belief_id)!] = replaced_by ? (names.get(replaced_by.belief_id) ?? "new") : null
  }
  const events = (await Promise.all((await store.runsOf(taskId)).map(runId => store.findRun(runId)))).flatMap(run => run?.events ?? [])
  return { case: own.id, repeat, result: outcome?.result ?? null, reason: outcome?.reason ?? "", retired, error, events }
}

async function score() {
  const files = (await readdir(out)).filter(name => name.endsWith(".json")).sort()
  const runs: Stored[] = await Promise.all(files.map(name => Bun.file(`${out}/${name}`).json()))
  const judged = runs.map(({ case: id, repeat, result, reason, retired, error }) => {
    const expected = expectations[id]!
    const changedTooMuch = Object.keys(retired).filter(name => !(name in expected.retired))
    const missed = Object.keys(expected.retired).filter(name => !(name in retired))
    const isReplaced = expected.anyReplacement || Object.entries(expected.retired).every(([name, by]) => retired[name] === by)
    const passed = !error && result === expected.result && changedTooMuch.length + missed.length === 0 && isReplaced
    return { run: `${id} #${repeat + 1}`, passed, result, retired, changedTooMuch, missed, reason, error }
  })
  console.log(
    JSON.stringify(
      {
        runs: judged.length,
        passed: judged.filter(({ passed }) => passed).length,
        // The worse kind of mistake: something that still holds was withdrawn.
        wronglyRetired: judged.filter(({ changedTooMuch }) => changedTooMuch.length > 0).map(({ run }) => run),
        missed: judged.filter(({ missed, error }) => !error && missed.length > 0).map(({ run }) => run),
        failed: judged.filter(({ error }) => error).map(({ run, error }) => `${run}: ${error}`),
        details: judged,
        // Unknown counters stand beside what was reported and are never counted as zero.
        usage: breakDownUsage(runs.flatMap(({ events }) => events)).map(({ model, purpose, calls, failed, unfinished, tokens }) => ({ model, purpose, calls, failed, unfinished, tokens })),
      },
      null,
      2,
    ),
  )
}

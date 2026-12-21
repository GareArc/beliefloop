// Evaluates an Investigator on frozen cognition. It records runs. evals/investigator/evaluation.ts scores them from Trace
// and the recorded Judgment alone. Steps, definitions and limits are in evals/investigator/README.md.
//
//   bun run eval:investigator freeze                       REAL MODEL. Admits inputs.json once and writes corpus.json
//   bun run eval:investigator run --out <dir> [options]    REAL MODEL unless --investigator names a stub
//   bun run eval:investigator score --out <dir> [--verdicts <file>]
//   bun run eval:investigator selftest                     Shows that the evaluator fails five bad stubs. No key
//   bun run eval:investigator drop --out <dir>             Drops the prepared databases of <dir>
//
// Exits with 2 if a model key is missing and with 3 if this checkout has no Investigator.
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { parseArgs } from "node:util"
import {
  ActorKind,
  type AdmissionResult,
  AdmissionStatus,
  type BeliefRef,
  beliefKey,
  type CognitiveRead,
  type EmbeddingModel,
  type Investigator,
  type JsonValue,
  type ModelGateway,
  OperationError,
  OperationErrorCode,
  ProjectionStatus,
  ReadStatus,
  type TraceEvent,
} from "../contracts"
import {
  CorpusIndex,
  type FrozenCorpus,
  heldOutProblem,
  loadLabels,
  loadScenarios,
  measureRetrieval,
  type RunRecord,
  type Scenario,
} from "../evals/investigator/evaluation"
import { loadInputs } from "../evals/scenario"
import { type Application, compose, DEFAULT_SETTINGS } from "../src/composition"
import { createModels, parseModelConfig } from "../src/infrastructure/models"
import { createProjectionStore } from "../src/infrastructure/postgres/projection-store"
import { createPostgresTraceStore } from "../src/infrastructure/postgres/trace-store"
import { createCognitiveInterface, createMemory, MEMORY_CAPABILITIES } from "../src/modules/memory"
import type { InvestigationLimits } from "../src/runtime/investigation"
import { RecordingReviewDesk } from "../tests/doubles/interaction"
import { administer, createEmptyDatabase, memoryUrlOf } from "../tests/integration/support"
import { report } from "./eval-investigator-report"
import { createStub, STUBS } from "./eval-investigator-stubs"
import { wireIngestion } from "./ingestion"
import { commitCorpus, type Corpus, describeAdmitted, type Head, indexCorpus, reduceCorpus, refOf } from "./joint-corpus"

const HOME = new URL("../evals/investigator/", import.meta.url).pathname
const PUBLISHING = new URL("../evals/joint/corpora/3b2dcee/corpus.json", import.meta.url).pathname
// The held-out change and the statement that the preserved corpus holds beside it.
const HELD_OUT_CAPTURES = ["S-04", "human"]
// T10 adds it. The path is computed so that this file also compiles without it.
const INVESTIGATION_MODULE = ["..", "src", "modules", "investigation", "index.ts"].join("/")
const OUTSIDE = { outsideRun: true } as const
const SEMANTIC = "memory.semantic_search"
const LEXICAL = "memory.lexical_search"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    investigator: { type: "string", default: "real" },
    only: { type: "string" },
    configurations: { type: "string", default: "all" },
    seeds: { type: "string", default: "all" },
    mode: { type: "string", default: "grouped" },
    limits: { type: "string", default: "default" },
    tokens: { type: "string" },
    calls: { type: "string" },
    "timeout-s": { type: "string" },
    runs: { type: "string", default: "1" },
    // Each run opens up to 20 connections, and PostgreSQL allows 100 for everybody.
    parallel: { type: "string", default: "2" },
    verdicts: { type: "string" },
  },
})

const load = async <T>(path: string) => (await Bun.file(path).json()) as T
const save = (path: string, value: unknown) => Bun.write(path, `${JSON.stringify(value, null, 2)}\n`)
const configOf = (databaseUrl: string) => ({ databaseUrl, memoryDatabaseUrl: memoryUrlOf(databaseUrl), host: "127.0.0.1", port: 0 })
const log = (event: string) => {
  if (event.endsWith("_failed") || event.endsWith("unavailable")) console.error(event)
}

// The databases are shared with other work and can be busy for a moment. Only for steps that call no model.
async function patiently<T>(what: string, work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work()
    } catch (error) {
      if (attempt === 4) throw error
      console.error(`${what}: attempt ${attempt} failed, trying again: ${String(error)}`)
      await Bun.sleep(attempt * 2_000)
    }
  }
}

async function inParallel<T>(items: T[], limit: number, work: (item: T) => Promise<void>) {
  const queue = items.values()
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (const item of queue) await work(item)
  }))
}

function exitWithoutKey(missing: string[]) {
  if (missing.length === 0) return
  console.error(`PENDING: no live call was made. Set ${missing.join(", ")} and run this step again.`)
  process.exit(2)
}

// ---- freeze

type Input = { id: string } & (
  | { kind: "text"; location: string; version: string; media_type: string; coverage: string; lines: string[] }
  | { kind: "pull_request"; repository: string; number: number; head_revision: string; coverage: string; lines: string[] }
  | { kind: "teach"; submission: string; author: string; text: string }
)

// Admits every input once through the real Providers, each on its own, and adds the publishing captures that the joint
// baseline froze. Providers never read the Belief Space, so any subset of the result is what they would have admitted.
async function freeze() {
  const { captures: inputs } = await load<{ captures: Input[] }>(`${HOME}inputs.json`)
  const { replies } = await loadInputs("publishing-defaults")
  const textOf = (text: string) => (text.startsWith("$") ? replies[text.slice(1)]! : text)
  const { url, drop } = await createEmptyDatabase()
  const app = await compose(configOf(url), { log })
  try {
    exitWithoutKey(app.models.missingSecrets)
    const { ingestion, usageOf } = wireIngestion(app, log)
    const admitted = new Map<string, BeliefRef[]>()
    const deliveries: unknown[] = []
    await inParallel(inputs, 4, async input => {
      let taskId: string
      let result: AdmissionResult
      if (input.kind === "teach") {
        const author = { kind: ActorKind.Human, id: input.author }
        const signal = { submissionId: input.submission, author, turns: [{ speaker: author, text: textOf(input.text) }] }
        taskId = await ingestion.human.taskIdOf(signal)
        result = await ingestion.human.deliver(signal)
      } else if (input.kind === "text") {
        const content = `${input.lines.join("\n")}\n`
        const signal = { location: input.location, version: input.version, mediaType: input.media_type, coverage: input.coverage, content }
        taskId = await ingestion.text.taskIdOf(signal)
        result = await ingestion.text.deliver(signal)
      } else {
        const diff = `${input.lines.join("\n")}\n`
        const signal = { repository: input.repository, number: input.number, headRevision: input.head_revision, coverage: input.coverage, diff }
        taskId = await ingestion.pullRequest.taskIdOf(signal)
        result = await ingestion.pullRequest.deliver(signal)
      }
      if (result.status !== AdmissionStatus.Admitted) throw new Error(`${input.id} was not admitted: ${result.status}`)
      admitted.set(input.id, result.commit.changes.map(({ after }) => after))
      deliveries.push({ fixture: input.id, beliefs: result.commit.changes.length, usage: await usageOf(taskId) })
      console.error(`${input.id}: ${result.commit.changes.length} Beliefs`)
    })
    const own = await describeAdmitted(app, inputs.flatMap(({ id }) => admitted.get(id)!.map(ref => ({ fixture: id, ref }))))
    const publishing = reduceCorpus(await load<Corpus>(PUBLISHING), HELD_OUT_CAPTURES)
    const corpus = {
      note: "Generated once by the real Providers. The S- captures come from evals/joint/corpora/3b2dcee without the held-out ones. Do not regenerate it between comparisons: the labels name its Beliefs by position.",
      captures: [...publishing.captures, ...own.captures],
      heads: [...publishing.heads, ...own.heads],
      deliveries,
    }
    await refuseHeldOut(corpus)
    await save(`${HOME}corpus.json`, corpus)
  } finally {
    await app.close()
    await drop()
  }
}

async function refuseHeldOut(corpus: Pick<Corpus, "captures">) {
  const problem = await heldOutProblem(corpus.captures.map(({ text }) => text))
  if (problem) throw new Error(`Refused: ${problem}. It is reserved for Gate 3.`)
}

// ---- run

type Base = { databaseUrl: string; refs: Record<string, string>; baselines: RunRecord["baselines"] }
type Cell = { scenario: Scenario; configuration: string; repeat: number }

// Each scenario is committed once. Every run then starts from a copy of that database, so all configurations and repeats
// see the same IDs and the same index.
async function prepare(scenario: Scenario, whole: FrozenCorpus, encoder: EmbeddingModel): Promise<Base> {
  const corpus = corpusOf(whole, scenario)
  await refuseHeldOut(corpus)
  const { url, drop } = await createEmptyDatabase()
  let app: Application | null = null
  try {
    app = await compose(configOf(url), { log, encoder })
    const { memory } = app
    const refs = await commitCorpus(app, corpus)
    await indexCorpus(app)
    await memory.clusters.refresh()
    const index = new CorpusIndex(whole, refs)
    const labels = await loadLabels()
    const baselines = []
    for (const expectation of labels.expectationsOf(scenario.id)) {
      const alone: string[][] = []
      const tools: string[][] = []
      for (const name of expectation.focal) {
        const ref = refOf(index.stored(name))
        const text = index.head(name).claim
        const named = (hits: BeliefRef[]) => hits.map(hit => index.nameOf(hit))
        const search = named((await memory.read.search({ text }, OUTSIDE)).hits)
        const others = await Promise.all(
          MEMORY_CAPABILITIES.map(async capability => {
            const input: JsonValue = capability === SEMANTIC || capability === LEXICAL ? { text } : { ref }
            return named((await memory.read.invoke(capability, input, OUTSIDE)).hits)
          }),
        )
        alone.push(search)
        tools.push(interleave([search, ...others]))
      }
      baselines.push({
        topic: expectation.topic,
        A: measureRetrieval(interleave(alone), expectation, index),
        B: measureRetrieval(interleave(tools), expectation, index),
      })
    }
    await app.close()
    return { databaseUrl: url, refs, baselines }
  } catch (error) {
    await app?.close()
    await drop()
    throw error
  }
}

const interleave = (lists: string[][]) => {
  const longest = Math.max(0, ...lists.map(({ length }) => length))
  return [...new Set(Array.from({ length: longest }, (_, rank) => lists.flatMap(list => list[rank] ?? [])).flat())]
}

function corpusOf(whole: FrozenCorpus, { known, incoming, background }: Scenario): Corpus {
  const wanted = new Set([...known, ...incoming, ...background])
  const missing = [...wanted].filter(fixture => !whole.captures.some(capture => capture.fixture === fixture))
  if (missing.length > 0) throw new Error(`The corpus has no ${missing.join(", ")}`)
  const chosen = reduceCorpus(whole as Corpus, whole.captures.map(({ fixture }) => fixture).filter(fixture => !wanted.has(fixture)))
  // What was known is committed before what comes in.
  const late = (capture: { fixture: string }) => Number(incoming.includes(capture.fixture))
  return { ...chosen, captures: [...chosen.captures].sort((a, b) => late(a) - late(b)) }
}

const nameIn = (url: string) => new URL(url).pathname.slice(1)

async function copyOf(base: string): Promise<{ url: string; drop(): Promise<void> }> {
  const { url, drop } = await createEmptyDatabase()
  await drop()
  try {
    await administer(`create database ${nameIn(url)} template ${nameIn(base)}`)
    await administer(`create database ${nameIn(memoryUrlOf(url))} template ${nameIn(memoryUrlOf(base))}`)
  } catch (error) {
    await drop()
    throw error
  }
  return { url, drop }
}

// The Harness stays the same. Only what the Cognitive Interface offers differs. Cluster membership lives in memory, so
// each offered Memory computes it before the run, as the running application does.
const CONFIGURATIONS: Record<string, string> = {
  all: "every implemented capability",
  stable: "search, get and readSource only",
  "one-missing": `all without ${SEMANTIC}`,
  "embedding-down": "all, while the embedding model is down at query time",
  substitute: "no Memory capability, but an unknown self-describing one (test double)",
}

async function readFor(configuration: string, app: Application, encoder: EmbeddingModel, heads: Head[], refs: Record<string, string>): Promise<CognitiveRead> {
  const store = createProjectionStore(app.memoryStorage.database)
  const memoryOf = (capabilities: readonly string[], using = encoder) => createMemory({ canonical: app.core, store, encoder: using, capabilities })
  const readOf = async (capabilities: readonly string[], using = encoder) => {
    const memory = memoryOf(capabilities, using)
    await memory.clusters.refresh()
    return memory.read
  }
  if (configuration === "all") return readOf(MEMORY_CAPABILITIES)
  if (configuration === "stable") return readOf([])
  if (configuration === "one-missing") return readOf(MEMORY_CAPABILITIES.filter(name => name !== SEMANTIC))
  if (configuration === "embedding-down") {
    const down = () => Promise.reject(new OperationError(OperationErrorCode.Unavailable, "Simulated outage of the embedding model"))
    return readOf(MEMORY_CAPABILITIES, { space: encoder.space, embed: down })
  }
  if (configuration !== "substitute") throw new Error(`Unknown configuration ${configuration}. Use ${Object.keys(CONFIGURATIONS).join(", ")}`)
  // SIMULATED capability of a projection that does not exist: every head that contains one exact word.
  const wordIndex = {
    descriptor: {
      name: "wordlist.occurrences",
      description: "Lists every current Belief whose subject, aspect, claim or scope contains the given single word, in no particular order. Matches whole words, ignores case, and knows no synonyms.",
      input_schema: { type: "object", properties: { word: { type: "string", minLength: 2 } }, required: ["word"], additionalProperties: false },
    },
    async invoke(input: unknown) {
      const word = (input as { word?: unknown } | null)?.word
      if (typeof word !== "string") throw new OperationError(OperationErrorCode.InvalidInput, "word must be a string")
      const wanted = word.toLowerCase()
      const matches = heads.filter(({ subject, aspect, claim, scope }) =>
        [subject, aspect, claim, scope].join(" ").toLowerCase().split(/[^\p{L}\p{N}]+/u).includes(wanted),
      )
      return {
        projection: "wordlist",
        checkpoint: (await app.core.snapshot()).watermark,
        status: ProjectionStatus.Ready,
        coverage: "All current Beliefs",
        limitations: matches.length > 20 ? [`Only 20 of ${matches.length} are listed.`] : [],
        hits: matches.slice(0, 20).map(({ ref }) => refOf(refs[ref]!)),
      }
    },
  }
  return createCognitiveInterface({ canonical: app.core, projections: [memoryOf([]).hybrid.projection], capabilities: [wordIndex] })
}

type CreateInvestigator = (ports: { read: CognitiveRead; gateway: ModelGateway }) => Investigator

async function realInvestigator(): Promise<CreateInvestigator> {
  const module = (await import(INVESTIGATION_MODULE).catch(() => null)) as { createInvestigator?: CreateInvestigator } | null
  if (module?.createInvestigator) return module.createInvestigator
  console.error("PENDING: this checkout has no createInvestigator in src/modules/investigation. Merge T10, or use --investigator stub:<name>.")
  process.exit(3)
}

function limitsOf(): InvestigationLimits {
  const enlarged = { tokensForOneSeed: 60_000, tokensForManySeeds: 150_000, modelCalls: 14, timeoutMs: 600_000 }
  if (values.limits !== "default" && values.limits !== "enlarged") throw new Error("--limits must be default or enlarged")
  const number = (text: string | undefined) => (text === undefined ? undefined : Number(text))
  const [tokens, calls, seconds] = [number(values.tokens), number(values.calls), number(values["timeout-s"])]
  return {
    ...DEFAULT_SETTINGS.limits,
    ...(values.limits === "enlarged" && enlarged),
    ...(tokens !== undefined && { tokensForOneSeed: tokens, tokensForManySeeds: tokens }),
    ...(calls !== undefined && { modelCalls: calls }),
    ...(seconds !== undefined && { timeoutMs: seconds * 1000 }),
  }
}

async function run(out: string) {
  const { investigator: kind, seeds: choice, mode } = values
  if (choice !== "all" && choice !== "focal") throw new Error("--seeds must be all or focal")
  if (mode !== "grouped" && mode !== "solo") throw new Error("--mode must be grouped or solo")
  const stub = kind.startsWith("stub:") ? kind.slice(5) : null
  if (stub === null && kind !== "real") throw new Error("--investigator must be real or stub:<name>")
  if (stub !== null && !(stub in STUBS)) throw new Error(`Unknown stub. Use ${Object.keys(STUBS).join(", ")}`)
  const configurations = values.configurations.split(",")
  for (const name of configurations) if (!(name in CONFIGURATIONS)) throw new Error(`Unknown configuration ${name}. Use ${Object.keys(CONFIGURATIONS).join(", ")}`)
  const limits = limitsOf()
  const settings = { ...DEFAULT_SETTINGS, limits }

  const corpus = await load<FrozenCorpus>(`${HOME}corpus.json`)
  await refuseHeldOut(corpus as Corpus)
  const scenarios = await loadScenarios()
  const wanted = values.only?.split(",") ?? scenarios.map(({ id }) => id)
  const unknown = wanted.filter(id => !scenarios.some(scenario => scenario.id === id))
  if (unknown.length > 0) throw new Error(`Unknown scenarios: ${unknown.join(", ")}`)
  const labels = await loadLabels()
  labels.check(corpus, scenarios)
  const create = stub === null ? await realInvestigator() : null

  await mkdir(`${out}/runs`, { recursive: true })
  const models = createModels(parseModelConfig(await Bun.file(new URL("../models.yaml", import.meta.url)).text()), process.env)
  if (stub === null) exitWithoutKey(models.missingSecrets)
  const encoder = models.embedding
  const file = Bun.file(`${out}/bases.json`)
  const bases: Record<string, Base> = (await file.exists()) ? await file.json() : {}
  const chosen = scenarios.filter(({ id }) => wanted.includes(id))
  await inParallel(chosen.filter(({ id }) => !bases[id]), Number(values.parallel), async scenario => {
    bases[scenario.id] = await patiently(scenario.id, () => prepare(scenario, corpus, encoder))
  })
  await save(`${out}/bases.json`, bases)

  const cells: Cell[] = Array.from({ length: Number(values.runs) }, (_, repeat) =>
    configurations.flatMap(configuration => chosen.map(scenario => ({ scenario, configuration, repeat }))),
  ).flat()
  const batch = Date.now().toString(36)
  let failed = 0
  let lost = 0
  // One run that breaks must not take the others with it: they cost money.
  await inParallel(cells, Number(values.parallel), cell =>
    perform(cell).catch(error => {
      lost += 1
      console.error(`NOT RECORDED ${cell.scenario.id} ${cell.configuration} #${cell.repeat + 1}: ${String(error)}`)
    }),
  )
  await models.close()
  return { cells: cells.length - lost, failed, lost }

  async function perform({ scenario, configuration, repeat }: Cell) {
    const base = bases[scenario.id]!
    const index = new CorpusIndex(corpus, base.refs)
    const own = corpusOf(corpus, scenario)
    const desk = new RecordingReviewDesk()
    let investigator: Investigator | null = null
    const { app, database } = await patiently(scenario.id, async () => {
      const database = await copyOf(base.databaseUrl)
      try {
        const app = await compose(configOf(database.url), {
          log,
          encoder,
          settings,
          // The read that a configuration offers needs the open application, so it is bound after `compose`.
          bindServices: () => ({ desk, investigator: { investigate: (unit, context) => investigator!.investigate(unit, context) } }),
        })
        return { app, database }
      } catch (error) {
        await database.drop()
        throw error
      }
    })
    try {
      const read = await patiently(scenario.id, () => readFor(configuration, app, encoder, own.heads, base.refs))
      const expectations = labels.expectationsOf(scenario.id)
      investigator = create
        ? create({ read, gateway: app.models.generation(ActorKind.Investigator) })
        : createStub(stub!, { read, index, expectations })
      const focal = new Set(expectations.flatMap(({ focal }) => focal))
      const seeds = own.heads
        .filter(({ fixture }) => scenario.incoming.includes(fixture))
        .map(({ ref }) => index.nameOfLabel(ref))
        .filter(name => (choice === "all" && scenario.seeds !== "focal") || focal.has(name))
      const size = mode === "solo" ? 1 : settings.batch.unitSize
      const parts = Array.from({ length: Math.ceil(seeds.length / size) }, (_, part) => seeds.slice(part * size, (part + 1) * size))
      const traces = createPostgresTraceStore(app.database)
      const units: RunRecord["units"] = []
      for (const names of parts) {
        // A neutral ID, because it reaches the invocation.
        const taskId = `task-${crypto.randomUUID()}`
        const started = performance.now()
        const error = await app.investigations!.investigate(taskId, names.map(name => refOf(index.stored(name)))).then(
          () => null,
          (cause: unknown) => (cause instanceof OperationError ? `${cause.code}: ${cause.message}` : `defect: ${String(cause)}`),
        )
        const ms = Math.round(performance.now() - started)
        // The run may have cost money, so its trace is read with patience.
        const recorded = await patiently(`${scenario.id} trace`, async () =>
          Promise.all((await traces.runsOf(taskId)).map(runId => traces.findRun(runId))),
        )
        const events: TraceEvent[] = recorded.flatMap(found => found?.events ?? [])
        const reviews = await desk.findByOperation(taskId)
        units.push({ taskId, seeds: names, ms, error, events, reviews: reviews.status === ReadStatus.Ok ? reviews.value : [] })
      }
      const moved: string[] = []
      for (const { ref } of own.heads) {
        const found = await patiently(`${scenario.id} heads`, () => app.core.get(refOf(base.refs[ref]!)))
        if (found.status !== ReadStatus.Ok || beliefKey(found.value.head) !== base.refs[ref]) moved.push(index.nameOfLabel(ref))
      }
      const record: RunRecord = {
        scenario: scenario.id, configuration, investigator: kind, seeds: choice, mode, limits, repeat, batch,
        captures: own.captures.map(({ fixture }) => fixture), refs: base.refs, baselines: base.baselines, units, moved,
      }
      failed += units.filter(({ error }) => error !== null).length
      await save(`${out}/runs/${[kind.replace(":", "-"), configuration, values.limits, choice, mode, scenario.id, batch, repeat].join("_")}.json`, record)
      console.error(`${scenario.id} ${configuration} #${repeat + 1}: ${units.map(({ error, ms }) => error ?? `${Math.round(ms / 100) / 10} s`).join(", ")}`)
    } finally {
      await app.close()
      await database.drop()
    }
  }
}

async function recordsOf(out: string): Promise<RunRecord[]> {
  const files = (await readdir(`${out}/runs`)).filter(name => name.endsWith(".json")).sort()
  return Promise.all(files.map(name => load<RunRecord>(`${out}/runs/${name}`)))
}

async function score(out: string) {
  const records = await recordsOf(out)
  if (records.length === 0) throw new Error("There is no run to score")
  const corpus = await load<FrozenCorpus>(`${HOME}corpus.json`)
  await refuseHeldOut(corpus as Corpus)
  const verdicts = values.verdicts ? await load<Record<string, { verdict: string; note?: string }>>(values.verdicts) : {}
  const { summary, sheet, template, trajectories } = report(records, corpus, await loadLabels(), verdicts)
  await rm(`${out}/trajectories`, { recursive: true, force: true })
  await mkdir(`${out}/trajectories`, { recursive: true })
  await Promise.all([
    Bun.write(`${out}/summary.md`, summary),
    Bun.write(`${out}/review-sheet.md`, sheet),
    save(`${out}/verdicts.template.json`, template),
    ...trajectories.map(({ name, text }) => Bun.write(`${out}/trajectories/${name}.md`, text)),
  ])
  console.log(summary)
}

async function drop(out: string) {
  for (const { databaseUrl } of Object.values(await load<Record<string, Base>>(`${out}/bases.json`))) {
    for (const url of [databaseUrl, memoryUrlOf(databaseUrl)]) await administer(`drop database if exists ${nameIn(url)} with (force)`)
  }
  await rm(`${out}/bases.json`)
}

// Runs every stub on every scenario through the real Runtime, Lifecycle, Memory and Trace, and checks what the evaluator
// says about it. A stub is code. This tests the evaluation and never an Investigator.
async function selftest() {
  const out = values.out ?? (await mkdtemp(`${tmpdir()}/eval-investigator-`))
  values.runs = "1"
  try {
    for (const name of Object.keys(STUBS)) {
      values.investigator = `stub:${name}`
      if ((await run(out)).lost > 0) throw new Error("A run was not recorded, so the test is incomplete. Run it again.")
    }
    const corpus = await load<FrozenCorpus>(`${HOME}corpus.json`)
    const { checkStubs } = await import("./eval-investigator-stubs")
    const lines = checkStubs(await recordsOf(out), corpus, await loadLabels())
    for (const { ok, text } of lines) console.log(`${ok ? "ok  " : "FAIL"} ${text}`)
    if (lines.some(({ ok }) => !ok)) process.exitCode = 1
  } finally {
    await drop(out).catch(() => {})
    if (!values.out) await rm(out, { recursive: true, force: true })
  }
}

const outDir = () => {
  if (!values.out) throw new Error("--out <dir> is required")
  return values.out
}
const STEPS: Record<string, () => Promise<unknown>> = {
  freeze,
  run: async () => {
    const { cells, failed, lost } = await run(outDir())
    console.error(`${cells} runs recorded, ${failed} units failed, ${lost} runs not recorded`)
    if (lost > 0) process.exitCode = 1
  },
  score: () => score(outDir()),
  selftest,
  drop: () => drop(outDir()),
}
const step = STEPS[positionals[0] ?? ""]
if (!step) throw new Error(`The step must be one of ${Object.keys(STEPS).join(", ")}`)
await step()

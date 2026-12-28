// Evaluates an Investigator on frozen cognition. It records runs. evals/investigator/evaluation.ts scores them from Trace
// and the recorded Judgment alone. Steps, definitions and limits are in evals/investigator/README.md.
//
//   bun run eval:investigator freeze                       REAL MODEL. Admits inputs.json once. Refuses while corpus.json exists
//   bun run eval:investigator run --out <dir> [options]    REAL MODEL unless --investigator names a stub
//   bun run eval:investigator score --out <dir> [--verdicts <file>]
//   bun run eval:investigator selftest                     Shows that the evaluator catches every bad stub. No key
//       `run` and `score` take --version 1|2|3, 2 by default. Version 1 is the frozen evaluation, and version 3 adds paths over several steps.
//   bun run eval:investigator check --cases <folder>       Checks cases that are kept outside this repository. No key
//   bun run eval:investigator snapshot --out <dir> [--arm group]   Keeps what recorded runs explored. No key
//   bun run eval:investigator drop --out <dir>             Drops the prepared databases of <dir>
//
// Exits with 2 if a model key is missing and with 3 if this checkout has no Investigator.
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { parseArgs } from "node:util"
import {
  ActorKind,
  type AdmissionResult,
  AdmissionStatus,
  type BeliefRef,
  type CognitiveRead,
  type EmbeddingModel,
  type Investigator,
  type JsonValue,
  type ModelGateway,
  OperationError,
  OperationErrorCode,
  ProjectionStatus,
  SEARCH_LIMIT,
} from "@beliefloop/contracts"
import {
  checkIdentities,
  CorpusIndex,
  type FrozenCorpus,
  heldOutProblem,
  type Isolation,
  type Labels,
  DEFAULT_VERSION,
  loadCorpus,
  loadLabels,
  loadScenarios,
  measureRetrieval,
  parseVersion,
  type RunRecord,
  type Scenario,
  VERSIONS,
} from "../evals/investigator/evaluation"
import { loadInputs } from "../evals/scenario"
import { type Application, compose, DEFAULT_SETTINGS } from "../src/composition"
import { createModels, parseModelConfig } from "../src/infrastructure/models"
import { createProjectionStore } from "../src/infrastructure/postgres/projection-store"
import { createCognitiveInterface, createMemory, MEMORY_CAPABILITIES } from "../src/modules/memory"
import type { InvestigationLimits } from "../src/runtime/investigation"
import { administer, createEmptyDatabase, memoryUrlOf } from "../tests/integration/support"
import { checkout } from "./checkout"
import { type Plan, report, type Verdicts } from "./eval-investigator-report"
import { createStub, scenariosFor, STUBS } from "./eval-investigator-stubs"
import { configOf, investigateUnits, nameIn, patiently } from "./eval-investigator-units"
import { createLedger, type Ledger, preparedFor, snapshotsOf } from "./experiment-runs"
import { installEffort, Snapshot, type Setting, type Variant, vary } from "./experiment-variants"
import { separate, separationOf, type Separated, variantOf } from "./experiment-separation"
import { wireIngestion } from "./ingestion"
import { commitCorpus, type Corpus, describeAdmitted, type Head, indexCorpus, reduceCorpus, RESERVED_CAPTURES } from "./joint-corpus"

const HOME = new URL("../evals/investigator/", import.meta.url).pathname
const PUBLISHING = new URL("../evals/joint/corpora/3b2dcee/corpus.json", import.meta.url).pathname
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
    version: { type: "string", default: String(DEFAULT_VERSION) },
    // A folder with corpus.json, scenarios.json and labels.json that adds cases to the version, such as a holdout.
    cases: { type: "string" },
    // What a run is compared with. Runs of two arms with the same repetition of the same case are a pair.
    experiment: { type: "string" },
    arm: { type: "string" },
    "first-repeat": { type: "string", default: "1" },
    // Reasoning experiments, see evals/investigator/reasoning/README.md. The variants of one run are its arms, in a mixed order.
    variants: { type: "string" },
    // What earlier live runs explored. With it only the final answers are live.
    snapshots: { type: "string" },
    judgments: { type: "string" },
    // Continues an experiment in --out: only what has no record yet is run. Runs that were cut off are often the long ones.
    resume: { type: "boolean", default: false },
    // Every paid call of the experiments is added to this file, and none starts once its sum has reached the cap.
    ledger: { type: "string" },
    cap: { type: "string" },
  },
})

if (values.cases) values.cases = resolve(values.cases)

const load = async <T>(path: string) => (await Bun.file(path).json()) as T
const save = (path: string, value: unknown) => Bun.write(path, `${JSON.stringify(value, null, 2)}\n`)
const log = (event: string) => {
  if (event.endsWith("_failed") || event.endsWith("unavailable")) console.error(event)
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
  if (await Bun.file(`${HOME}corpus.json`).exists()) throw new Error("Refused: corpus.json is version 1, and all recorded scores rest on it. A new extraction needs a new version with new labels.")
  const { captures: inputs } = await load<{ captures: Input[] }>(`${HOME}inputs.json`)
  const { replies } = await loadInputs("publishing-defaults")
  const textOf = (text: string) => (text.startsWith("$") ? replies[text.slice(1)]! : text)
  const { url, drop } = await createEmptyDatabase()
  const app = await compose(configOf(url), { log })
  try {
    exitWithoutKey(app.models.missingSecrets)
    const { ingestion, usageOf } = wireIngestion(app)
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
      admitted.set(input.id, result.commit.changes.map(({ belief }) => belief))
      deliveries.push({ fixture: input.id, beliefs: result.commit.changes.length, usage: await usageOf(taskId) })
      console.error(`${input.id}: ${result.commit.changes.length} Beliefs`)
    })
    const own = await describeAdmitted(app, inputs.flatMap(({ id }) => admitted.get(id)!.map(ref => ({ fixture: id, ref }))))
    const publishing = reduceCorpus(await load<Corpus>(PUBLISHING), RESERVED_CAPTURES)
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
type Cell = { scenario: Scenario; configuration: string; repeat: number; variant: string | null }

// Each scenario is committed once. Every run then starts from a copy of that database, so all configurations and repeats
// see the same IDs and the same index.
async function prepare(scenario: Scenario, whole: FrozenCorpus, labels: Labels, encoder: EmbeddingModel): Promise<Base> {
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
    const baselines: Base["baselines"] = []
    for (const expectation of labels.expectationsOf(scenario.id)) {
      const alone: string[][] = []
      const tools: string[][] = []
      for (const name of expectation.focal) {
        const ref = { belief_id: index.stored(name) }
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
        // Every call above names no limit, and search and all Memory capabilities have the same default.
        budget: {
          A: { searches: expectation.focal.length, limit: SEARCH_LIMIT.default },
          B: { searches: expectation.focal.length * (1 + MEMORY_CAPABILITIES.length), limit: SEARCH_LIMIT.default },
        },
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
        hits: matches.slice(0, 20).map(({ ref }) => ({ belief_id: refs[ref]! })),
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
  const { experiment, arm } = values
  const variants = values.variants?.split(",") ?? null
  variants?.forEach(variantOf)
  if (variants && (!experiment || !values.ledger || !values.cap)) throw new Error("--variants needs --experiment, --ledger and --cap")
  if ((experiment === undefined) !== (arm === undefined && variants === null)) throw new Error("--experiment belongs with --arm or --variants")
  const own = limitsOf()
  // The limits of a variant hold inside these, which only stop a run that got out of hand.
  const limits = variants ? { ...own, tokensForOneSeed: 3_000_000, tokensForManySeeds: 3_000_000, modelCalls: 100, ...(values.snapshots && { timeoutMs: 900_000 }) } : own
  const settings = { ...DEFAULT_SETTINGS, limits }
  const snapshots = values.snapshots ? Snapshot.array().parse(await load(values.snapshots)) : null
  const judgments = values.judgments ? await load<Record<string, unknown>>(values.judgments) : {}
  let ledger: Ledger | null = null
  if (variants) {
    installEffort()
    ledger = await createLedger(values.ledger!, Number(values.cap))
  }

  const version = parseVersion(values.version)
  const corpus = await loadCorpus(version, values.cases)
  await refuseHeldOut(corpus as Corpus)
  const scenarios = await loadScenarios(version, values.cases)
  const wanted = values.only?.split(",") ?? scenarios.map(({ id }) => id)
  const unknown = wanted.filter(id => !scenarios.some(scenario => scenario.id === id))
  if (unknown.length > 0) throw new Error(`Unknown scenarios: ${unknown.join(", ")}`)
  const labels = await loadLabels(version, values.cases)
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
    bases[scenario.id] = await patiently(scenario.id, () => prepare(scenario, corpus, labels, encoder))
  })
  await save(`${out}/bases.json`, bases)

  const cells: Cell[] = Array.from({ length: Number(values.runs) }, (_, position) =>
    configurations.flatMap(configuration => chosen.flatMap(scenario => (variants ?? [null]).map(variant => ({ scenario, configuration, repeat: position + Number(values["first-repeat"]) - 1, variant })))),
  ).flat()
  if (values.resume) {
    const placeOf = (scenario: string, arm: string | null | undefined, repeat: number) => [scenario, arm, repeat].join()
    const isDone = new Set((await recordsOf(out)).filter(({ comparison }) => comparison?.experiment === experiment).map(({ scenario, comparison, repeat }) => placeOf(scenario, comparison?.arm, repeat)))
    cells.splice(0, cells.length, ...cells.filter(({ scenario, variant, repeat }) => !isDone.has(placeOf(scenario.id, variant, repeat))))
  }
  // Mixed, so that neither an hour nor the cache of the vendor belongs to one arm. The order is the same for the same batch.
  const batch = Date.now().toString(36)
  const orderOf = ({ scenario, repeat, variant }: Cell) => new Bun.CryptoHasher("sha256").update([batch, repeat, scenario.id, variant].join()).digest("hex")
  if (variants) cells.sort((a, b) => a.repeat - b.repeat || orderOf(a).localeCompare(orderOf(b)))
  const isolation: Isolation = mode === "solo" ? "unit" : "run"
  const provenance = { version, ...(await checkout()), embedding: JSON.stringify(encoder.space) }
  const common = { investigator: kind, seeds: choice, mode, limits, batch, provenance, isolation, ...(experiment && arm && { comparison: { experiment, arm } }) }
  // Each arm is a batch of its own, because a batch counts a repetition once.
  const armOf = (variant: string | null) => (variant && experiment ? { batch: `${batch}-${variant}`, comparison: { experiment, arm: variant }, ...(variantOf(variant).seedsPerUnit === 1 && { mode: "solo" as const, isolation: "unit" as const }) } : {})
  // Written first, so that `score` can count the runs that were lost.
  const plan: Plan = cells.map(({ scenario, configuration, repeat, variant }) => ({ ...common, ...armOf(variant), scenario: scenario.id, configuration, repeat }))
  await save(`${out}/plans/${batch}.json`, plan)
  let failed = 0
  let lost = 0
  // One run that breaks must not take the others with it: they cost money.
  // Loaded before the first run. While the local model fails to load, the searches of a run fail without stopping it.
  // The library asks the hub for a file on each start, and the hub sometimes refuses.
  if (cells.length > 0) await untilLoaded(() => encoder.embed(["warm"], { outsideRun: true }))
  await inParallel(cells, Number(values.parallel), cell =>
    (ledger ? ledger.whileRunning(() => perform(cell)) : perform(cell)).catch(error => {
      lost += 1
      console.error(`NOT RECORDED ${cell.scenario.id} ${cell.configuration} #${cell.repeat + 1}: ${String(error)}`)
    }),
  )
  await models.close()
  return { cells: cells.length - lost, failed, lost }

  async function perform({ scenario, configuration, repeat, variant: name }: Cell) {
    const variant: Variant | null = name === null ? null : variantOf(name)
    const separation = name === null ? null : separationOf(name)
    if (separation && snapshots) throw new Error(`${name} explores, so it cannot answer from a snapshot`)
    const separated: Separated[] = []
    // Repetitions go through the snapshots of a case in turn, so all arms of one repetition get the same.
    const recorded = snapshots?.filter(snapshot => snapshot.scenario === scenario.id)
    const snapshot = recorded && (recorded[repeat % recorded.length] ?? null)
    if (snapshots && !snapshot) throw new Error("There is no snapshot of this case")
    const evidence = new Set<string>()
    const base = bases[scenario.id]!
    const index = new CorpusIndex(corpus, base.refs)
    const own = corpusOf(corpus, scenario)
    const expectations = labels.expectationsOf(scenario.id)
    const focal = new Set(expectations.flatMap(({ focal }) => focal))
    const seeds = own.heads
      .filter(({ fixture }) => scenario.incoming.includes(fixture))
      .map(({ ref }) => index.nameOfLabel(ref))
      .filter(name => (choice === "all" && scenario.seeds !== "focal") || focal.has(name))
      .map(name => ({ name, ref: { belief_id: index.stored(name) } }))
    const size = variant?.seedsPerUnit ?? (mode === "solo" ? 1 : settings.batch.unitSize)
    const isAlone = variant?.seedsPerUnit !== undefined
    const { units, withdrawn } = await investigateUnits({
      what: scenario.id,
      databaseUrl: base.databaseUrl,
      units: Array.from({ length: Math.ceil(seeds.length / size) }, (_, part) => seeds.slice(part * size, (part + 1) * size)),
      isolation: isAlone ? "unit" : isolation, settings, encoder, log,
      existing: own.heads.map(({ ref }) => ({ belief_id: base.refs[ref]! })),
      async investigatorFor(app) {
        const read = await readFor(configuration, app, encoder, own.heads, base.refs)
        if (!create) return createStub(stub!, { read, index, expectations })
        const ports = { read, gateway: app.models.generation(ActorKind.Investigator) }
        if (!variant || !ledger) return create(ports)
        const prepared = preparedFor(scenario.id, variant, judgments, own.heads, index, expectations, seeds.map(({ name }) => name))
        const how: Setting = {
          name: name!, variant, scenario: scenario.id, seedsInGroup: seeds.length, limits: { tokens: limitsOf().tokensForManySeeds, calls: limitsOf().modelCalls },
          snapshot: snapshot ?? null, ...prepared, note: ledger.note, admit: ledger.admit, sawEvidence: digest => evidence.add(digest),
        }
        return separation ? separate(create, ports, how, separation, done => separated.push(done)) : vary(create, ports, how)
      },
    })
    const record: RunRecord = {
      ...common, ...armOf(name), scenario: scenario.id, configuration, repeat,
      captures: own.captures.map(({ fixture }) => fixture), refs: base.refs, baselines: base.baselines, units, withdrawn: withdrawn.map(ref => index.nameOf(ref)),
    }
    failed += units.filter(({ error }) => error !== null).length
    await save(`${out}/runs/${[kind.replace(":", "-"), configuration, values.limits, choice, mode, scenario.id, record.batch, repeat].join("_")}.json`, snapshot ? { ...record, snapshot: snapshot.run, evidence: [...evidence] } : separation ? { ...record, separated } : record)
    console.error(`${scenario.id} ${name ?? configuration} #${repeat + 1}: ${units.map(({ error, ms }) => error ?? `${Math.round(ms / 100) / 10} s`).join(", ")}`)
  }
}

async function untilLoaded(load: () => Promise<unknown>, tries = 15) {
  for (let left = tries; ; left -= 1) {
    try {
      return await load()
    } catch (error) {
      if (left === 1) throw error
      await Bun.sleep(20_000)
    }
  }
}

async function plansOf(out: string): Promise<Plan> {
  const files = await readdir(`${out}/plans`).catch(() => [])
  return (await Promise.all(files.map(name => load<Plan>(`${out}/plans/${name}`)))).flat()
}

async function recordsOf(out: string): Promise<RunRecord[]> {
  const files = (await readdir(`${out}/runs`)).filter(name => name.endsWith(".json")).sort()
  return Promise.all(files.map(name => load<RunRecord>(`${out}/runs/${name}`)))
}

async function score(out: string) {
  const records = await recordsOf(out)
  if (records.length === 0) throw new Error("There is no run to score")
  const version = parseVersion(values.version)
  const corpus = await loadCorpus(version, values.cases)
  await refuseHeldOut(corpus as Corpus)
  checkIdentities(records)
  const verdicts = values.verdicts ? await load<Verdicts>(values.verdicts) : {}
  const { summary, sheet, template, trajectories } = report(records, corpus, await loadLabels(version, values.cases), verdicts, await plansOf(out))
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
    values.version = String(DEFAULT_VERSION)
    for (const name of Object.keys(STUBS)) {
      values.investigator = `stub:${name}`
      values.only = scenariosFor(name, await loadScenarios(DEFAULT_VERSION), await loadLabels(DEFAULT_VERSION)).join(",")
      if ((await run(out)).lost > 0) throw new Error("A run was not recorded, so the test is incomplete. Run it again.")
    }
    const { checkStubs } = await import("./eval-investigator-stubs")
    const [records, plan] = [await recordsOf(out), await plansOf(out)]
    const lines = []
    // The same runs under every version, because the scores of version 1 are still compared.
    for (const version of VERSIONS) lines.push(...checkStubs(records, await loadCorpus(version), await loadLabels(version), plan))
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
  // Keeps what recorded live runs explored, for final answers from the same evidence.
  snapshot: async () => save(values.snapshots ?? `${outDir()}/snapshots.json`, snapshotsOf(await recordsOf(outDir()), values.arm ?? "group")),
  selftest,
  check: async () => {
    if (!values.cases) throw new Error("--cases <folder> is required")
    const version = parseVersion(values.version)
    const [corpus, scenarios] = [await loadCorpus(version, values.cases), await loadScenarios(version, values.cases)]
    await refuseHeldOut(corpus as Corpus)
    ;(await loadLabels(version, values.cases)).check(corpus, scenarios)
    console.log(`${scenarios.length - (await loadScenarios(version)).length} added cases fit their corpus and labels`)
  },
  drop: () => drop(outDir()),
}
const step = STEPS[positionals[0] ?? ""]
if (!step) throw new Error(`The step must be one of ${Object.keys(STEPS).join(", ")}`)
await step()

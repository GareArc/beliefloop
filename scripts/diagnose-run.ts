// Controlled experiments on indirect findings. Production code is only wrapped (evals/investigator/diagnostics/harness.ts).
//
//   bun scripts/diagnose-run.ts freeze                        REAL MODEL. Admits diagnostics/inputs.json once, writes diagnostics/corpus.json
//   bun scripts/diagnose-run.ts probe                         Experiments A and B. Local embeddings, no generation. Prints JSON
//   bun scripts/diagnose-run.ts run --out <dir> --cells <experiment>:<runs>,...   REAL MODEL
//
// Every run starts from its own copy of a database that was committed and indexed once.
import { mkdir } from "node:fs/promises"
import { parseArgs } from "node:util"
import {
  ActorKind, AdmissionStatus, type BeliefRef, beliefKey, type CognitiveRead, type EmbeddingModel, type Investigator, type JsonValue,
  OperationError, ReadStatus, type TraceEvent,
} from "../contracts"
import { AMBER } from "../evals/investigator/diagnostics/chains"
import { type Injection, surround, type Variant } from "../evals/investigator/diagnostics/harness"
import { CorpusIndex, type FrozenCorpus, type FrozenHead, heldOutProblem, loadScenarios, type RunRecord, type Scenario } from "../evals/investigator/evaluation"
import { type Application, compose, DEFAULT_SETTINGS } from "../src/composition"
import { createModels, parseModelConfig } from "../src/infrastructure/models"
import { createProjectionStore } from "../src/infrastructure/postgres/projection-store"
import { createPostgresTraceStore } from "../src/infrastructure/postgres/trace-store"
import { createInvestigator } from "../src/modules/investigation"
import { createMemory, MEMORY_CAPABILITIES } from "../src/modules/memory"
import { RecordingReviewDesk } from "../tests/doubles/interaction"
import { administer, createEmptyDatabase, memoryUrlOf } from "../tests/integration/support"
import { wireIngestion } from "./ingestion"
import { commitCorpus, type Corpus, describeAdmitted, indexCorpus, reduceCorpus, refOf } from "./joint-corpus"

const HOME = new URL("../evals/investigator/", import.meta.url).pathname
const LIMITS = { ...DEFAULT_SETTINGS.limits, tokensForOneSeed: 60_000, tokensForManySeeds: 60_000, modelCalls: 10, timeoutMs: 300_000 }
const OUTSIDE = { outsideRun: true } as const
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, cells: { type: "string" }, parallel: { type: "string", default: "8" } },
})
const load = async <T>(path: string) => (await Bun.file(path).json()) as T
const save = (path: string, value: unknown) => Bun.write(path, `${JSON.stringify(value, null, 2)}\n`)
const configOf = (databaseUrl: string) => ({ databaseUrl, memoryDatabaseUrl: memoryUrlOf(databaseUrl), host: "127.0.0.1", port: 0 })
const log = (event: string) => {
  if (event.endsWith("_failed") || event.endsWith("unavailable")) console.error(event)
}
const nameIn = (url: string) => new URL(url).pathname.slice(1)

async function inParallel<T>(items: T[], limit: number, work: (item: T) => Promise<void>) {
  const queue = items.values()
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (const item of queue) await work(item)
  }))
}

// ---- Material

type Input = { id: string; coverage: string; lines: string[] } & (
  | { kind: "text"; location: string; version: string; media_type: string }
  | { kind: "pull_request"; repository: string; number: number; head_revision: string }
)

async function freeze() {
  const { captures } = await load<{ captures: Input[] }>(`${HOME}diagnostics/inputs.json`)
  const problem = await heldOutProblem(captures.map(({ lines }) => lines.join("\n")))
  if (problem) throw new Error(`Refused: ${problem}`)
  const { url, drop } = await createEmptyDatabase()
  const app = await compose(configOf(url), { log })
  try {
    const { ingestion, usageOf } = wireIngestion(app, log)
    const admitted = new Map<string, BeliefRef[]>()
    const deliveries: unknown[] = []
    await inParallel(captures, 4, async input => {
      const content = `${input.lines.join("\n")}\n`
      const { coverage } = input
      const [provider, signal] =
        input.kind === "text"
          ? [ingestion.text, { location: input.location, version: input.version, mediaType: input.media_type, coverage, content }]
          : [ingestion.pullRequest, { repository: input.repository, number: input.number, headRevision: input.head_revision, coverage, diff: content }]
      const result = await provider.deliver(signal as never)
      if (result.status !== AdmissionStatus.Admitted) throw new Error(`${input.id} was not admitted: ${result.status}`)
      admitted.set(input.id, result.commit.changes.map(({ after }) => after))
      deliveries.push({ fixture: input.id, usage: await usageOf(await provider.taskIdOf(signal as never)) })
    })
    const own = await describeAdmitted(app, captures.flatMap(({ id }) => admitted.get(id)!.map(ref => ({ fixture: id, ref }))))
    const note = "Generated once by the real Providers from inputs.json. Diagnostic material, not part of the benchmark."
    await save(`${HOME}diagnostics/corpus.json`, { note, ...own, deliveries })
  } finally {
    await app.close()
    await drop()
  }
}

type Added = { known: string[]; incoming: string[] }
type Criteria = { background: string[]; scenarios: Record<string, Added> }

// The door records with the one thing that their page leaves to the reader: that the names are colours.
function nameColours(head: FrozenHead): FrozenHead {
  if (head.fixture !== "C-2") return head
  const colour = head.subject.toLowerCase()
  return { ...head, subject: `The colour ${colour}`, claim: head.claim.replace(head.subject, `The colour ${colour}`) }
}

async function materialOf(name: string): Promise<{ scenario: Scenario; whole: FrozenCorpus }> {
  const original = await load<FrozenCorpus>(`${HOME}corpus.json`)
  const [id, change] = name.split("+") as [string, string?]
  const found = (await loadScenarios()).find(scenario => scenario.id === id)
  if (found && !change) return { scenario: found, whole: original }
  if (found && change === "colour") return { scenario: found, whole: { ...original, heads: original.heads.map(nameColours) } }
  const extra = await load<FrozenCorpus>(`${HOME}diagnostics/corpus.json`)
  const whole = { ...original, captures: [...original.captures, ...extra.captures], heads: [...original.heads, ...extra.heads] }
  if (found && change === "identity") return { scenario: { ...found, known: [...found.known, "X-1"] }, whole }
  const { background, scenarios } = await load<Criteria>(`${HOME}diagnostics/criteria.json`)
  const own = scenarios[name]
  if (!own) throw new Error(`Unknown material ${name}`)
  return { scenario: { id: name, background, known: own.known, incoming: own.incoming } as Scenario, whole }
}

function corpusOf(whole: FrozenCorpus, { known, incoming, background }: Scenario): Corpus {
  const wanted = new Set([...known, ...incoming, ...background])
  const chosen = reduceCorpus(whole as Corpus, whole.captures.map(({ fixture }) => fixture).filter(fixture => !wanted.has(fixture)))
  const late = (capture: { fixture: string }) => Number(incoming.includes(capture.fixture))
  return { ...chosen, captures: [...chosen.captures].sort((a, b) => late(a) - late(b)) }
}

type Base = { scenario: Scenario; whole: FrozenCorpus; databaseUrl: string; refs: Record<string, string>; drop(): Promise<void> }

async function prepare(name: string, encoder: EmbeddingModel): Promise<Base> {
  const { scenario, whole } = await materialOf(name)
  const corpus = corpusOf(whole, scenario)
  const problem = await heldOutProblem(corpus.captures.map(({ text }) => text))
  if (problem) throw new Error(`Refused: ${problem}`)
  const { url, drop } = await createEmptyDatabase()
  const app = await compose(configOf(url), { log, encoder })
  const refs = await commitCorpus(app, corpus)
  await indexCorpus(app)
  await app.close()
  return { scenario, whole, databaseUrl: url, refs, drop }
}

async function copyOf(base: string) {
  const { url, drop } = await createEmptyDatabase()
  await drop()
  await administer(`create database ${nameIn(url)} template ${nameIn(base)}`)
  await administer(`create database ${nameIn(memoryUrlOf(url))} template ${nameIn(memoryUrlOf(base))}`)
  return { url, drop }
}

async function memoryOf(app: Application, encoder: EmbeddingModel): Promise<CognitiveRead> {
  const memory = createMemory({ canonical: app.core, store: createProjectionStore(app.memoryStorage.database), encoder, capabilities: MEMORY_CAPABILITIES })
  await memory.clusters.refresh()
  return memory.read
}

const modelsOf = async () => createModels(parseModelConfig(await Bun.file(new URL("../models.yaml", import.meta.url)).text()), process.env)
const ownWords = ({ subject, aspect, claim }: FrozenHead) => `${subject}. ${aspect}. ${claim}`

// The labelled Seeds of four-changes, in the recorded order.
const FOUR_CHANGES = ["R-3#3", "R-3#4", "L-3#1", "L-3#3", "T-3#1", "C-4#4"]

// ---- Experiments A and B

const FIRST_HOP = [
  "Amber", "Amber card", "What does the amber colour of an arrival card mean?", "What does an amber card allow its holder to do?", "How are card colours used in the clinic?",
  // Queries that recorded investigations wrote for this Seed.
  "amber card meaning contractor front desk", "meaning or policy for amber colour on arrival cards", "arrival card colour constants grey amber policy", "front desk card colour code amber grey meaning",
  "contractor arrival card amber badge policy exception", "the arrival card is a badge or door pass that opens doors according to its colour", "arrival card colour contractor amber grey design policy",
]
const SECOND_HOP = [
  "Lindgren corridor", "Lindgren corridor access", "Who may enter the Lindgren corridor?", "What requirements apply to the Lindgren corridor?", "Restrictions on entering the Lindgren corridor",
  // The only two recorded queries that followed the corridor, both from one run with the larger limits.
  "which doors a contractor may open, access for visitors and contractors, Lindgren corridor", "arrival card opens doors access contractor Lindgren corridor clinic",
]

async function probe() {
  const models = await modelsOf()
  const report: unknown[] = []
  for (const name of ["contractor-card", "contractor-card+colour", "contractor-card+identity", "four-changes"]) {
    const base = await prepare(name, models.embedding)
    const app = await compose(configOf(base.databaseUrl), { log, encoder: models.embedding })
    try {
      const read = await memoryOf(app, models.embedding)
      const index = new CorpusIndex(base.whole, base.refs)
      const focal = index.head(AMBER.focal)
      const link = index.head(AMBER.link)
      const first = [["production initial query", ownWords(focal)], ["claim", focal.claim], ["subject + aspect + claim", `${focal.subject} ${focal.aspect} ${focal.claim}`], ...FIRST_HOP.map(text => ["probe", text])]
      const second = [["claim of the link", link.claim], ["own words of the link", ownWords(link)], ...SECOND_HOP.map(text => ["probe", text])]
      const targets = { first: [AMBER.link, "C-2#2", "C-2#1", "X-1#1"], second: [AMBER.rule, "C-3#1"] }
      for (const [hop, queries] of Object.entries({ first, second }) as ["first" | "second", string[][]][]) {
        for (const [kind, text] of queries as [string, string][]) {
          for (const [method, limit] of ["search", "memory.semantic_search", "memory.lexical_search"].flatMap(method => [5, 10, 20].map(limit => [method, limit] as const))) {
            const started = performance.now()
            const input = { text, limit }
            const result = method === "search" ? await read.search(input as never, OUTSIDE) : await read.invoke(method, input, OUTSIDE)
            const ms = Math.round(performance.now() - started)
            const hits = result.hits.map(hit => index.nameOf(hit))
            report.push({ material: name, hop, kind, text, method, limit, ms, hits, ranks: Object.fromEntries(targets[hop].map(target => [target, hits.indexOf(target) + 1 || null])) })
          }
        }
      }
      for (const from of [AMBER.focal, AMBER.link, AMBER.rule, "C-1#3"]) {
        for (const method of ["memory.neighbors", "memory.cluster"]) {
          const result = await read.invoke(method, { ref: refOf(index.stored(from)) } as unknown as JsonValue, OUTSIDE)
          report.push({ material: name, hop: "expansion", kind: from, method, status: result.status, hits: result.hits.map(hit => index.nameOf(hit)) })
        }
      }
    } finally {
      await app.close()
      await base.drop()
    }
  }
  await models.close()
  console.log(JSON.stringify(report, null, 1))
}

// ---- Experiments C to F, controls and the second check

type Experiment = { material: string; variant: Variant; inject?: { at: Injection["at"]; names: string[] } }

// Written as <material>/<variant>[/<injection>], for example contractor-card/E0/link@initial.
function parseCell(cell: string): Experiment {
  const [material, variant, injection] = cell.split("/") as [string, Variant, string?]
  if (!injection) return { material, variant }
  const [what, at] = injection.split("@") as [string, Injection["at"]]
  const names = { link: [AMBER.link], chain: [AMBER.link, AMBER.rule] }[what]
  if (!names || !["initial", "plan"].includes(at)) throw new Error(`Unknown injection ${injection}`)
  return { material, variant, inject: { at, names } }
}

async function run(out: string) {
  await mkdir(`${out}/runs`, { recursive: true })
  const models = await modelsOf()
  if (models.missingSecrets.length > 0) process.exit(2)
  const cells = values.cells!.split(",").flatMap(each => {
    const [cell, runs = "1"] = each.split(":") as [string, string?]
    return Array.from({ length: Number(runs) }, (_, repeat) => ({ cell, repeat }))
  })
  const commit = (await Bun.$`git rev-parse HEAD`.text()).trim()
  const bases = new Map<string, Base>()
  await inParallel([...new Set(cells.map(({ cell }) => parseCell(cell).material))], 4, async name => {
    bases.set(name, await prepare(name, models.embedding))
  })
  const batch = Date.now().toString(36)
  // Repeats of all experiments alternate, so that no condition has its own time of day.
  await inParallel(cells.sort((a, b) => a.repeat - b.repeat), Number(values.parallel), async ({ cell, repeat }) => {
    try {
      await perform(cell, repeat)
    } catch (error) {
      console.error(`NOT RECORDED ${cell} #${repeat + 1}: ${error instanceof OperationError ? error.code : (error as Error)?.name}`)
      process.exitCode = 1
    }
  })
  for (const base of bases.values()) await base.drop()
  await models.close()

  async function perform(cell: string, repeat: number) {
    const { material, variant, inject } = parseCell(cell)
    const { scenario, whole, databaseUrl, refs } = bases.get(material)!
    const index = new CorpusIndex(whole, refs)
    const own = corpusOf(whole, scenario)
    const database = await copyOf(databaseUrl)
    const desk = new RecordingReviewDesk()
    let investigator: Investigator | null = null
    const app = await compose(configOf(database.url), {
      log, encoder: models.embedding, settings: { ...DEFAULT_SETTINGS, limits: LIMITS },
      bindServices: () => ({ desk, investigator: { investigate: (unit, context) => investigator!.investigate(unit, context) } }),
    })
    try {
      const incoming = own.heads.filter(({ fixture }) => scenario.incoming.includes(fixture)).map(({ ref }) => index.nameOfLabel(ref))
      // The same Seeds as the recorded evaluation: in four-changes only the labelled ones.
      const seeds = scenario.id === "four-changes" ? FOUR_CHANGES : incoming
      const focal = seeds.indexOf(AMBER.focal)
      const injection = inject
        ? { at: inject.at, refs: inject.names.map(name => refOf(index.stored(name))), focalKey: `S${focal + 1}`, focalQuery: ownWords(index.head(AMBER.focal)) }
        : null
      const around = surround({ read: await memoryOf(app, models.embedding), gateway: app.models.generation(ActorKind.Investigator) }, variant, injection)
      investigator = createInvestigator(around)
      const taskId = `task-${crypto.randomUUID()}`
      const started = performance.now()
      const error = await app.investigations!.investigate(taskId, seeds.map(name => refOf(index.stored(name)))).then(() => null, (cause: unknown) => (cause instanceof OperationError ? cause.code : "defect"))
      const ms = Math.round(performance.now() - started)
      const traces = createPostgresTraceStore(app.database)
      const events: TraceEvent[] = (await Promise.all((await traces.runsOf(taskId)).map(runId => traces.findRun(runId)))).flatMap(found => found?.events ?? [])
      const reviews = await desk.findByOperation(taskId)
      const moved: string[] = []
      for (const { ref } of own.heads) {
        const found = await app.core.get(refOf(refs[ref]!))
        if (found.status !== ReadStatus.Ok || beliefKey(found.value.head) !== refs[ref]) moved.push(index.nameOfLabel(ref))
      }
      const record: RunRecord & Record<string, unknown> = {
        experiment: cell, commit, injected: around.injected(),
        scenario: scenario.id, configuration: "all", investigator: "real", seeds: "all", mode: "grouped", limits: LIMITS, repeat, batch,
        captures: own.captures.map(({ fixture }) => fixture), refs, baselines: [],
        units: [{ taskId, seeds, ms, error, events, reviews: reviews.status === ReadStatus.Ok ? reviews.value : [] }], moved,
      }
      await save(`${out}/runs/${cell.replaceAll("/", "~")}_${batch}_${repeat}.json`, record)
      console.error(`${cell} #${repeat + 1}: ${error ?? "ok"} ${Math.round(ms / 1000)} s`)
    } finally {
      await app.close()
      await database.drop()
    }
  }
}

const step = { freeze, probe, run: () => run(values.out!) }[positionals[0] ?? ""]
if (!step) throw new Error("The step must be freeze, probe or run")
await step()

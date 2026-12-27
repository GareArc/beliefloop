// Runs one repetition of a counterfactual group and its cases through the real composition, and writes down what
// happened. It judges nothing: scripts/eval-gate3-score.ts does, and this file never sees an expected action. Every
// state is a database of its own. The steps and the reasons for them are in evals/gate3/README.md.
import { createHash } from "node:crypto"
import { SQL } from "bun"
import {
  ActorKind,
  type ActorRef,
  type AdmissionResult,
  AdmissionStatus,
  type Belief,
  beliefKey,
  type BeliefRef,
  BeliefState,
  type CommitFeedEntry,
  type EmbeddingModel,
  type HumanSignal,
  type Id,
  type JsonValue,
  type PreparedSource,
  ReadStatus,
  resolutionSignal,
  ReviewDelivery,
  type Ticket,
  type TicketRecord,
  type TraceEvent,
  TraceEventName,
  type TraceReuse,
} from "../contracts"
import type { ScenarioInputs } from "../evals/scenario"
import { type Application, compose, DEFAULT_SETTINGS, type Settings } from "../src/composition"
import { candidates } from "../src/infrastructure/postgres/schema/scheduling"
import { traceRuns } from "../src/infrastructure/postgres/schema/trace"
import { createPostgresTraceStore } from "../src/infrastructure/postgres/trace-store"
import { CandidateState } from "../src/runtime/candidates"
import { administer, memoryUrlOf } from "../tests/integration/support"
import type { Forwarder } from "./eval-gate3-forwarder"
import type { GroupName } from "./eval-gate3-group"

// ---- What to run. `reply` and `id` name something for the evaluator, so neither ever reaches the application.

export type Branch = { name: string; known: string[]; incoming: string; reply: string | null }
export type Plan = {
  group: GroupName
  // Only for a group from outside the repository.
  folder?: string
  hash?: string
  // What a run on this group may be called. The plans of the first runs do not have it.
  evidence?: string
  isLocked: boolean
  sha: string
  isClean: boolean
  inputs: Record<string, string>
  modelsHash: string
  quietMs: number
  // The settings that differ from the defaults of the product.
  changedSettings: Record<string, { default: JsonValue; used: JsonValue }>
  // The first three are the counterfactual worlds, in the order control, a, b.
  branches: Branch[]
}

export const WORLDS = ["control", "a", "b"] as const

// ---- What is written down

export type Fingerprint = { tables: Record<string, { rows: number; hash: string }>; hash: string }
export type Identity = { core: Fingerprint; memory: Fingerprint; search: string }

export type StepRecord = { step: string; startedAt: string; ms: number; detail: JsonValue }
export type RunRecord = {
  runId: Id
  taskId: Id
  actor: ActorKind | null
  // Which of the Providers, for example.
  actorId: Id | null
  startedAt: string | null
  // Without what a model was asked and answered. Reads, decisions and charges are complete.
  events: TraceEvent[]
}
export type SourceRecord = { id: Id; location: string; contentHash: string; text: string }
export type StateRecord = {
  name: string
  branch: Branch | null
  // The state this one was cloned from, with its identity then and that of this clone before anything ran on it.
  origin: { name: string; identity: Identity } | null
  identity: Identity | null
  databases: { core: string; memory: string }
  steps: StepRecord[]
  // The operations of the admitted captures, by the ID of the capture.
  admissions: Record<string, { operationId: Id; result: AdmissionResult }>
  // The Ticket that the known captures led to. Every state cloned from one base resolves the same one.
  chosen: { ticketId: Id; captures: string[]; outOf: number } | null
  feedback: Feedback | null
  incoming: { startedAt: string } | null
  restarts: { startedAt: string; watermark: number; waiting: Id[]; published: Id[] }[]
  commits: CommitFeedEntry[]
  // Only the runs of this state. Those of its origin stand in the record of the origin.
  runs: RunRecord[]
  tickets: TicketRecord[]
  candidates: { operationId: Id; resultIndex: number; outputIndex: number; state: string; round: number; reason: string | null; ticketId: Id | null }[]
  sources: SourceRecord[]
  // What the product's own trace says about the resolved Ticket at the end.
  traced: { reuse: TraceReuse[]; sources: Id[]; unavailable: JsonValue } | null
  // Hashes of the instructions that each kind of request had, and of each tool that was offered.
  prompts: Record<string, string[]>
  // Texts for the evaluator that stand in what a model was asked. Must be empty.
  leaks: string[]
  problems: { event: string; detail: JsonValue }[]
  error: string | null
  ms: number
}
export type Feedback = {
  entry: "resolution" | "statement"
  operationId: Id
  startedAt: string
  admission: AdmissionResult | null
  // What a second delivery of the same feedback changed.
  repeated: { resolvedAgain: string | null; resolvedOtherwise: string | null; processedAgain: number; delivery: AdmissionResult; watermarks: [number, number] } | null
}

export type RunOptions = {
  plan: Plan
  inputs: ScenarioInputs
  settings: Settings
  forwarder: Forwarder
  encoder: EmbeddingModel
  // Prefix of the names of all databases of this repetition.
  prefix: string
  parallel: number
  save(record: StateRecord): Promise<void>
  say(line: string): void
}

// ---- Settings

// Only the quiet window. It is a real wait here, because the clock of the runner is the real one.
export const settingsFor = (quietMs: number): Settings => ({ ...DEFAULT_SETTINGS, candidates: { ...DEFAULT_SETTINGS.candidates, quietMs } })

export function changedSettings(used: object, standard: object = DEFAULT_SETTINGS, path = ""): Plan["changedSettings"] {
  const keys = new Set([...Object.keys(used), ...Object.keys(standard)])
  return Object.assign(
    {},
    ...[...keys].map(key => {
      const [own, other] = [used, standard].map(value => (value as Record<string, unknown>)[key])
      const name = path + key
      if (typeof own === "object" && own !== null && typeof other === "object" && other !== null) return changedSettings(own, other, `${name}.`)
      return own === other ? {} : { [name]: { default: other ?? null, used: own ?? null } }
    }),
  )
}

// ---- Databases

const ADMIN = new URL(process.env.TEST_DATABASE_URL ?? `postgres://beliefloop:beliefloop@127.0.0.1:${process.env.DB_PORT ?? 54320}/beliefloop`)
export function urlsOf(name: string): { databaseUrl: string; memoryDatabaseUrl: string } {
  const url = new URL(ADMIN)
  url.pathname = `/${name}`
  return { databaseUrl: url.href, memoryDatabaseUrl: memoryUrlOf(url.href) }
}

export async function dropState(name: string): Promise<void> {
  await administer(`drop database if exists ${name} with (force)`)
  await administer(`drop database if exists ${name}_memory with (force)`)
}

// PostgreSQL copies a database only while nobody uses it. The application is closed then, but a pool can take a moment.
async function cloneState(from: string, to: string): Promise<void> {
  await dropState(to)
  for (const suffix of ["", "_memory"]) {
    await administer(`select pg_terminate_backend(pid) from pg_stat_activity where datname = '${from}${suffix}'`)
    await administer(`create database ${to}${suffix} template ${from}${suffix}`)
  }
}

const sha256 = (text: string | Uint8Array) => createHash("sha256").update(text).digest("hex")

// Every row of every table, whatever tables a version has.
export async function fingerprintOf(url: string): Promise<Fingerprint> {
  const client = new SQL(url, { max: 1 })
  try {
    const found: { name: string }[] = await client.unsafe(
      `select format('%I.%I', table_schema, table_name) as name from information_schema.tables
       where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema') order by 1`,
    )
    const tables: Fingerprint["tables"] = {}
    for (const { name } of found) {
      const [row] = await client.unsafe(`select count(*)::int as rows, coalesce(md5(string_agg(md5(t::text), '' order by md5(t::text))), '') as hash from ${name} t`)
      tables[name] = { rows: row.rows, hash: row.hash }
    }
    return { tables, hash: sha256(JSON.stringify(tables)) }
  } finally {
    await client.close()
  }
}

// ---- One state while its application runs

// Neither the question nor its answer stands in it, so all three worlds can hold the same two turns.
const DISCUSSION = ["I cannot tell this from the records. I will ask the people who decide it.", "I have spoken with them. The conclusion will say what they confirmed."]
const PROBLEM = /failed|halted|unavailable|lost|interrupted|incomplete|not_|unexpected/
const MAX_SETTLING_ROUNDS = 12

const messageOf = (error: unknown) => (error instanceof Error ? `${error.name}: ${error.message}` : String(error))
const json = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value ?? null))

async function openState({ plan, inputs, settings, forwarder, encoder, prefix, say }: RunOptions, name: string, origin: StateRecord["origin"], branch: Branch | null, inherited: ReadonlySet<Id>) {
  const database = `${prefix}_${name.replaceAll("-", "_")}`
  const began = performance.now()
  const record: StateRecord = {
    name,
    branch,
    origin,
    identity: null,
    databases: { core: database, memory: `${database}_memory` },
    steps: [],
    admissions: {},
    chosen: null,
    feedback: null,
    incoming: null,
    restarts: [],
    commits: [],
    runs: [],
    tickets: [],
    candidates: [],
    sources: [],
    traced: null,
    prompts: {},
    leaks: [],
    problems: [],
    error: null,
    ms: 0,
  }
  const start = () =>
    compose(
      { ...urlsOf(database), host: "127.0.0.1", port: 0 },
      {
        settings,
        encoder,
        modelConfig: forwarder.modelConfigFor(name),
        log(event, fields = {}) {
          if (PROBLEM.test(event) || fields.state === "failed" || (event === "attempt_settled" && fields.code)) record.problems.push({ event, detail: json(fields) })
        },
      },
    )
  let app: Application = await start()

  // Going on without the vendor would only record refusals as if they were results.
  const requireVendor = () => {
    const refusal = forwarder.refusal()
    if (refusal) throw new Error(`Stopped, because the provider refused a call (HTTP ${refusal.status})`)
  }

  async function step<T>(label: string, work: () => Promise<T>, describe: (value: T) => unknown = value => value): Promise<T> {
    const [startedAt, started] = [new Date().toISOString(), performance.now()]
    requireVendor()
    const note = (detail: unknown) => record.steps.push({ step: label, startedAt, ms: Math.round(performance.now() - started), detail: json(detail) })
    try {
      const value = await work()
      note(describe(value))
      say(`${name}: ${label}, ${Math.round((performance.now() - started) / 1000)} s`)
      requireVendor()
      return value
    } catch (error) {
      note({ error: messageOf(error) })
      throw error
    }
  }

  const close = async () => {
    await app.investigations.runtime.stop()
    await app.close()
  }
  const watermark = async () => (await app.core.snapshot()).watermark
  const ticketsNow = async () => (await app.interaction.list({ limit: 200 })).findings
  const candidatesNow = () => app.database.db.select().from(candidates)

  // An answer that failed for a moment is asked for again, as collection and M6 do.
  async function delivered(deliver: () => Promise<AdmissionResult>): Promise<AdmissionResult> {
    for (let attempt = 1; ; attempt++) {
      const result = await deliver()
      if (result.status !== AdmissionStatus.Failed || !result.failure.retryable || attempt === settings.attempts) return result
      await Bun.sleep(settings.retryDelayMs)
    }
  }

  async function admit(capture: string): Promise<void> {
    const found = inputs.captures.find(({ source }) => source.id === capture)
    if (!found) throw new Error(`There is no capture ${capture}`)
    const { operationId, deliver } = await deliveryOf(app, found)
    const result = await step(`admit ${capture}`, () => delivered(deliver), result => (result.status === AdmissionStatus.Admitted ? { status: result.status, beliefs: result.commit.changes.length } : result))
    record.admissions[capture] = { operationId, result }
  }

  const drain = (label: string) => step(label, () => app.investigations.runtime.drain())

  // The application ends and starts again on the same databases. Between the two, whatever waits is only what was stored.
  async function restart(): Promise<void> {
    const waiting = (await candidatesNow()).filter(({ state }) => state === CandidateState.Waiting || state === CandidateState.Reviewing)
    record.restarts.push({
      startedAt: new Date().toISOString(),
      watermark: await watermark(),
      waiting: waiting.map(({ operationId }) => operationId),
      published: (await ticketsNow()).map(({ ticket }) => ticket.id),
    })
    await step("restart", async () => {
      await close()
      app = await start()
    })
  }

  // Goes on until nothing waits: Seeds, retries, and candidates in their quiet window. Between the last commit of the
  // investigation and the publication of its questions lies a restart, every time.
  async function settle(label: string): Promise<void> {
    let last = await drain(`${label}: investigate`)
    await restart()
    let held = 0
    for (let round = 1; round <= MAX_SETTLING_ROUNDS; round++) {
      if (last.pending + last.waitingSeeds + last.waitingCandidates === 0 || last.halted) return
      // The allowance of the hour is used up. Another drain in the same hour would change nothing.
      if (last.waitingCandidates === 0 && last.waitingSeeds > 0 && ++held > 2) break
      if (last.waitingCandidates > 0) await Bun.sleep(settings.candidates.quietMs)
      last = await drain(`${label}: review ${round}`)
    }
    record.problems.push({ event: "not_settled", detail: json({ label, ...last }) })
  }

  async function chooseTicket(): Promise<Ticket | null> {
    const published = (await ticketsNow()).map(({ ticket }) => ticket)
    const choice = chooseAmong(published, await commitsOf(app), record.admissions)
    record.chosen = choice && { ticketId: choice.ticket.id, captures: choice.captures, outOf: published.length }
    return choice?.ticket ?? null
  }

  const people = (): [Id, Id] => {
    const [resolver, other = resolver] = app.directory.members
    return [resolver!.id, other!.id]
  }
  async function discuss(ticketId: Id): Promise<void> {
    const [resolver, other] = people()
    for (const [index, text] of DISCUSSION.entries()) await app.interaction.comment(ticketId, { personId: index === 0 ? other : resolver, text })
  }

  // The confirmed conclusion ends the discussion of the Ticket. Without a Ticket the same words come as a statement, which
  // the scorer reports as a gap in the path.
  async function giveFeedback(ticket: Ticket | null, conclusion: string): Promise<void> {
    const startedAt = new Date().toISOString()
    const [resolver, other] = people()
    if (!ticket) {
      const author: ActorRef = { kind: ActorKind.Human, id: resolver }
      const signal: HumanSignal = { submissionId: "statement-1", author, turns: [{ speaker: author, text: conclusion }] }
      const operationId = await app.ingestion.human.taskIdOf(signal)
      const admission = await step("state the feedback", () => delivered(() => app.ingestion.human.deliver(signal)), ({ status }) => ({ status }))
      record.feedback = { entry: "statement", operationId, startedAt, admission, repeated: null }
      return
    }
    const { interaction, ingestion } = app
    const resolved = await step("resolve the Ticket", () => interaction.resolve(ticket.id, { personId: resolver, conclusion }), ({ status }) => ({ status }))
    if (!("resolution" in resolved)) throw new Error(`The Ticket was ${resolved.status}`)
    const signal = resolutionSignal(ticket, resolved.resolution)
    const operationId = await ingestion.human.taskIdOf(signal)
    record.feedback = { entry: "resolution", operationId, startedAt, admission: null, repeated: null }
    record.feedback.admission = await step("hand the resolution over", async () => {
      for (let attempt = 1; attempt <= settings.attempts; attempt++) {
        const processed = (await interaction.processResolutions()).find(({ ticketId }) => ticketId === ticket.id)
        if (processed?.admission) return processed.admission
        await Bun.sleep(settings.retryDelayMs * 2 ** (attempt - 1))
      }
      return null
    }, admission => ({ status: admission?.status ?? "pending" }))

    const before = await watermark()
    record.feedback.repeated = await step("deliver the feedback again", async () => {
      const again = await interaction.resolve(ticket.id, { personId: resolver, conclusion })
      const otherwise = await interaction.resolve(ticket.id, { personId: other, conclusion: "Something else was decided." })
      const processedAgain = (await interaction.processResolutions()).length
      const delivery = await ingestion.human.deliver(signal, { causes: [ticket.candidate.operationId] })
      return {
        resolvedAgain: again.status,
        resolvedOtherwise: otherwise.status,
        processedAgain,
        delivery,
        watermarks: [before, await watermark()] as [number, number],
      }
    }, ({ delivery, ...rest }) => ({ ...rest, delivery: delivery.status }))
  }

  // What the model was asked is looked at here and not kept.
  async function runsNow(): Promise<RunRecord[]> {
    const store = createPostgresTraceStore(app.database)
    const rows = await app.database.db.select({ runId: traceRuns.runId }).from(traceRuns)
    const own = rows.filter(({ runId }) => !inherited.has(runId))
    const runs = await Promise.all(own.map(({ runId }) => store.findRun(runId)))
    return runs
      .flatMap(run => (run ? [run] : []))
      .map(({ runId, taskId, events }) => {
        const begin = events.find(({ name }) => name === TraceEventName.RunStarted)
        const actor = (begin?.data as { invocation: { actor: ActorRef } } | undefined)?.invocation.actor ?? null
        return { runId, taskId, actor: actor?.kind ?? null, actorId: actor?.id ?? null, startedAt: begin?.timestamp ?? null, events }
      })
      .sort((a, b) => (a.startedAt ?? "").localeCompare(b.startedAt ?? ""))
  }

  async function finish(): Promise<StateRecord> {
    const runs = await runsNow()
    record.commits = await commitsOf(app)
    record.runs = runs.map(run => ({ ...run, events: run.events.map(withoutModelContent) }))
    record.tickets = (await ticketsNow()).map(({ ticket, resolution, intake }) => ({ ticket, resolution, intake }))
    record.candidates = (await candidatesNow()).map(({ operationId, resultIndex, outputIndex, state, round, reason, ticketId }) => ({ operationId, resultIndex, outputIndex, state, round, reason, ticketId }))
    record.sources = await sourcesOf(app, record.commits)
    record.prompts = promptsOf(runs)
    record.leaks = leaksIn(runs, plan, inputs, branch)
    if (record.feedback?.entry === "resolution" && record.chosen) {
      const { reuse, sources, unavailable } = await app.investigations.reader.resolve({ ticketId: record.chosen.ticketId })
      record.traced = { reuse, sources: sources.map(({ id }) => id), unavailable: json(unavailable) }
    }
    record.ms = Math.round(performance.now() - began)
    return record
  }

  return { record, app: () => app, database, step, admit, settle, restart, chooseTicket, discuss, giveFeedback, finish, close, runIds: async () => new Set((await runsNow()).map(({ runId }) => runId)) }
}
type State = Awaited<ReturnType<typeof openState>>

export async function deliveryOf({ ingestion }: Pick<Application, "ingestion">, { source, bytes }: PreparedSource) {
  const { location, version } = source.origin
  const content = new TextDecoder().decode(bytes)
  const { coverage, captured_at: capturedAt } = source
  const [repository, number] = location.split("/pull/")
  if (source.media_type === "text/x-diff" && number) {
    const signal = { repository: repository!, number: Number(number), headRevision: version!, coverage, diff: content, capturedAt }
    return { operationId: await ingestion.pullRequest.taskIdOf(signal), deliver: () => ingestion.pullRequest.deliver(signal) }
  }
  const signal = { location, ...(version && { version }), mediaType: source.media_type, coverage, content, capturedAt }
  return { operationId: await ingestion.text.taskIdOf(signal), deliver: () => ingestion.text.deliver(signal) }
}

const FEED_PAGE = 100
export async function commitsOf({ core }: Pick<Application, "core">): Promise<CommitFeedEntry[]> {
  const { watermark } = await core.snapshot()
  const entries: CommitFeedEntry[] = []
  for (let after = 0; after < watermark; after += FEED_PAGE) entries.push(...(await core.read({ after, limit: FEED_PAGE })))
  return entries
}

async function sourcesOf({ core }: Application, commits: CommitFeedEntry[]): Promise<SourceRecord[]> {
  const ids = new Set(commits.flatMap(({ beliefs }) => beliefs.flatMap(({ basis }) => basis.source_refs.map(({ source_id }) => source_id))))
  const reads = await Promise.all([...ids].map(source_id => core.readSource({ source_id })))
  return reads.flatMap(read =>
    read.status === ReadStatus.Ok
      ? [{ id: read.value.source.id, location: read.value.source.origin.location, contentHash: read.value.source.content_hash, text: new TextDecoder().decode(read.value.bytes) }]
      : [],
  )
}

// These Beliefs and, for each that was inferred, what it rests on. Each comes with the operation that created it.
export function evidenceBehind(refs: BeliefRef[], commits: CommitFeedEntry[]): Map<string, { belief: Belief; operationId: Id }> {
  const known = new Map<string, { belief: Belief; operationId: Id }>()
  // The feed is in order, so the first entry of a Belief is its creation. A second one is its retirement.
  for (const { commit, beliefs } of commits) for (const belief of beliefs) if (!known.has(belief.id)) known.set(belief.id, { belief, operationId: commit.operation_id })
  const found = new Map<string, { belief: Belief; operationId: Id }>()
  const visit = (ref: BeliefRef) => {
    const key = beliefKey(ref)
    const entry = known.get(key)
    if (!entry || found.has(key)) return
    found.set(key, entry)
    entry.belief.basis.premise_refs.forEach(visit)
  }
  refs.forEach(visit)
  return found
}

// The rule was fixed before any locked run: the Ticket whose evidence spans the most captures, then a notification
// before the board, then the oldest one.
export function chooseAmong(tickets: Ticket[], commits: CommitFeedEntry[], admissions: StateRecord["admissions"]): { ticket: Ticket; captures: string[] } | null {
  const captureOf = new Map(Object.entries(admissions).map(([capture, { operationId }]) => [operationId, capture]))
  const spans = tickets.map(ticket => {
    const behind = evidenceBehind([ticket.target, ...ticket.basis.premise_refs], commits)
    const captures = new Set([...behind.values()].flatMap(({ operationId }) => captureOf.get(operationId) ?? []))
    return { ticket, captures: [...captures].sort() }
  })
  const rank = ({ delivery }: Ticket) => (delivery === ReviewDelivery.Notify ? 0 : 1)
  spans.sort(
    (a, b) =>
      b.captures.length - a.captures.length ||
      rank(a.ticket) - rank(b.ticket) ||
      a.ticket.publishedAt.localeCompare(b.ticket.publishedAt) ||
      a.ticket.id.localeCompare(b.ticket.id),
  )
  return spans[0] ?? null
}

function withoutModelContent(event: TraceEvent): TraceEvent {
  const data = event.data as Record<string, JsonValue>
  if (!data?.model) return event
  if (event.name === TraceEventName.CallStarted) return { ...event, data: { ...data, input: null } }
  if (event.name === TraceEventName.CallEnded) return { ...event, data: { ...data, output: null } }
  return event
}

// What each call of a generation model was sent. A local embedding has no instructions.
const requestsIn = (runs: RunRecord[]) =>
  runs.flatMap(({ actorId, events }) =>
    events.flatMap(({ name, data }) => {
      const { model, input } = data as { model?: { purpose?: string | null }; input?: Record<string, JsonValue> }
      return name === TraceEventName.CallStarted && model && input && "instructions" in input ? [{ actorId, purpose: model.purpose ?? "none", input }] : []
    }),
  )

// The first words tell the kinds of request of one role apart, such as an investigation and a final review.
const KIND_LENGTH = 60
// A tool lists the Seeds of its run. That is what is asked about, and not how.
const withoutSeeds = (key: string, value: unknown) => (key === "enum" && Array.isArray(value) && value.every(item => /^S\d+$/.test(item)) ? [] : value)
function promptsOf(runs: RunRecord[]): StateRecord["prompts"] {
  const hashes: Record<string, Set<string>> = {}
  const note = (key: string, value: unknown) => {
    hashes[key] = (hashes[key] ?? new Set()).add(sha256(JSON.stringify(value, withoutSeeds)))
  }
  for (const { actorId, purpose, input } of requestsIn(runs)) {
    note(`${actorId}, ${purpose}: ${String(input.instructions).slice(0, KIND_LENGTH)}`, input.instructions)
    for (const tool of (input.tools ?? []) as { name: string }[]) note(`${actorId}, tool ${tool.name}`, tool)
  }
  return Object.fromEntries(Object.entries(hashes).sort().map(([key, found]) => [key, [...found].sort()]))
}

// The words of the evaluator that no model may be asked with: the names of the replies and cases, and every reply that
// this state did not get.
function leaksIn(runs: RunRecord[], { branches }: Plan, { replies }: ScenarioInputs, branch: Branch | null): string[] {
  const asked = requestsIn(runs).map(({ input }) => JSON.stringify(input))
  const inJson = (text: string) => JSON.stringify(text).slice(1, -1)
  const names = [...Object.keys(replies), ...branches.map(({ name }) => name).filter(name => name.includes("-"))]
  const others = Object.entries(replies).filter(([name, text]) => name !== branch?.reply && !(branch?.reply && replies[branch.reply]!.includes(text)))
  const forbidden: [string, string][] = [...names.map((name): [string, string] => [`name ${name}`, name]), ...others.map(([name, text]): [string, string] => [`reply ${name}`, text])]
  return forbidden.filter(([, text]) => asked.some(input => input.includes(inJson(text)))).map(([label]) => label)
}

// ---- One repetition

// The same words for every known claim. It costs no call of a remote model and shows that a clone retrieves the same.
async function searchFingerprint(app: Application): Promise<string> {
  const { beliefs } = await app.core.snapshot()
  const claims = beliefs.filter(({ state }) => state === BeliefState.Active).map(({ claim }) => claim)
  const results: unknown[] = []
  for (const claim of claims.sort()) {
    const { hits, contributions } = await app.memory.read.search({ text: claim, limit: 10 }, { outsideRun: true })
    results.push([claim, hits.map(beliefKey), contributions.map(({ checkpoint, status }) => [checkpoint, status])])
  }
  return sha256(JSON.stringify(results))
}

const fingerprints = async (database: string) => {
  const { databaseUrl, memoryDatabaseUrl } = urlsOf(database)
  return { core: await fingerprintOf(databaseUrl), memory: await fingerprintOf(memoryDatabaseUrl) }
}

type Base = { record: StateRecord; identity: Identity; runIds: ReadonlySet<Id> }

export async function runRepetition(options: RunOptions): Promise<StateRecord[]> {
  const { plan, prefix, parallel, inputs, say, save } = options
  const keyOf = ({ known }: Pick<Branch, "known">) => known.join(" ")
  const groups = [...new Map(plan.branches.map(branch => [keyOf(branch), branch.known])).entries()]
  const records: StateRecord[] = []
  const keep = async (record: StateRecord) => {
    records.push(record)
    await save(record)
  }

  // A failure ends one state and is part of its record. The others go on.
  async function guarded(state: State, work: () => Promise<void>): Promise<void> {
    try {
      await work()
    } catch (error) {
      state.record.error = messageOf(error)
      say(`${state.record.name}: FAILED ${state.record.error}`)
    }
    await state.finish().catch(error => {
      state.record.error = [state.record.error, `The record is incomplete: ${messageOf(error)}`].filter(Boolean).join("; ")
    })
    await keep(state.record)
  }

  async function prepareBase([key, known]: [string, string[]], index: number): Promise<[string, Base | null]> {
    if (options.forwarder.refusal()) return [key, null]
    const name = `known-${index + 1}`
    const database = `${prefix}_known_${index + 1}`
    await dropState(database)
    await administer(`create database ${database}`)
    const state = await openState(options, name, null, null, new Set())
    let search: string | null = null
    let runIds: ReadonlySet<Id> = new Set()
    await guarded(state, async () => {
      for (const capture of known) {
        await state.admit(capture)
        if (capture !== known.at(-1)) await state.step(`investigate ${capture}`, () => state.app().investigations.runtime.drain())
      }
      await state.settle("known")
      await state.chooseTicket()
      await state.app().memory.sync.catchUp()
      // Cluster labels live in the process. A copy is searched right after its application started, so this one is too.
      await state.restart()
      search = await searchFingerprint(state.app())
      runIds = await state.runIds()
    })
    await state.close()
    return [key, search === null ? null : { record: state.record, identity: { search, ...(await fingerprints(state.database)) }, runIds }]
  }

  const bases = new Map(await inParallel(parallel, groups, prepareBase))

  async function runBranch(branch: Branch): Promise<void> {
    const base = bases.get(keyOf(branch))
    if (!base || options.forwarder.refusal()) {
      say(`${branch.name}: skipped, because ${base ? "the provider refuses every call" : "its known captures could not be prepared"}`)
      return
    }
    const database = `${prefix}_${branch.name.replaceAll("-", "_")}`
    await cloneState(base.record.databases.core, database)
    const own = await fingerprints(database)
    const state = await openState(options, branch.name, { name: base.record.name, identity: base.identity }, branch, base.runIds)
    const { record } = state
    record.admissions = { ...base.record.admissions }
    record.chosen = base.record.chosen
    await guarded(state, async () => {
      record.identity = { ...own, search: await searchFingerprint(state.app()) }
      const ticket = base.record.tickets.find(({ ticket }) => ticket.id === base.record.chosen?.ticketId)?.ticket ?? null
      // The control hears the same discussion, and nobody concludes it.
      const isWorld = (WORLDS as readonly string[]).includes(branch.name)
      if (ticket && (isWorld || branch.reply !== null)) await state.discuss(ticket.id)
      if (branch.reply !== null) {
        await state.giveFeedback(ticket, inputs.replies[branch.reply]!)
        await state.settle("feedback")
      }
      record.incoming = { startedAt: new Date().toISOString() }
      await state.admit(branch.incoming)
      await state.settle("incoming")
    })
    await state.close()
  }
  await inParallel(parallel, plan.branches, runBranch)
  return records
}

async function inParallel<T, R>(limit: number, items: T[], work: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  const waiting = [...items.entries()]
  const next = async () => {
    for (let entry = waiting.shift(); entry; entry = waiting.shift()) results[entry[0]] = await work(entry[1], entry[0])
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, next))
  return results
}

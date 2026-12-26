// SIMULATED history for the analytics: rows as the owners of each table write them, at chosen moments, with the same facts
// kept as plain lists. A test counts those lists on its own way and never with the code or the SQL that it checks.
import { ActorKind, type Basis, type BeliefKind, type Classification, type Id, type ReviewDelivery } from "../../contracts"
import type { AnalyzedRole } from "../../contracts/http"
import type { Database } from "../../src/infrastructure/postgres/database"
import { beliefHeads, beliefRevisions, commits } from "../../src/infrastructure/postgres/schema/cognition"
import { intakeDeliveries, intakeDocuments, intakeDocumentVersions, intakePullRequests, intakeRepositories } from "../../src/infrastructure/postgres/schema/intake"
import { ticketResolutions, tickets } from "../../src/infrastructure/postgres/schema/interaction"
import { tags } from "../../src/infrastructure/postgres/schema/topics"
import { traceEvents, traceRuns } from "../../src/infrastructure/postgres/schema/trace"

type Settled = "admitted" | "empty" | "failed"
export type TicketFact = { published: number; resolved: number | null; topics: Id[]; classification: Classification; delivery: ReviewDelivery }
export type BeliefFact = { recorded: number; retired: number | null; isReplaced: boolean; kind: BeliefKind; operation: Id }
export type DeliveryFact = { kind: "repository" | "document"; name: string; found: number; state: Settled | "pending"; settled: number | null; operation: Id }
export type Tokens = { input: number; cached: number | null; output: number }
export type CallFact = { at: number; role: string | null; taskId: Id; profile: string; model: string; tokens: Tokens | null; cost: number | null; isFailed: boolean; hasEnded: boolean; sources: Set<string> }
export type RunFact = { started: number; ended: number | null; role: AnalyzedRole; status: "completed" | "failed" | "cancelled" | null }

export const NOTHING_KNOWN = "?"
export const CONCLUSIONS = "conclusions:"
const HUMAN = { kind: ActorKind.Provider, id: "human-provider" }
const LOCAL = "transformers.js/Xenova/multilingual-e5-small"
const BASIS: Basis = { source_refs: [], premise_refs: [], reason: "Simulated." }
const MINUTE = 60_000

// The same numbers in every run of the tests.
function chance(seed: number) {
  let state = seed
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
  return { is: (share: number) => next() < share, upTo: (most: number) => Math.floor(next() * (most + 1)), of: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]! }
}

export type Traced = {
  runId: Id
  taskId: Id
  actor: { kind: string; id: string }
  causes?: Id[]
  start: number
  end: { at: number; status: NonNullable<RunFact["status"]> } | null
  calls: Pick<CallFact, "at" | "profile" | "model" | "tokens" | "cost" | "isFailed" | "hasEnded">[]
  // As in a record that lost its first event.
  isCut?: boolean
}

// The events of one run as the recorder writes them: the keys in the order of the schema, so the accounting part is last.
// Every second call was asked for under another name than the one that answered, and is there twice, as after a repeated
// write. Each run also holds the call of a tool, whose input says the same words as an accounting part.
export async function writeRun({ db }: Pick<Database, "db">, { runId, taskId, actor, causes = [], start, end, calls, isCut }: Traced) {
  const invocation = { taskId, causes, actor, budget: { maxTokens: 1, maxModelCalls: 1, timeoutMs: 1 } }
  const events: { at: number; name: string; data: object }[] = [isCut ? { at: start, name: "note", data: {} } : { at: start, name: "run.started", data: { invocation } }]
  const decoy = { text: `\u0000 "ß" ,"model":{"model":"acme/fake","profile":"fake"}`, model: { model: "acme/fake", profile: "fake", usage: null } }
  events.push({ at: start, name: "call.started", data: { callId: "tool", operation: "reads.search", input: decoy } }, { at: start, name: "call.ended", data: { callId: "tool", output: decoy, failure: null } })
  for (const [index, { at, profile, model, tokens, cost, isFailed, hasEnded }] of calls.entries()) {
    const isOdd = index % 2 === 1
    const callId = `call-${index}-"ß"`
    const asked = isOdd && hasEnded ? `${model.split("/")[0]}/alias` : model
    const started = { at, name: "call.started", data: { callId, operation: "model.generate", input: { text: isOdd ? "ß".repeat(1_500) : "short", decoy }, model: { model: asked, profile, attempt: 1, purpose: null } } }
    const usage = tokens && { inputTokens: tokens.input, cachedInputTokens: tokens.cached, outputTokens: tokens.output, reasoningTokens: null, totalTokens: tokens.input + tokens.output }
    const failure = isFailed ? { code: "unavailable", message: "Simulated", retryable: true } : null
    const ended = { at: at + 1_000, name: "call.ended", data: { callId, output: decoy, failure, model: { model, usage, ...(cost !== null && { estimatedCost: cost }) } } }
    events.push(started, ...(isOdd ? [started] : []), ...(hasEnded ? [ended, ...(isOdd ? [ended] : [])] : []))
  }
  if (end) events.push({ at: end.at, name: "run.ended", data: { status: end.status, failure: end.status === "failed" ? { code: "unavailable", message: '\u0000 {"status":"completed"}', retryable: true } : null } })
  await db.insert(traceRuns).values({ runId, taskId, nextSequence: events.length })
  await db.insert(traceEvents).values(events.map(({ at, name, data }, sequence) => ({ runId, sequence, timestamp: new Date(at).toISOString(), name, links: [], data: data as never })))
}

// `moments` are instants at which something shall happen exactly, such as the begins of days and the last instants before.
export async function seedHistory(database: Pick<Database, "db">, [first, last]: [number, number], moments: number[]) {
  const { db } = database
  const { is, upTo, of } = chance(20_261_025)
  const iso = (at: number) => new Date(at).toISOString()
  const moment = () => (is(0.3) ? of(moments) : first + upTo(last - first))
  const after = (at: number, most: number) => Math.min(last, at + 1 + upTo(most))
  let watermark = 0
  const commit = async (operationId: Id, actor: { kind: string; id: string }, causes: Id[] = []) => {
    await db.insert(commits).values({ watermark: ++watermark, operationId, requestFingerprint: "simulated", actorKind: actor.kind as ActorKind, actorId: actor.id, causes })
    return watermark
  }

  const topicIds = ["topic-uploads", "topic-exports", "topic-pending"]
  await db.insert(tags).values(topicIds.map(id => ({ id, key: id, name: id.slice(6), description: id, createdAt: iso(first) })))
  const ticketFacts: TicketFact[] = Array.from({ length: 90 }, (_, index) => {
    const published = moment()
    // Only one Ticket carries the last Topic, so it is not active.
    const topics = [...topicIds.slice(0, 2).filter(() => is(0.5)), ...(index === 0 ? [topicIds[2]!] : [])]
    return { published, resolved: is(0.5) ? after(published, 10 * 24 * 60 * MINUTE) : null, topics, classification: of(["difference", "open_question"] as const), delivery: of(["notify", "board"] as const) }
  })
  await db.insert(tickets).values(
    ticketFacts.map(({ published, topics, classification, delivery }, index) => ({
      id: `ticket-${index}`, operationId: `investigate-old-${index}`, resultIndex: 0, outputIndex: 0, proposerKind: ActorKind.Investigator, proposerId: "investigator", target: { belief_id: "belief-0", revision: 1 },
      question: "Which one holds?", reason: "They differ.", classification, delivery, basis: BASIS, reads: [], approval: { runId: "gone", sequence: 1 }, tags: topics, publishedAt: iso(published),
    })),
  )
  const closed = ticketFacts.flatMap(({ resolved }, index) => (resolved === null ? [] : [{ ticketId: `ticket-${index}`, snapshot: { resolvedAt: iso(resolved) } as never, attempts: 1, claimableAt: iso(resolved) }]))
  await db.insert(ticketResolutions).values(closed)

  // Sources. The last repository is archived without anything in it, and the one before with something.
  const repositories = ["acme/gateway", "acme/web", "acme/old", "acme/unused"]
  await db.insert(intakeRepositories).values(repositories.map((repository, index) => ({ repository, enabled: index < 2, accessStatus: "authorized" as const, collectFrom: iso(first), syncedTo: iso(first), nextSyncAt: iso(last), lastSyncedAt: index === 0 ? iso(last) : null, archivedAt: index > 1 ? iso(last) : null })))
  const documents = ["rules.md", "guide.md"]
  await db.insert(intakeDocuments).values(documents.map(name => ({ name, guidance: false, addedAt: iso(first) })))
  const deliveries: DeliveryFact[] = []
  for (let index = 0; index < 70; index++) {
    const kind = is(0.7) ? "repository" : "document"
    const name = kind === "repository" ? of(repositories.slice(0, 3)) : of(documents)
    const [found, state] = [moment(), of(["admitted", "admitted", "admitted", "empty", "failed", "pending"] as const)]
    const fact = { kind, name, found, state, settled: state === "pending" ? null : after(found, 2 * 24 * 60 * MINUTE), operation: `read-${index}` } as const
    deliveries.push(fact)
    const id = `delivery-${index}`
    await db.insert(intakeDeliveries).values({ id, state, attempts: 1, claimableAt: iso(found), operationId: state === "pending" ? null : fact.operation, settledAt: fact.settled === null ? null : iso(fact.settled) })
    if (kind === "repository") await db.insert(intakePullRequests).values({ repository: name, number: index + 1, deliveryId: id, title: "Simulated", headRevision: "a", mergedAt: iso(found), foundAt: iso(found) })
    else await db.insert(intakeDocumentVersions).values({ document: name, version: index + 1, deliveryId: id, format: "text", mediaType: "text/plain", text: "a", contentHash: "a", lines: 1, bytes: 1, coverage: "complete", addedAt: iso(found) })
  }

  // Beliefs. Each commit creates some, and a later one confirms or retires single ones.
  const beliefFacts: BeliefFact[] = []
  const admitted = deliveries.filter(({ state }) => state === "admitted")
  const row = (beliefId: Id, revision: number, mark: number, position: number, kind: BeliefKind, at: number) => ({ beliefId, revision, watermark: mark, position, subject: "s", aspect: "a", claim: "c", scope: "s", kind, state: "active", confidence: "high" as const, basis: BASIS, recordedAt: iso(at) })
  for (const { operation, settled } of admitted) {
    const mark = await commit(operation, { kind: "provider", id: "document-provider" })
    const [count, recorded] = [1 + upTo(3), settled!]
    for (let position = 0; position < count; position++) {
      const beliefId = `belief-${beliefFacts.length}`
      const kind = of(["observed", "asserted", "inferred"] as const)
      const fact: BeliefFact = { recorded, retired: null, isReplaced: false, kind, operation }
      await db.insert(beliefRevisions).values(row(beliefId, 1, mark, position, kind, recorded))
      let revision = 1
      // A second active revision is neither a new Belief nor a retired one.
      if (is(0.3)) await db.insert(beliefRevisions).values(row(beliefId, ++revision, await commit(`confirm-${beliefId}`, { kind: "dream", id: "dream" }), 0, kind, after(recorded, MINUTE)))
      if (is(0.4)) {
        ;[fact.retired, fact.isReplaced] = [after(recorded + MINUTE, 5 * 24 * 60 * MINUTE), is(0.5)]
        const mark = await commit(`retire-${beliefId}`, { kind: "dream", id: "dream" })
        await db.insert(beliefRevisions).values({ ...row(beliefId, ++revision, mark, 0, kind, fact.retired), state: "retired", retirementReason: "Simulated", replacedBy: fact.isReplaced ? { belief_id: "belief-0", revision: 1 } : null })
      }
      await db.insert(beliefHeads).values({ beliefId, revision })
      beliefFacts.push(fact)
    }
  }

  // Runs. Each task has a role, its causes and what they come from in the end.
  type Task = { taskId: Id; actor: { kind: string; id: string }; causes: Id[]; sources: Set<string>; isCut?: boolean }
  const known: Task[] = deliveries.filter(({ state }) => state !== "pending").map(({ operation, kind, name }) => ({ taskId: operation, actor: { kind: "provider", id: `${kind}-provider` }, causes: [], sources: new Set([`${kind}:${name}`]) }))
  const add = async (task: Task) => {
    known.push(task)
    // A conclusion and an investigation that changed something each have a commit. The others do not.
    if (task.actor.id === HUMAN.id || is(0.7)) await commit(task.taskId, task.actor, task.causes)
  }
  for (let index = 0; index < 8; index++) await add({ taskId: `human-ticket-${index}`, actor: HUMAN, causes: [of(known).taskId], sources: new Set([CONCLUSIONS]) })
  for (let index = 0; index < 60; index++) {
    // What has no commit cannot be the cause of anything.
    const causes = [...new Set(Array.from({ length: 1 + upTo(1) }, () => of(known)))].filter(({ taskId }) => taskId.startsWith("read-") || taskId.startsWith("human-"))
    const isLostCause = index % 20 === 0
    const role = of(["investigator", "skeptic", "dream"])
    await add({ taskId: `investigate-${index}`, actor: { kind: role, id: role }, causes: [...causes.map(({ taskId }) => taskId), ...(isLostCause ? ["gone"] : [])], sources: new Set([...causes.flatMap(({ sources }) => [...sources]), ...(isLostCause ? [NOTHING_KNOWN] : [])]) })
  }
  // Work that followed from other work, over one step more.
  const committed = new Set((await db.select({ id: commits.operationId }).from(commits)).map(({ id }) => id))
  const parents = known.filter(({ taskId, causes }) => taskId.startsWith("investigate-") && committed.has(taskId) && causes.length > 0)
  for (let index = 0; index < 12; index++) {
    const parent = of(parents)
    known.push({ taskId: `recheck-${index}`, actor: { kind: "dream", id: "dream" }, causes: [parent.taskId], sources: parent.sources })
  }
  for (let index = 0; index < 5; index++) known.push({ taskId: `explore-${index}`, actor: { kind: "investigator", id: "investigator" }, causes: [], sources: new Set() })
  for (let index = 0; index < 5; index++) known.push({ taskId: `assistant/${index}`, actor: { kind: "assistant", id: "assistant" }, causes: [], sources: new Set() })
  known.push({ taskId: "unknown-0", actor: { kind: "dream", id: "dream" }, causes: [], sources: new Set(), isCut: true })

  const calls: CallFact[] = []
  const runs: RunFact[] = []
  for (const task of known) {
    for (let attempt = 0; attempt < (is(0.3) ? 2 : 1); attempt++) {
      const start = Math.min(moment(), last - 2 * 60 * MINUTE)
      const asked = Array.from({ length: upTo(3) }, (_, index) => {
        const isLocal = is(0.2)
        const model = isLocal ? LOCAL : of(["deepseek/flash", "acme/large"])
        const hasEnded = is(0.9)
        const tokens = hasEnded && is(0.8) ? { input: 1 + upTo(5_000), cached: is(0.8) ? upTo(1) : null, output: upTo(900) } : null
        const cost = !isLocal && tokens && is(0.7) ? (1 + upTo(9_999)) / 1_000_000 : null
        return { at: start + index * 5_000, profile: of(["standard", "expert"]), model, tokens, cost, isFailed: hasEnded && is(0.2), hasEnded }
      })
      const status = of(["completed", "completed", "failed", "cancelled", null] as const)
      const ended = status && start + 30_000 + upTo(90_000)
      await writeRun(database, { runId: `run-${task.taskId}-${attempt}`, taskId: task.taskId, actor: task.actor, causes: task.causes, start, end: ended ? { at: ended, status } : null, calls: asked, isCut: task.isCut })
      const role = task.actor.kind as AnalyzedRole
      // The day is all that the analytics tell about the assistant. Its lengths stay.
      const shown = (at: number) => (role === "assistant" ? at - (at % 86_400_000) : at)
      if (!task.isCut) runs.push({ started: shown(start), ended: ended ? shown(start) + ended - start : null, role, status })
      calls.push(...asked.map(call => ({ ...call, at: shown(call.at), cost: call.model === LOCAL ? 0 : call.cost, role: task.isCut ? null : role, taskId: task.taskId, sources: task.sources })))
    }
  }
  return { tickets: ticketFacts, beliefs: beliefFacts, deliveries, calls, runs, topicIds }
}

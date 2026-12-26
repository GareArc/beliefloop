import {
  type ActorRef,
  type Belief,
  beliefKey,
  type BeliefRef,
  type Disposition,
  evidenceOf,
  type InvocationContext,
  type JsonValue,
  type JudgmentRecord,
  OutputType,
  ReadStatus,
  type SourceRef,
  type Ticket,
  type TraceEvent,
  TraceEventName,
} from "../contracts"
import type { Application } from "../src/composition"
import { candidates, seeds } from "../src/infrastructure/postgres/schema/scheduling"
import { traceRuns } from "../src/infrastructure/postgres/schema/trace"
import { createPostgresTraceStore } from "../src/infrastructure/postgres/trace-store"
import { breakDownUsage } from "../src/modules/trace"

// Reads what one run of a script recorded. It asks no model and changes nothing. What it returns holds recorded fields
// only: claims, questions, stored reasons, references and usage. It leaves out the messages and answers of model calls.
export function createRunReport(app: Pick<Application, "core" | "database" | "interaction">) {
  const { core, database, interaction } = app
  const store = createPostgresTraceStore(database)

  async function events(): Promise<TraceEvent[]> {
    const runs = await database.db.select({ runId: traceRuns.runId }).from(traceRuns)
    return (await Promise.all(runs.map(({ runId }) => store.findRun(runId)))).flatMap(found => found?.events ?? [])
  }

  const actorsOf = (all: TraceEvent[]) =>
    new Map<string, ActorRef>(
      all.flatMap(({ name, runId, data }) => (name === TraceEventName.RunStarted ? [[runId, (data as unknown as { invocation: InvocationContext }).invocation.actor] as const] : [])),
    )

  // Every Belief revision in the order in which it was recorded.
  async function beliefs(): Promise<Belief[]> {
    const found: Belief[] = []
    for (let after = 0; ; ) {
      const page = await core.read({ after, limit: 200 })
      found.push(...page.flatMap(({ revisions }) => revisions))
      const last = page.at(-1)
      if (!last) return found
      after = last.commit.watermark
    }
  }

  // Follows every record that a Ticket adopted down to captured bytes. `broken` names each branch that ends before.
  async function evidenceOfTicket({ target, basis }: Ticket) {
    const broken: string[] = []
    const beliefsRead = new Set<string>()
    const sourcesRead = new Set<string>()
    async function follow(ref: BeliefRef): Promise<void> {
      if (beliefsRead.has(beliefKey(ref))) return
      beliefsRead.add(beliefKey(ref))
      const read = await core.get(ref)
      if (read.status !== ReadStatus.Ok) return void broken.push(beliefKey(ref))
      await followBasis(read.value.belief.basis)
    }
    async function open(ref: SourceRef): Promise<void> {
      const key = `${ref.source_id} ${ref.locator ?? "whole"}`
      if (sourcesRead.has(key)) return
      sourcesRead.add(key)
      const read = await core.readSource(ref)
      if (read.status !== ReadStatus.Ok || !read.value.complete || read.value.bytes.length === 0) broken.push(key)
    }
    async function followBasis({ premise_refs, source_refs }: Belief["basis"]) {
      for (const ref of premise_refs) await follow(ref)
      for (const ref of source_refs) await open(ref)
    }
    await follow(target)
    await followBasis(basis)
    return { beliefs: beliefsRead.size, fragments: sourcesRead.size, broken }
  }

  return {
    events,
    beliefs,

    // How many Seeds of which signal started per role, and how many still wait. The cause is the operation that recorded them.
    async seeds() {
      const rows = await database.db.select().from(seeds)
      const counts = new Map<string, { role: string; origin: string; cause: string | null; started: number; waiting: number }>()
      for (const { role, origin, cause, startedAt } of rows) {
        const key = `${role} ${origin} ${cause}`
        const count = counts.get(key) ?? { role, origin, cause, started: 0, waiting: 0 }
        if (startedAt) count.started += 1
        else count.waiting += 1
        counts.set(key, count)
      }
      return [...counts.values()]
    },

    // Every question that was ever recorded, with what became of it.
    async candidates() {
      const all = await events()
      const actors = actorsOf(all)
      const claims = new Map((await beliefs()).map(belief => [`${belief.id}@${belief.revision}`, belief.claim]))
      const claimed = (ref: BeliefRef) => ({ ref: beliefKey(ref), claim: claims.get(beliefKey(ref)) ?? null })
      const rows = await database.db.select().from(candidates)
      const found = rows.map(row => {
        const event = all.find(({ name, data }) => name === TraceEventName.JudgmentRecorded && (data as unknown as JudgmentRecord).operationId === row.operationId)
        if (!event) throw new Error(`The judgment ${row.operationId} was not found`)
        const judgment = event.data as unknown as JudgmentRecord
        const position = { resultIndex: row.resultIndex, outputIndex: row.outputIndex }
        const result = judgment.results[row.resultIndex]
        const output = result?.outputs[row.outputIndex]
        if (output?.type !== OutputType.Review) throw new Error(`The candidate of ${row.operationId} is no question`)
        const { basis } = evidenceOf(judgment, position)
        const reviews = all.flatMap(({ name, data, timestamp, runId }) => {
          if (name !== TraceEventName.DispositionRecorded) return []
          const disposition = data as unknown as Disposition
          const { operationId, output: at } = disposition.candidate
          if (operationId !== row.operationId || at.resultIndex !== row.resultIndex || at.outputIndex !== row.outputIndex) return []
          const checked = all.findLast(event => event.runId === runId && (event.data as { operation?: string }).operation === "investigation.review")
          return [
            {
              at: timestamp,
              decision: disposition.decision,
              reason: "basis" in disposition ? disposition.basis.reason : disposition.reason,
              // The open Ticket that it repeats, and which ones it was compared with.
              repeats: (data as { repeats?: string }).repeats ?? null,
              compared: (checked?.data as { input?: { compared?: JsonValue } } | undefined)?.input?.compared ?? null,
            },
          ]
        })
        return {
          operationId: row.operationId,
          ...position,
          proposer: actors.get(event.runId)?.kind ?? null,
          proposedAt: event.timestamp,
          seed: claimed(result!.seed),
          question: output.intent.question,
          reason: output.intent.reason,
          classification: output.classification ?? null,
          delivery: output.intent.delivery,
          premises: basis.premise_refs.map(claimed),
          sources: basis.source_refs,
          state: row.state,
          round: row.round,
          ticketId: row.ticketId,
          outcome: row.reason,
          reviews,
        }
      })
      return found.sort((a, b) => a.proposedAt.localeCompare(b.proposedAt) || a.resultIndex - b.resultIndex || a.outputIndex - b.outputIndex)
    },

    // Every judged Seed with its status, what it adopted, and what its outputs adopted.
    async judgments() {
      const all = await events()
      const actors = actorsOf(all)
      return all.flatMap(({ name, data, runId, timestamp }) => {
        if (name !== TraceEventName.JudgmentRecorded) return []
        const { operationId, results } = data as unknown as JudgmentRecord
        return results.map((result, resultIndex) => ({
          operationId,
          resultIndex,
          role: actors.get(runId)?.kind ?? null,
          at: timestamp,
          seed: beliefKey(result.seed),
          status: result.status,
          assessment: ("assessment" in result && result.assessment) || null,
          premises: ("basis" in result && result.basis?.premise_refs.map(beliefKey)) || [],
          outputs: result.outputs.map(({ type }, outputIndex) => ({
            type,
            premises: evidenceOf({ results }, { resultIndex, outputIndex }).basis.premise_refs.map(beliefKey),
          })),
        }))
      })
    },

    // Where each captured Source came from, by its ID.
    async origins() {
      const ids = new Set((await beliefs()).flatMap(({ basis }) => basis.source_refs.map(({ source_id }) => source_id)))
      const found = await Promise.all([...ids].map(async id => [id, await core.readSource({ source_id: id }, { maxBytes: 1 })] as const))
      return Object.fromEntries(found.flatMap(([id, read]) => (read.status === ReadStatus.Ok ? [[id, read.value.source.origin.location]] : [])))
    },

    // Every published Ticket with its discussion, and whether each branch of its evidence ends in captured bytes.
    async tickets() {
      const pages = []
      for (let offset = 0; ; offset += 200) {
        const { findings } = await interaction.list({ limit: 200, offset })
        pages.push(...findings)
        if (findings.length < 200) break
      }
      return Promise.all(
        pages.map(async ({ ticket }) => {
          const found = await interaction.inspect(ticket.id)
          if (found.status !== ReadStatus.Ok) throw new Error(`The Ticket ${ticket.id} was not found`)
          const { resolution, intake } = found.value
          return { ticket, resolution, intake, evidence: await evidenceOfTicket(ticket) }
        }),
      )
    },

    // Calls and tokens by role, model and purpose. A call that reported nothing is counted as unknown.
    async usage() {
      const all = await events()
      const actors = actorsOf(all)
      const roles = [...new Set([...actors.values()].map(({ kind }) => kind))].sort()
      return Object.fromEntries(roles.map(role => [role, breakDownUsage(all.filter(({ runId }) => actors.get(runId)?.kind === role))]))
    },
  }
}

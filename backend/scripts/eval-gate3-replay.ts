// Reads the states of a repetition again with every model disabled, and compares what it finds with the records and with
// the original input files. The databases must still exist.
import { createHash } from "node:crypto"
import { type Belief, beliefKey, type EmbeddingModel, JudgmentRecord, OperationError, OperationErrorCode, parseLocator, ReadStatus, refOf, TraceEventName } from "@beliefloop/contracts"
import type { ScenarioInputs } from "../evals/scenario"
import { compose, type Settings } from "../src/composition"
import { evidenceBehind, fingerprintOf, type StateRecord, urlsOf } from "./eval-gate3-run"
import type { ModelDefaults } from "../src/infrastructure/models"
import type { ReplayResult } from "./eval-gate3-score"

const hashOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const refuse = async (): Promise<never> => {
  throw new OperationError(OperationErrorCode.Misconfigured, "Every model is disabled during a replay")
}
const linesOf = (text: string, locator: string | undefined) => {
  const range = locator ? parseLocator(locator) : null
  return range ? text.split("\n").slice(range.start - 1, range.end).join("\n") : text
}
// jsonb and a parse can order keys anew.
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_, item) => (item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))) : item))

export async function replayState(record: StateRecord, origin: StateRecord | null, { captures }: ScenarioInputs, settings: Settings, modelDefaults: ModelDefaults, space: EmbeddingModel["space"]): Promise<ReplayResult> {
  const { databaseUrl, memoryDatabaseUrl } = urlsOf(record.databases.core)
  const wrong: string[] = []
  const before = await fingerprintOf(databaseUrl)
  const app = await compose({ databaseUrl, memoryDatabaseUrl, host: "127.0.0.1", port: 0 }, { log: () => {}, settings, modelDefaults, encoder: { space, embed: refuse } })
  let counts = { judgments: 0, beliefs: 0, fragments: 0, captures: 0, tickets: 0 }
  try {
    if (app.models.missingSecrets.length === 0) throw new Error("A model still has its key. Run the replay without it.")
    const { core, investigations, interaction } = app
    const judgments = [...(origin?.runs ?? []), ...record.runs].flatMap(({ events }) => events.filter(({ name }) => name === TraceEventName.JudgmentRecorded).map(({ data }) => JudgmentRecord.parse(data)))
    const cited = new Map<string, Belief>()
    for (const judgment of judgments) {
      const found = await investigations.reader.findJudgment(judgment.operationId)
      if (found.status !== ReadStatus.Ok || canonical(found.value.record) !== canonical(judgment)) wrong.push(`judgment ${judgment.operationId}`)
      const refs = judgment.results.flatMap(result => {
        const own = result.status === "covered" ? [result.basis, ...result.outputs.map(output => (output.type === "inferred" ? output.draft.basis : output.basis))] : []
        return [result.seed, ...own.flatMap(basis => basis?.premise_refs ?? [])]
      })
      for (const [key, { belief }] of evidenceBehind(refs, record.commits)) cited.set(key, belief)
    }
    // The feed gives each Belief as a commit left it, so its last entry is what `get` must still give.
    const latest = new Map(record.commits.flatMap(({ beliefs }) => beliefs.map(belief => [belief.id, belief] as const)))
    for (const [key, { id }] of cited) {
      const read = await core.get({ belief_id: id })
      if (read.status !== ReadStatus.Ok || canonical(read.value) !== canonical(latest.get(id))) wrong.push(`Belief ${key}`)
    }
    const texts = new Map(record.sources.map(({ id, text }) => [id, text]))
    const citations = [...new Map([...cited.values()].flatMap(({ basis }) => basis.source_refs).map(ref => [JSON.stringify(ref), ref])).values()]
    for (const ref of citations) {
      const read = await core.readSource(ref)
      const recorded = linesOf(texts.get(ref.source_id) ?? "", ref.locator)
      if (read.status !== ReadStatus.Ok || new TextDecoder().decode(read.value.bytes).replace(/\n$/, "") !== recorded.replace(/\n$/, "")) wrong.push(`fragment ${ref.source_id} ${ref.locator ?? ""}`)
    }
    // The whole captures, against the files that the evaluation started from.
    const admitted = Object.entries(record.admissions).flatMap(([capture, { result }]) => (result.status === "admitted" ? result.sources.map(({ source_id }) => ({ capture, source_id })) : []))
    for (const { capture, source_id } of admitted) {
      const original = captures.find(({ source }) => source.id === capture)!
      const read = await core.readSource({ source_id })
      if (read.status !== ReadStatus.Ok || hashOf(read.value.bytes) !== hashOf(original.bytes)) wrong.push(`capture ${capture}`)
    }
    for (const { ticket } of record.tickets) {
      const [found, resolved] = [await interaction.get(ticket.id), await investigations.reader.resolve({ ticketId: ticket.id })]
      if (found.status !== ReadStatus.Ok || canonical(found.value.ticket) !== canonical(ticket)) wrong.push(`Ticket ${ticket.id}`)
      if (resolved.unavailable.length > 0) wrong.push(`the trace of ${ticket.id} misses ${resolved.unavailable.length} records`)
      const shown = new Set(resolved.beliefs.map(belief => beliefKey(refOf(belief))))
      if ([ticket.target, ...ticket.basis.premise_refs].some(ref => !shown.has(beliefKey(ref)))) wrong.push(`the trace of ${ticket.id} misses a premise`)
    }
    counts = { judgments: judgments.length, beliefs: cited.size, fragments: citations.length, captures: admitted.length, tickets: record.tickets.length }
  } finally {
    await app.close()
  }
  if ((await fingerprintOf(databaseUrl)).hash !== before.hash) wrong.push("the replay changed the database")
  return { state: record.name, ...counts, wrong }
}

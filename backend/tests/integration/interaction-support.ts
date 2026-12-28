import { sql } from "drizzle-orm"
import {
  ActorKind,
  type Approved,
  type BeliefDraft,
  type BeliefRef,
  type Commit,
  createsOf,
  type Disposition,
  type Judgment,
  type Mutation,
  MutationStatus,
  type OutputPosition,
  type PreparedSource,
  PublicationStatus,
  type Ticket,
  TraceEventName,
  type TraceRef,
} from "@beliefloop/contracts"
import { CONCLUSIONS, DISCUSSION, DOCUMENTS, PULL_REQUESTS } from "../../evals/development/scenario"
import type { Database } from "../../src/infrastructure/postgres/database"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import type { Interaction } from "../../src/modules/interaction"
import { createTraceRecorder, traceReads } from "../../src/modules/trace"
import { as, draft, prepared } from "../contract/examples"
import { SimulatedRead } from "../doubles/cognitive-read"
import { simulatedExecution } from "../doubles/execution"
import { extracted } from "../ingestion-harness"
import { createStoredCore, emptyBeliefSpace } from "./canonical"

export const NOTIFIED: OutputPosition = { resultIndex: 0, outputIndex: 1 }
export const ON_THE_BOARD: OutputPosition = { resultIndex: 0, outputIndex: 2 }

export async function emptyEverything(database: Database): Promise<void> {
  await database.db.execute(sql`truncate tag_pins, tags, ticket_receipts, ticket_resolutions, ticket_turns, tickets, trace_events, trace_runs`)
  await emptyBeliefSpace(database)
}

const lineOf = (text: string, part: string) => `L${text.split("\n").findIndex(line => line.includes(part)) + 1}`

// One approved finding of the development scenario on the real Lifecycle, Trace recorder and PostgreSQL. SIMULATED: a
// person wrote the drafts, the judgment and the dispositions, and the search matches words. The recorder checks them as
// it checks those of a model.
export async function createFinding(database: Database, operationId = "investigate-1") {
  const core = createStoredCore(database)
  const store = createPostgresTraceStore(database)
  const index = new SimulatedRead(core)

  const run = (kind: ActorKind, taskId: string) => {
    const trace = { recorder: (runId: string, task: { taskId: string }) => createTraceRecorder({ store }, { runId, ...task, ...as(kind) }) }
    const context = simulatedExecution({ taskId, ...as(kind), trace })
    return { context, reads: traceReads(index, context) }
  }
  const commit = async (kind: ActorKind, operation_id: string, mutations: Mutation[], sources?: PreparedSource[]): Promise<Commit> => {
    const result = await core.commit({ operation_id, ...as(kind), causes: [], sources, mutations }, as(kind))
    if (result.status !== MutationStatus.Committed) throw new Error(JSON.stringify(result))
    return result.commit
  }
  const admit = async (name: string, text: string, part: string, content: Partial<BeliefDraft>) => {
    const source_id = `S-${operationId}-${name}`
    const basis = { source_refs: [{ source_id, locator: lineOf(text, part) }], premise_refs: [], reason: "Stated in this line" }
    const created = draft({ scope: `As captured in ${name}`, ...content, basis })
    const { changes } = await commit(ActorKind.Provider, `admit-${operationId}-${name}`, [{ type: "create", draft: created }], [prepared(source_id, text)])
    return changes[0]!.belief
  }

  const { rule, exception } = DOCUMENTS
  const limit = await admit("rule", rule.text, "web editor", { subject: "Web editor", aspect: "Attachment limit", claim: "Attachments from the web editor are limited to 20 MB", kind: "asserted" })
  const change = await admit("change", PULL_REQUESTS.webLimit.diff, "+max_attachment_mb", { subject: "Web editor", aspect: "Attachment limit", claim: "The change sets max_attachment_mb of the web editor to 50" })
  // Evidence that only the reviewer brings in.
  const importing = await admit("exception", exception.text, "500 MB", { subject: "Bulk import", aspect: "Attachment limit", claim: "The bulk import tool accepts files of up to 500 MB", kind: "asserted" })

  const judging = run(ActorKind.Investigator, operationId)
  const [ofChange, ofLimit] = [(await judging.reads.get(change)).trace, (await judging.reads.get(limit)).trace]
  const compared = { source_refs: [], premise_refs: [change, limit], reason: "The change says 50 and the rule 20" }
  const judgment: Judgment = {
    results: [
      {
        seed: change,
        status: "covered",
        outputs: [
          {
            type: "inferred",
            draft: draft({ subject: "Web editor", aspect: "Attachment limit", claim: "The web editor now departs from the upload rules", scope: "The two captures", kind: "inferred", confidence: "medium", basis: compared }),
            reads: [ofChange, ofLimit],
          },
          {
            type: "review",
            classification: "difference",
            intent: { target: { outputIndex: 0 }, question: "Is the higher limit of the web editor intended?", reason: "The upload rules say 20 MB", delivery: "notify" },
            reads: [],
          },
          {
            type: "review",
            classification: "open_question",
            intent: { target: { ref: limit }, question: "Does the scanner still load whole files?", reason: "The limits rest on it, 100% of them", delivery: "board" },
            basis: { source_refs: [], premise_refs: [limit], reason: "The rule gives this reason" },
            reads: [ofLimit],
          },
        ],
      },
    ],
  }
  const recorded = await judging.context.trace.recordJudgment({ seeds: [change], minWatermark: 2 }, judgment)
  const concluded = await commit(ActorKind.Investigator, operationId, createsOf(recorded.record))
  const inferred = concluded.changes[0]!.belief

  // One review in a run of its own, as the recorder accepts it.
  async function review(attempt: string, decide: (reads: TraceRef[]) => Disposition): Promise<Approved> {
    const { context, reads } = run(ActorKind.Skeptic, `${attempt}-${operationId}`)
    const traces = [(await reads.search({ text: "attachment limit" })).trace]
    for (const ref of [change, limit, importing, inferred]) traces.push((await reads.get(ref)).trace)
    const disposition = decide(traces)
    const trace = await context.trace.record({ name: TraceEventName.DispositionRecorded, data: disposition })
    return { record: recorded.record, proposer: concluded.actor, commit: concluded, approval: { trace, disposition } }
  }
  const approve = (output = NOTIFIED, attempt = `review-${output.outputIndex}`) =>
    review(attempt, reads => ({
      decision: "approve",
      candidate: { operationId, output },
      basis: { source_refs: [], premise_refs: [limit, importing], reason: "Bulk import explains nothing about the web editor" },
      reads,
    }))

  let retirements = 0
  const retire = (target: BeliefRef, replacement?: BeliefRef) =>
    commit(ActorKind.Dream, `maintain-${operationId}-${++retirements}`, [
      { type: "retire", target, reason: "The rule was replaced", ...(replacement && { replacement: { ref: replacement } }) },
    ])
  return { core, store, admit, review, approve, retire, beliefs: { limit, change, importing, inferred } }
}
export type SimulatedFinding = Awaited<ReturnType<typeof createFinding>>

export async function publishedBy(interaction: Interaction, approved: Approved): Promise<Ticket> {
  const result = await interaction.publish(approved)
  if (result.status !== PublicationStatus.Published) throw new Error(JSON.stringify(result))
  return result.ticket
}

export async function discuss(interaction: Interaction, ticketId: string): Promise<void> {
  for (const { speaker, text } of DISCUSSION) await interaction.comment(ticketId, { personId: speaker, text })
}
export const conclude = (interaction: Interaction, ticketId: string, { resolver, text }: { resolver: string; text: string } = CONCLUSIONS.scoped) =>
  interaction.resolve(ticketId, { personId: resolver, conclusion: text })

// SIMULATED extractions of a resolution whose discussion is `DISCUSSION`: five lines of metadata, then two lines for each
// turn. The question is on L7, the last turn of the discussion on L13 and the conclusion on L15.
const [web, mobile] = CONCLUSIONS.scoped.text.split(/(?<=\.) /) as [string, string]
export const TWO_DEFAULTS = [
  extracted({ subject: "Web editor", claim: "Attachments may have up to 50 MB", scope: "The web editor", evidence: [{ lines: "L15", quote: web }] }),
  extracted({ subject: "Mobile app", claim: "Attachments keep the limit of 20 MB", scope: "The mobile app", evidence: [{ lines: "L15", quote: mobile }] }),
]
export const ONLY_DISCUSSED = extracted({ claim: "All limits will be dropped", evidence: [{ lines: "L13", quote: DISCUSSION[2].text }] })

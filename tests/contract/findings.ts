import {
  ActorKind,
  AdmissionStatus,
  type BeliefDraft,
  type BeliefRef,
  type Commit,
  createsOf,
  type Disposition,
  type ExecutionContext,
  type HumanSignal,
  isCurrent,
  type Judgment,
  type Mutation,
  MutationStatus,
  OperationErrorCode,
  type PreparedSource,
  ReadStatus,
  type RecordedJudgment,
  type Resolution,
  type ResolutionIntake,
  resolutionSignal,
  type SourceRef,
  type Ticket,
  ticketContent,
  type TracedCognitiveRead,
  TraceEventName,
  type TraceRef,
} from "../../contracts"
import { SimulatedCore } from "../doubles/cognitive-core"
import { SimulatedRead } from "../doubles/cognitive-read"
import { SimulatedTrace, simulatedExecution, traceReads } from "../doubles/execution"
import { ScriptedIntake } from "../doubles/interaction"
import { as, draft, prepared } from "./examples"

// SIMULATED consumer examples of one finding, from the admission of its evidence to the reuse of its answer. A person
// wrote every judgment, so nothing here is a cognitive result. The calls, references and commits are those of the
// doubles, so a consumer can start from any stage before the real producer of that stage exists:
// - sources and guidance (#60): `admitted`, `updateGuidance`
// - review of candidates (#35): `judged`, `review`
// - handoff and publication (#59, #33): `judged`, `review`, `publish`
// - resolution and its processing (#33): `resolve`, `INTAKES`

const TIME = "2026-02-02T10:00:00.000Z"
const HANDBOOK = "API clients may send 100 requests per minute.\nExports are deleted after 30 days.\n"
const GATEWAY = "requests_per_minute: 500\nexport_retention_days: 30\nbanner: blue\n"

const stated = (source_id: string, line: number, content: Partial<BeliefDraft>): BeliefDraft =>
  draft({
    scope: `As captured in ${source_id}`,
    basis: { source_refs: [{ source_id, locator: `L${line}` }], premise_refs: [], reason: "Stated in this line" },
    ...content,
  })

const committed = (result: Awaited<ReturnType<SimulatedCore["commit"]>>): Commit => {
  if (result.status !== MutationStatus.Committed) throw new Error(JSON.stringify(result))
  return result.commit
}

export async function createFindings() {
  const core = new SimulatedCore()
  const trace = new SimulatedTrace()
  const index = new SimulatedRead(core)

  const run = (kind: ActorKind, taskId: string, causes: string[] = []) => {
    const context = simulatedExecution({ taskId, ...as(kind), causes, trace })
    return { context, reads: traceReads(index, context) }
  }
  const commit = async (kind: ActorKind, operation_id: string, mutations: Mutation[], sources?: PreparedSource[], causes: string[] = []) =>
    committed(await core.commit({ operation_id, ...as(kind), causes, sources, mutations }, as(kind)))
  // One Provider admission. A retry under the same ID returns the original commit.
  const admit = async (operationId: string, source: PreparedSource, drafts: BeliefDraft[]) =>
    (await commit(ActorKind.Provider, operationId, drafts.map(draft => ({ type: "create", draft })), [source])).changes.map(({ after }) => after)

  const [limit, retention] = (await admit("admit-handbook-v1", prepared("S-handbook-v1", HANDBOOK, { origin: { location: "handbook.md", version: "v1" } }), [
    stated("S-handbook-v1", 1, { subject: "API clients", aspect: "Request limit", claim: "Clients may send 100 requests per minute", kind: "asserted" }),
    stated("S-handbook-v1", 2, { subject: "Exports", aspect: "Retention", claim: "Exports are deleted after 30 days", kind: "asserted" }),
  ])) as [BeliefRef, BeliefRef]
  const [gateway, exports, banner, audit] = (await admit("admit-gateway", prepared("S-gateway", GATEWAY), [
    stated("S-gateway", 1, { subject: "Gateway", aspect: "Request limit", claim: "The gateway allows 500 requests per minute" }),
    stated("S-gateway", 2, { subject: "Export job", aspect: "Retention", claim: "The job deletes exports after 30 days" }),
    stated("S-gateway", 3, { subject: "Login page", aspect: "Banner", claim: "The banner is blue" }),
    stated("S-gateway", 1, { subject: "Audit", aspect: "Logging", claim: "Requests above the limit are logged", confidence: "low" }),
  ])) as [BeliefRef, BeliefRef, BeliefRef, BeliefRef]
  const seeds = [gateway, exports, banner, audit]

  return {
    core,
    trace,
    index,
    run,
    commit,
    admitted: { limit, retention, gateway, exports, banner, audit },

    // One judgment with every kind of Seed result:
    // 0. an inference with a question about it, and a question of another class about an existing rule,
    // 1. aligned: the Seed complies with a recorded rule, and the result adopts both,
    // 2. covered with nothing to report, which is no statement of compliance,
    // 3. unresolved, because the check could not be completed.
    async judged(): Promise<{ recorded: RecordedJudgment; commit: Commit }> {
      const { context, reads } = run(ActorKind.Investigator, "investigate-1", ["admit-gateway"])
      const [ofGateway, ofLimit, ofExports, ofRetention] = await tracesOf(reads, gateway, limit, exports, retention)
      const compared = { source_refs: [], premise_refs: [gateway, limit], reason: "The gateway allows 500 and the handbook 100" }
      const judgment: Judgment = {
        results: [
          {
            seed: gateway,
            status: "covered",
            outputs: [
              {
                type: "inferred",
                draft: draft({ subject: "Gateway", aspect: "Request limit", claim: "The gateway allows five times the documented limit", scope: "The two captures", kind: "inferred", confidence: "medium", basis: compared }),
                reads: [ofGateway, ofLimit],
              },
              {
                type: "review",
                classification: "difference",
                intent: { target: { outputIndex: 0 }, question: "Is the higher gateway limit intended?", reason: "Clients may rely on either number", delivery: "notify" },
                reads: [],
              },
              {
                type: "review",
                classification: "open_question",
                intent: { target: { ref: limit }, question: "Does the documented limit cover internal clients?", reason: "The handbook does not say so", delivery: "board" },
                basis: { source_refs: [], premise_refs: [limit], reason: "The rule names no kind of client" },
                reads: [ofLimit],
              },
            ],
          },
          {
            seed: exports,
            status: "covered",
            assessment: "aligned",
            outputs: [],
            basis: { source_refs: [], premise_refs: [exports, retention], reason: "Both say 30 days" },
            reads: [ofExports, ofRetention],
          },
          { seed: banner, status: "covered", outputs: [] },
          { seed: audit, status: "unresolved", reason: "No index could answer", outputs: [] },
        ],
      }
      const recorded = await context.trace.recordJudgment({ seeds, minWatermark: 2 }, judgment)
      return { recorded, commit: await commit(ActorKind.Investigator, "investigate-1", createsOf(recorded.record), undefined, context.causes) }
    },

    // One review of a candidate in a run of its own. `decide` gets what the run read and says what to record.
    async review(
      attempt: string,
      open: { beliefs: BeliefRef[]; search?: string },
      decide: (reads: TraceRef[]) => Disposition,
    ): Promise<{ trace: TraceRef; disposition: Disposition }> {
      const { context, reads } = run(ActorKind.Skeptic, attempt, ["investigate-1"])
      const searched = open.search ? [(await reads.search({ text: open.search })).trace] : []
      const disposition = decide([...searched, ...(await tracesOf(reads, ...open.beliefs))])
      return { trace: await context.trace.record({ name: TraceEventName.DispositionRecorded, data: disposition }), disposition }
    },

    // What the publisher writes. The ID, the Tags and the time are its own, and everything else follows from the records.
    // Not built yet: the real publisher (#33, #59) first has to call something like `outdatedPremises`, in the same
    // transaction that stores the Ticket and serialized with retirements. If it names one, the candidate goes back for
    // a recheck instead.
    publish({ recorded, commit }: { recorded: RecordedJudgment; commit: Commit }, approval: { trace: TraceRef; disposition: Disposition }): Ticket {
      const content = ticketContent({ record: recorded.record, commit, approval, proposer: commit.actor })
      return { id: "T-1", ...content, tags: ["tag-request-limits"], publishedAt: TIME }
    },

    // The adopted premises that are no longer the Active head of their Belief.
    async outdatedPremises({ basis }: Pick<Ticket, "basis">): Promise<BeliefRef[]> {
      const reads = await Promise.all(basis.premise_refs.map(ref => core.get(ref)))
      return basis.premise_refs.filter((_, index) => {
        const read = reads[index]!
        return read.status !== ReadStatus.Ok || !isCurrent(read.value)
      })
    },

    // Submits the resolution as M7 does, under the operation ID that the Human Provider derives from the submission.
    async resolve(ticket: Ticket, resolution: Resolution, extract: (signal: HumanSignal, source: SourceRef) => BeliefDraft[]): Promise<ResolutionIntake> {
      const signal = resolutionSignal(ticket, resolution)
      const context: ExecutionContext = run(ActorKind.Provider, `human-${signal.submissionId}`, [ticket.candidate.operationId]).context
      return { ticketId: ticket.id, admission: await new ScriptedIntake(core, extract).submit(signal, context) }
    },

    // A new version of a document that is marked as guidance. The Provider only adds: a new Source and a new Belief.
    // Dream then retires what the new version explicitly replaces. The first version and its citations stay.
    async updateGuidance() {
      const text = HANDBOOK.replace("100", "500")
      const source = prepared("S-handbook-v2", text, { origin: { location: "handbook.md", version: "v2" } })
      const [raised] = (await admit("admit-handbook-v2", source, [
        stated("S-handbook-v2", 1, { subject: "API clients", aspect: "Request limit", claim: "Clients may send 500 requests per minute", kind: "asserted" }),
      ])) as [BeliefRef]
      const reason = "The new version states another limit for the same clients"
      const { changes } = await commit(ActorKind.Dream, "maintain-1", [{ type: "retire", target: limit, reason, replacement: { ref: raised } }], undefined, ["admit-handbook-v2"])
      return { raised, retired: changes[0]!.after }
    },
  }
}
export type Findings = Awaited<ReturnType<typeof createFindings>>

const tracesOf = async (reads: TracedCognitiveRead, ...refs: BeliefRef[]): Promise<[TraceRef, TraceRef, TraceRef, TraceRef]> =>
  (await Promise.all(refs.map(ref => reads.get(ref)))).map(({ trace }) => trace) as [TraceRef, TraceRef, TraceRef, TraceRef]

const person = (id: string) => ({ kind: ActorKind.Human, id })

// The snapshot of a discussion between three people. The cited Beliefs are `admitted.gateway` and `admitted.limit`.
export const RESOLUTION: Resolution = {
  ticketId: "T-1",
  resolver: person("ana"),
  conclusion: "The gateway limit of 500 applies to internal clients only. External clients keep 100.",
  discussion: [
    { speaker: person("ben"), text: "I think 500 was a load test. @ana, @chloe, do you know?", createdAt: "2026-02-02T11:05:00.000Z", mentions: [person("ana"), person("chloe")] },
    {
      speaker: person("chloe"),
      text: "No. This setting is for our own services, and the handbook speaks of clients outside.",
      createdAt: "2026-02-02T11:20:30.250Z",
      references: [{ belief_id: "simulated-B-3", revision: 1 }, { belief_id: "simulated-B-1", revision: 1 }],
    },
    { speaker: person("ben"), text: "Then both are right.", createdAt: "2026-02-03T08:58:00.000Z" },
  ],
  resolvedAt: "2026-02-03T09:00:00.000Z",
}

// How the processing of one resolution can stand. None of them changes the Ticket or its resolution.
export const INTAKES: Record<"pending" | "empty" | "rejected" | "failed", ResolutionIntake> = {
  pending: { ticketId: "T-1", admission: null },
  empty: { ticketId: "T-1", admission: { status: AdmissionStatus.Empty } },
  rejected: { ticketId: "T-1", admission: { status: AdmissionStatus.Rejected, rejection: { status: MutationStatus.Forbidden, reason: "The caller is not a Provider" } } },
  failed: {
    ticketId: "T-1",
    admission: { status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.Timeout, message: "The extraction took too long", retryable: true } },
  },
}

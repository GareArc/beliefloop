import { z } from "zod"
import {
  ActorKind,
  type BeliefRef,
  type CandidateReviewer,
  type Commit,
  type ExecutionContext,
  type Investigator,
  type Judgment,
  type LifecycleManager,
  MutationStatus,
  MutationType,
  SeedStatus,
  type TraceRef,
} from "@beliefloop/contracts"
import type { CognitiveServices, Platform } from "../src/composition"
import { traceReads } from "../src/modules/trace"
import { as, draft, prepared } from "./contract/examples"
import { SimulatedRead } from "./doubles/cognitive-read"
import { type RecordingTickets, type ReviewerOptions, simulatedReviewer } from "./doubles/tickets"
import { LOCAL_EMBEDDING, type ModelDefaults } from "../src/infrastructure/models"

export const SIMULATED_KEY = "SIMULATED_MODEL_KEY"
export const simulatedModels = (vendorUrl: string, keyEnv: string = SIMULATED_KEY): ModelDefaults => ({
  profiles: { simulated: { adapter: "deepseek", model: "deepseek-flash", baseUrl: vendorUrl, keyEnv } },
  generation: "simulated",
  embedding: LOCAL_EMBEDDING,
})

// SIMULATED. One Belief and one question per seed, written by this code. The model is asked once, and its answer is not
// used. It shows dispatch and recovery, not cognition.
const judge = (seeds: { seed: BeliefRef; read: TraceRef }[]): Judgment => ({
  results: seeds.map(({ seed, read }) => ({
    seed,
    status: SeedStatus.Covered,
    outputs: [
      {
        type: "inferred",
        draft: draft({
          claim: `Simulated inference about ${seed.belief_id}`,
          kind: "inferred",
          basis: { source_refs: [], premise_refs: [seed], reason: "Simulated" },
        }),
        reads: [read],
      },
      {
        type: "review",
        classification: "open_question",
        intent: { target: { outputIndex: 0 }, question: "Is this intended?", reason: "Simulated", delivery: "board" },
        reads: [],
      },
    ],
  })),
})

export type SimulationOptions = ReviewerOptions & {
  around?: (investigator: Investigator) => Investigator
  aroundReviewer?: (reviewer: CandidateReviewer) => CandidateReviewer
  // Binds a Skeptic that investigates too.
  skeptic?: boolean
}

export function simulatedServices(
  { core, models }: Platform,
  tickets: Pick<RecordingTickets, "publish" | "get" | "findByOperation" | "findOpen">,
  { around = investigator => investigator, aroundReviewer = reviewer => reviewer, skeptic = false, ...reviewing }: SimulationOptions = {},
): CognitiveServices {
  const reads = new SimulatedRead(core)
  const ask = (context: ExecutionContext) =>
    models.generation(context.actor.kind).generate(
      {
        instructions: "Answer in JSON",
        messages: [{ role: "user", content: "Simulated" }],
        tools: [],
        output: z.object({ answer: z.string() }),
        maxOutputTokens: 100,
      },
      context,
    )
  const investigator = around({
    async investigate(unit, context) {
      const traced = traceReads(reads, context)
      const opened = await Promise.all(unit.seeds.map(async seed => ({ seed, read: (await traced.get(seed)).trace })))
      await ask(context)
      return (await context.trace.recordJudgment(unit, judge(opened))).record
    },
  })
  return {
    reviewer: aroundReviewer(simulatedReviewer(reads, { ...reviewing, ask })),
    publisher: tickets,
    tickets,
    monitor: reads,
    investigator,
    // It finds nothing. Its guards ask for two independent premises, which one Seed does not have.
    ...(skeptic && { skeptic: silentSkeptic(ask) }),
  }
}

const silentSkeptic = (ask: (context: ExecutionContext) => Promise<unknown>): Investigator => ({
  async investigate(unit, context) {
    await ask(context)
    const results = unit.seeds.map(seed => ({ seed, status: SeedStatus.Covered, outputs: [] }))
    return (await context.trace.recordJudgment(unit, { results })).record
  },
})

// SIMULATED evidence: one capture with `count` Observed Beliefs, admitted by the real Lifecycle.
export async function admitEvidence(core: LifecycleManager, operationId: string, count = 1): Promise<Commit> {
  const capture = prepared(`S-${operationId}`, `Simulated evidence of ${operationId}`)
  const basis = { source_refs: [{ source_id: capture.source.id }], premise_refs: [], reason: "Simulated" }
  const drafts = Array.from({ length: count }, (_, index) => draft({ subject: `Subject ${operationId}-${index}`, basis }))
  const result = await core.commit(
    {
      operation_id: operationId,
      ...as(ActorKind.Provider),
      causes: [],
      sources: [capture],
      mutations: drafts.map(draft => ({ type: MutationType.Create, draft })),
    },
    as(ActorKind.Provider),
  )
  if (result.status !== MutationStatus.Committed) throw new Error(`The evidence was ${result.status}`)
  return result.commit
}

// SIMULATED. A cognitive role that concludes something about an existing Belief.
export async function commitInternally(core: LifecycleManager, kind: ActorKind, operationId: string, premise: BeliefRef) {
  const basis = { source_refs: [], premise_refs: [premise], reason: "Simulated" }
  const created = draft({ subject: operationId, kind: "inferred", basis })
  const mutations = [{ type: MutationType.Create, draft: created }]
  const result = await core.commit({ operation_id: operationId, ...as(kind), causes: [], mutations }, as(kind))
  if (result.status !== MutationStatus.Committed) throw new Error(`The inference was ${result.status}`)
  return result.commit
}

// Dream retires a Belief, with or without another one in its place.
export async function retire(core: LifecycleManager, operationId: string, target: BeliefRef, replacement?: BeliefRef) {
  const reason = "Simulated: it no longer holds"
  const mutations = [{ type: MutationType.Retire, target, reason, ...(replacement && { replacement: { ref: replacement } }) }]
  const result = await core.commit({ operation_id: operationId, ...as(ActorKind.Dream), causes: [], mutations }, as(ActorKind.Dream))
  if (result.status !== MutationStatus.Committed) throw new Error(`The retirement was ${JSON.stringify(result)}`)
  return result.commit
}

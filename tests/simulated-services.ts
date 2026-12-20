import { z } from "zod"
import {
  ActorKind,
  type BeliefRef,
  type Commit,
  type ExecutionContext,
  type Investigator,
  type Judgment,
  type LifecycleManager,
  MutationStatus,
  MutationType,
  type ReviewDesk,
  SeedStatus,
  type TraceRef,
} from "../contracts"
import type { CognitiveServices, Platform } from "../src/composition"
import { traceReads } from "../src/modules/trace"
import { as, draft, prepared } from "./contract/examples"
import { SimulatedRead } from "./doubles/cognitive-read"

export const SIMULATED_KEY = "SIMULATED_MODEL_KEY"
export const simulatedModels = (vendorUrl: string) => `
profiles:
  simulated: { adapter: deepseek, model: deepseek-flash, baseUrl: "${vendorUrl}", keyEnv: ${SIMULATED_KEY} }
  local: { adapter: transformers, model: Xenova/multilingual-e5-small }
generation: simulated
embedding: local
`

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
          state: "open",
          basis: { source_refs: [], premise_refs: [seed], reason: "Simulated" },
        }),
        reads: [read],
      },
      {
        type: "review",
        intent: { target: { outputIndex: 0 }, question: "Is this intended?", reason: "Simulated", delivery: "board" },
        reads: [],
      },
    ],
  })),
})

export function simulatedServices(
  { core, models }: Platform,
  desk: ReviewDesk,
  around: (investigator: Investigator) => Investigator = investigator => investigator,
): CognitiveServices {
  const reads = new SimulatedRead(core)
  const model = models.generation(ActorKind.Investigator)
  const ask = (context: ExecutionContext) =>
    model.generate(
      {
        instructions: "Answer in JSON",
        messages: [{ role: "user", content: "Simulated" }],
        tools: [],
        output: z.object({ answer: z.string() }),
        maxOutputTokens: 100,
      },
      context,
    )
  return {
    desk,
    monitor: reads,
    createInvestigator: ({ finishJudgment }) =>
      around({
        async investigate(unit, context) {
          const traced = traceReads(reads, context)
          const opened = await Promise.all(unit.seeds.map(async seed => ({ seed, read: (await traced.get(seed)).trace })))
          await ask(context)
          const recorded = await context.trace.recordJudgment(unit, judge(opened))
          await finishJudgment(recorded, context)
          return recorded.record
        },
      }),
  }
}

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
  const created = draft({ subject: operationId, kind: "inferred", state: "open", basis })
  const mutations = [{ type: MutationType.Create, draft: created }]
  const result = await core.commit({ operation_id: operationId, ...as(kind), causes: [], mutations }, as(kind))
  if (result.status !== MutationStatus.Committed) throw new Error(`The inference was ${result.status}`)
  return result.commit
}

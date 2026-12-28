import {
  ActorKind,
  type BeliefRef,
  type Commit,
  type Disposition,
  type ExecutionContext,
  type Judgment,
  type Mutation,
  MutationStatus,
  type OutputPosition,
  type PreparedSource,
  type Ticket,
  type TracedCognitiveRead,
  TraceEventName,
  type TraceRef,
} from "@beliefloop/contracts"
import type { Application } from "../../src/composition"
import { createCandidateStore } from "../../src/infrastructure/postgres/candidate-store"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { createTraceRecorder, tracedCall, traceReads } from "../../src/modules/trace"
import { reviewTaskId } from "../../src/runtime/candidates"
import { createFinishJudgment } from "../../src/runtime/finish-judgment"
import { createRunner } from "../../src/runtime/runner"
import { systemClock } from "../../src/shared/clock"
import { as } from "../contract/examples"
import { SimulatedRead } from "../doubles/cognitive-read"

type Work<T> = (context: ExecutionContext, reads: TracedCognitiveRead) => Promise<T>
type Reads = Map<string, TraceRef>

const BUDGET = { maxTokens: 5_000, maxModelCalls: 7, timeoutMs: 60_000 }

// Writes history with the real Runner, recorder, Lifecycle, candidates and Tickets of a composed application. SIMULATED:
// a person wrote every judgment and disposition, and the search matches words. No model is called.
// `searchedCommits` bounds what a search reads, so that a long history is written fast.
export function historian(app: Pick<Application, "core" | "database" | "interaction">, searchedCommits: number | null = null) {
  const { core, database, interaction } = app
  const store = createPostgresTraceStore(database)
  const candidates = createCandidateStore(database)
  const finish = createFinishJudgment({ lifecycle: core, candidates, clock: systemClock, quietMs: 0 })
  const index = new SimulatedRead(core)
  index.holdAt(searchedCommits)
  const runner = createRunner({ clock: systemClock, log: () => {}, graceMs: 100, recorderOf: run => createTraceRecorder({ store }, run) })

  // One attempt, with its start and its end in Trace.
  const run = <T>(kind: ActorKind, taskId: string, work: Work<T>, causes: string[] = []) =>
    runner.run({ taskId, causes, ...as(kind), budget: BUDGET }, context => work(context, traceReads(index, context)))

  async function commit(kind: ActorKind, operation_id: string, mutations: Mutation[], sources?: PreparedSource[], causes: string[] = []): Promise<Commit> {
    const result = await core.commit({ operation_id, ...as(kind), causes, sources, mutations }, as(kind))
    if (result.status !== MutationStatus.Committed) throw new Error(JSON.stringify(result))
    return result.commit
  }

  const openAll = async (reads: TracedCognitiveRead, refs: BeliefRef[]): Promise<Reads> => {
    const traces: Reads = new Map()
    for (const ref of refs) traces.set(ref.belief_id, (await reads.get(ref)).trace)
    return traces
  }

  return {
    store,
    run,
    commit,

    // Records a judgment that opened `opened`, commits it and stages its questions, as Runtime does.
    judge: (operationId: string, opened: BeliefRef[], write: (reads: (...refs: BeliefRef[]) => TraceRef[]) => Judgment, { kind = ActorKind.Investigator as ActorKind, causes = [] as string[] } = {}) =>
      run(
        kind,
        operationId,
        async (context, reads) => {
          await tracedCall(context.trace, "projection.wait", { minWatermark: 1 }, () => index.waitFor(1, 10))
          await reads.search({ text: "attachment limit" })
          const traces = await openAll(reads, opened)
          const judgment = write((...refs) => refs.map(({ belief_id }) => traces.get(belief_id)!))
          const seeds = judgment.results.map(({ seed }) => seed)
          return finish(await context.trace.recordJudgment({ seeds, minWatermark: 1 }, judgment), context)
        },
        causes,
      ),

    // The last check of one staged question, up to its Ticket or its private end.
    async review(operationId: string, output: OutputPosition, opened: BeliefRef[], decide: "approve" | "suppress", reason: string): Promise<Ticket | null> {
      const candidate = { operationId, output }
      const taskId = reviewTaskId({ candidate, round: 1 })
      const approval = await run(ActorKind.Skeptic, taskId, async ({ trace }, reads) => {
        const searched = (await reads.search({ text: "attachment limit" })).trace
        const traces = await openAll(reads, opened)
        const disposition: Disposition = {
          decision: decide,
          candidate,
          basis: { source_refs: [], premise_refs: opened.slice(0, 1), reason },
          reads: [searched, ...traces.values()],
        }
        return { disposition, trace: await trace.record({ name: TraceEventName.DispositionRecorded, data: disposition }) }
      })
      if (decide === "suppress") return null
      const [judged, committed] = await Promise.all([store.findJudgment(operationId), core.findCommit(operationId)])
      const result = await interaction.publish({
        record: judged!.data as never,
        proposer: as(ActorKind.Investigator).actor,
        commit: committed.status === "ok" ? committed.value : null,
        approval,
      })
      if (result.status !== "published") throw new Error(JSON.stringify(result))
      return result.ticket
    },
  }
}

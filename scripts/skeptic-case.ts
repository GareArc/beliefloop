// One case of evals/skeptic: both roles investigate the change, then every question gets its final review.
import {
  type ActorKind as Kind,
  ActorKind,
  beliefKey,
  type BeliefRef,
  type CandidateReview,
  Classification,
  type Commit,
  createsOf,
  evidenceOf,
  type ExecutionContext,
  type InvocationContext,
  MutationStatus,
  type Mutation,
  outputsOf,
  OutputType,
  type RecordedJudgment,
  reviewTarget,
  type RunBudget,
  ReadStatus,
  type TraceEvent,
} from "../contracts"
import { type Capture, type Case, type CaseRun, type Finding, Proposer } from "../evals/skeptic/evaluation"
import { createCandidateReviewer, createInvestigator, createSkeptic, REVIEW } from "../src/modules/investigation"
import { createTraceReader, traceReads } from "../src/modules/trace"
import { RecordingReviewDesk } from "../tests/doubles/interaction"
import { eventsOf, runnerOf, type World } from "./eval-world"
import { admitCapture } from "./skeptic-records"

export const DISCOVERY: RunBudget = { maxTokens: 60_000, maxModelCalls: 8, timeoutMs: 300_000 }
export const FINAL_REVIEW: RunBudget = { maxTokens: 40_000, maxModelCalls: 6, timeoutMs: 300_000 }

// What one run leaves on disk. `events` are by the role that spent them, for the usage and for diagnosis. `names` has the
// name of each record by its Belief ID.
export type SkepticRun = CaseRun & { events: Record<string, TraceEvent[]>; names: Record<string, string> }

export async function investigateAndReview(own: Case, background: Capture[], repeat: number, world: World): Promise<SkepticRun> {
  const { core, store, now } = world
  const reader = createTraceReader({ store, facts: world.facts, reviews: new RecordingReviewDesk() })
  const runner = runnerOf(world)
  const ports = { read: world.read, gateway: world.generation(ActorKind.Skeptic) }
  const names = new Map<string, string>()
  const refs = new Map<string, BeliefRef>()
  const errors: string[] = []
  const tasks: { role: string; taskId: string }[] = []

  const attempt = async <T>(role: string, kind: Kind, budget: RunBudget, work: (context: ExecutionContext) => Promise<T>): Promise<{ taskId: string; result: T | null }> => {
    // A neutral ID, because it reaches the recorded invocation.
    const taskId = `task-${crypto.randomUUID()}`
    tasks.push({ role, taskId })
    const invocation: InvocationContext = { taskId, causes: [], actor: { kind, id: kind }, budget }
    const result = await runner.run(invocation, work).catch((error: unknown) => (errors.push(`${role}: ${String(error)}`), null))
    return { taskId, result }
  }
  const commit = async (kind: Kind, operation_id: string, mutations: Mutation[]): Promise<Commit> => {
    const actor = { kind, id: kind }
    const result = await core.commit({ operation_id, actor, causes: [], mutations }, { actor })
    if (result.status !== MutationStatus.Committed) throw new Error(`${operation_id} was ${result.status}`)
    return result.commit
  }
  async function admit(capture: Capture) {
    for (const [name, ref] of await admitCapture(core, capture, now())) (names.set(beliefKey(ref), name), refs.set(name, ref))
  }

  for (const capture of [...background, own.change]) await admit(capture)
  await world.index()
  await world.refreshClusters()
  const seeds = own.change.beliefs.map(({ name }) => refs.get(name)!)
  const unit = { seeds, minWatermark: 0 }

  // Neither sees anything of the other: nothing is committed before both have ended.
  const { about, evidence, question, reason, argument } = own.candidate
  const [investigated, sought, prepared] = await Promise.all([
    attempt("investigator", ActorKind.Investigator, DISCOVERY, context => createInvestigator({ ...ports, gateway: world.generation(ActorKind.Investigator) }).investigate(unit, context)),
    attempt("skeptic discovery", ActorKind.Skeptic, DISCOVERY, context => createSkeptic(ports).investigate(unit, context)),
    // Written by a person and recorded like a judgment of the Investigator. It calls no model.
    attempt("prepared", ActorKind.Investigator, { ...DISCOVERY, maxModelCalls: 0 }, async context => {
      const reads = traceReads(ports.read, context)
      const opened = await Promise.all(evidence.map(name => reads.get(refs.get(name)!)))
      const output = {
        type: OutputType.Review,
        classification: Classification.OpenQuestion,
        intent: { target: { ref: refs.get(about)! }, question, reason, delivery: "board" as const },
        basis: { source_refs: [], premise_refs: evidence.map(name => refs.get(name)!), reason: argument },
        reads: opened.map(({ trace }) => trace),
      }
      return context.trace.recordJudgment(unit, { results: seeds.map((seed, index) => ({ seed, status: "covered", outputs: index === 0 ? [output] : [] })) })
    }),
  ])

  const candidates: { proposer: Proposer; review: CandidateReview }[] = []
  const collect = async (proposer: Proposer, kind: Kind, taskId: string) => {
    const found = await reader.findJudgment(taskId)
    if (found.status !== ReadStatus.Ok) return
    const recorded: RecordedJudgment = found.value
    const mutations = createsOf(recorded.record)
    const committed = mutations.length > 0 ? await commit(kind, taskId, mutations) : null
    for (const { position } of outputsOf(recorded.record, OutputType.Review)) {
      candidates.push({ proposer, review: { candidate: { operationId: taskId, output: position }, recorded, commit: committed } })
    }
  }
  await collect(Proposer.Investigator, ActorKind.Investigator, investigated.taskId)
  await collect(Proposer.Skeptic, ActorKind.Skeptic, sought.taskId)
  await collect(Proposer.Prepared, ActorKind.Investigator, prepared.taskId)
  if (own.later) await admit(own.later)
  await world.index()

  const findings = await Promise.all(
    candidates.map(async ({ proposer, review }): Promise<Finding> => {
      const { candidate, recorded, commit } = review
      const role = proposer === Proposer.Prepared ? "final review of prepared" : "final review"
      const { taskId, result } = await attempt(role, ActorKind.Skeptic, FINAL_REVIEW, context => createCandidateReviewer(ports).review(review, context))
      const position = candidate.output
      const cited = [...evidenceOf(recorded.record, position).basis.premise_refs, reviewTarget(recorded.record, position, commit)]
      const asked = outputsOf(recorded.record, OutputType.Review).find(({ position: at }) => at.resultIndex === position.resultIndex && at.outputIndex === position.outputIndex)!
      const ended = callOutput(await eventsOf(store, taskId), REVIEW)
      const disposition = result?.disposition
      return {
        proposer,
        question: asked.output.intent.question,
        cites: [...new Set(cited.map(ref => names.get(beliefKey(ref)) ?? "inference"))],
        decision: disposition?.decision ?? null,
        verdict: ended?.verdict ?? null,
        reason: disposition ? ("basis" in disposition ? disposition.basis.reason : disposition.reason) : null,
      }
    }),
  )

  const events: SkepticRun["events"] = {}
  for (const { role, taskId } of tasks) (events[role] ??= []).push(...(await eventsOf(store, taskId)))
  return { case: own.id, repeat, findings, errors, events, names: Object.fromEntries([...refs].map(([name, { belief_id }]) => [belief_id, name])) }
}

function callOutput(events: TraceEvent[], operation: string): any {
  const data = events.map(event => event.data as Record<string, any>)
  const callId = data.find(call => call.operation === operation)?.callId
  return data.find(call => call.callId === callId && "output" in call)?.output
}

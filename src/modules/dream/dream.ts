import {
  ActorKind,
  type Belief,
  BeliefKind,
  type CognitiveRead,
  type Commit,
  type ExecutionContext,
  isAnswered,
  type LifecycleManager,
  type Maintenance,
  type ModelGateway,
  ModelPurpose,
  MutationStatus,
  MutationType,
  OperationError,
  OperationErrorCode,
  ReadStatus,
  type TracedCognitiveRead,
  TraceEventName,
} from "../../../contracts"
import { createEvidence, type Evidence, type Key } from "../investigation"
import { tracedCall, traceReads } from "../trace"
import { DreamAnswer, type FragmentsOf, hasLostPremise, TARGET, toChanges } from "./answer"
import { type MaintenanceOutcome, MaintenanceResult, type MaintenanceTarget } from "./outcome"
import { INSTRUCTIONS, repairRequest, situation } from "./prompt"

// Related records that the model sees. A search returns many more: whatever was asked and concluded about a rule can rank
// above the older rule itself.
const RECORDS = 8
const HITS = 50
// The source passages of one record.
const FRAGMENTS = 2
// Reasoning included, which varies widely.
const OUTPUT_TOKENS = 12_000

export type DreamPorts = {
  read: CognitiveRead
  lifecycle: Pick<LifecycleManager, "commit">
  // The generation profile bound to the role.
  gateway: ModelGateway
}

type Check = Pick<MaintenanceTarget, "target" | "trigger">

export interface Dream {
  // Looks at one Belief and at what a search finds around it, and ends with one change that is committed, or with none.
  // `recorded` is what an earlier attempt at this task decided to write: it is submitted without asking again.
  // Rejects with OperationError if it could not come to an end.
  maintain(check: Check & { recorded: Maintenance | null }, context: ExecutionContext): Promise<MaintenanceOutcome>
}

const unwritten = (result: MaintenanceResult, reason: string): MaintenanceOutcome => ({ result, reason, operationId: null, retired: [], created: [] })
const codeOf = (error: unknown) => (error instanceof OperationError ? error.code : null)

// M5. One target, one search, one question to the model and at most one repair. The model says what the records mean.
// Code decides whether that allows a change, builds it from the exact records and submits it to Lifecycle.
export function createDream({ read, lifecycle, gateway }: DreamPorts): Dream {
  // The change to write, or the reason to change nothing.
  async function decide({ target, trigger }: Check, context: ExecutionContext): Promise<Maintenance | string> {
    const collected = await collect(traceReads(read, context), target)
    if (typeof collected === "string") return collected
    context.signal.throwIfAborted()

    const { evidence, fragmentsOf, shown: keys } = collected
    const shown = situation(evidence, trigger, keys)
    const generate = async (request: string, purpose: ModelPurpose): Promise<DreamAnswer> => {
      const messages = [{ role: "user" as const, content: `${shown}\n\n${request}` }]
      const result = await gateway.generate({ instructions: INSTRUCTIONS, messages, tools: [], output: DreamAnswer, maxOutputTokens: OUTPUT_TOKENS, purpose }, context)
      if (result.type === "output") return result.output
      throw new OperationError(OperationErrorCode.MalformedOutput, "The answer calls a tool although none was offered")
    }
    const conclude = ({ rationale }: DreamAnswer, changes: Maintenance["changes"]) =>
      changes.length > 0 ? { operationId: context.taskId, changes } : evidence.withNames(rationale, [TARGET, ...keys])

    let answer: DreamAnswer | null = null
    let problems: string[]
    try {
      answer = await generate("Check S1.", ModelPurpose.Judgment)
      const first = toChanges(evidence, fragmentsOf, answer)
      if (first.problems.length === 0) return conclude(answer, first.changes)
      problems = first.problems
    } catch (error) {
      const code = codeOf(error)
      if (code === OperationErrorCode.Refused) return "The model refused to check it."
      if (code === OperationErrorCode.TruncatedOutput) problems = ["it was cut off, so be shorter"]
      else if (code === OperationErrorCode.MalformedOutput) problems = ["it did not have the required form"]
      else throw error
    }
    const repaired = await generate(repairRequest(problems, answer), ModelPurpose.Repair)
    const second = toChanges(evidence, fragmentsOf, repaired)
    if (second.problems.length === 0) return conclude(repaired, second.changes)
    // What the records do not carry even now is a doubt, and in doubt nothing changes.
    return `A proposed change was not supported by the records: ${second.problems.join("; ")}.`
  }

  async function submit({ changes }: Maintenance, context: ExecutionContext): Promise<MaintenanceOutcome> {
    const { taskId: operation_id, actor, causes, trace } = context
    const mutations = changes.map(({ mutation }) => mutation)
    const { result } = await tracedCall(trace, "lifecycle.commit", { operation_id, mutations: mutations.length }, () =>
      lifecycle.commit({ operation_id, actor, causes, mutations }, context),
    )
    if (result.status === MutationStatus.Committed) return outcomeOf(result.commit, changes)
    // Nothing is rebased onto a record that the decision never saw. Later maintenance looks at it anew.
    if (result.status === MutationStatus.Conflict) return unwritten(MaintenanceResult.Skipped, "A record changed while it was checked, so nothing was written.")
    const code = result.status === MutationStatus.Unavailable ? OperationErrorCode.Unavailable : OperationErrorCode.InvalidInput
    throw new OperationError(code, `The write was not accepted: ${result.status}`)
  }

  async function outcomeOf({ operation_id, changes: written }: Commit, changes: Maintenance["changes"]): Promise<MaintenanceOutcome> {
    const reasons = changes.flatMap(({ mutation }) => (mutation.type === MutationType.Retire ? [mutation.reason] : []))
    return {
      result: (await isMerge(changes)) ? MaintenanceResult.Consolidated : MaintenanceResult.Retired,
      reason: [...new Set(reasons)].join(" "),
      operationId: operation_id,
      retired: written.flatMap(({ before, after }) => (before ? [after] : [])),
      created: written.flatMap(({ before, after }) => (before ? [] : [after])),
    }
  }

  // Read from the change itself, so that a later attempt reports the same. Only a merge retires several records into one
  // new one, or retires an inference in favour of an inference that was there.
  async function isMerge(changes: Maintenance["changes"]): Promise<boolean> {
    const replacements = changes.flatMap(({ mutation }) => (mutation.type === MutationType.Retire ? [mutation.replacement] : []))
    if (replacements.length < changes.length) return replacements.length > 1
    const successor = replacements[0]
    if (!successor || !("ref" in successor)) return false
    const found = await read.get(successor.ref)
    return found.status === ReadStatus.Ok && found.value.belief.kind === BeliefKind.Inferred
  }

  return {
    async maintain({ recorded, ...check }, context) {
      if (context.actor.kind !== ActorKind.Dream) throw new OperationError(OperationErrorCode.Forbidden, `${context.actor.kind} cannot maintain Beliefs`)
      if (recorded) return submit(recorded, context)
      const decision = await decide(check, context)
      context.signal.throwIfAborted()
      if (typeof decision === "string") return unwritten(MaintenanceResult.Unchanged, decision)
      await context.trace.record({ name: TraceEventName.MaintenanceRecorded, data: decision })
      return submit(decision, context)
    },
  }
}

// `shown` is everything beside the target that the model gets to see.
type Collected = { evidence: Evidence; fragmentsOf: FragmentsOf; shown: Key[] }

// Opens the target, what it rests on, and the best current matches of two searches with their source passages. A string
// says why there is nothing to ask a model.
async function collect(reads: TracedCognitiveRead, target: MaintenanceTarget["target"]): Promise<Collected | string> {
  const evidence = createEvidence(reads, [target], { isDated: true })
  const fragments = new Map<Key, Key[]>()
  const shown = new Set<Key>()
  const open = (key: Key) => evidence.open(key, [TARGET])

  async function openSources(key: Key): Promise<void> {
    const found: Key[] = []
    for (const ref of evidence.beliefOf(key)!.basis.source_refs.slice(0, FRAGMENTS)) {
      const fragment = await evidence.openCitation(ref, [TARGET])
      if (fragment) found.push(fragment)
    }
    fragments.set(key, found)
    for (const fragment of found) shown.add(fragment)
  }
  // A premise that was withdrawn is shown with the reason and with what replaced it.
  async function openPremise(premise: Key): Promise<void> {
    if (await open(premise)) shown.add(premise)
    if (evidence.isCurrent(premise)) return
    const head = evidence.headOf(premise)
    if (!head || !(await open(evidence.keyOf(head)))) return
    shown.add(evidence.keyOf(head))
    const successor = evidence.beliefOf(evidence.keyOf(head))!.replaced_by
    if (successor && (await open(evidence.keyOf(successor)))) shown.add(evidence.keyOf(successor))
  }
  // The best hits of both searches first.
  async function search({ claim, subject, aspect }: Belief): Promise<Key[]> {
    const found: Key[][] = []
    for (const text of [claim, `${subject}. ${aspect}`]) {
      const { result } = await reads.search({ text, limit: HITS })
      // An index that cannot answer has no hits, and that is not the same as finding nothing.
      if (!isAnswered(result)) throw new OperationError(OperationErrorCode.Unavailable, "The search could not be answered")
      found.push(result.hits.map(hit => evidence.retrieve(hit, [TARGET])))
    }
    return Array.from({ length: HITS }, (_, rank) => found.flatMap(keys => keys[rank] ?? [])).flat()
  }

  if (!(await open(TARGET))) throw new OperationError(OperationErrorCode.InvalidInput, "The target does not exist")
  if (!evidence.isCurrent(TARGET)) return "It is no longer Active."
  const own = evidence.beliefOf(TARGET)!
  await openSources(TARGET)
  for (const ref of own.basis.premise_refs) await openPremise(evidence.keyOf(ref))
  const candidates: Key[] = []
  for (const key of new Set(await search(own))) {
    if (key === TARGET || !(await open(key)) || !evidence.isCurrent(key)) continue
    if (!isOfSameCapture(own, evidence.beliefOf(key)!)) candidates.push(key)
  }
  // Only a record of the same kind can replace or be replaced by a factual one, so those come first.
  const isPeer = (key: Key) => own.kind !== BeliefKind.Inferred && evidence.beliefOf(key)!.kind === own.kind
  const related = [...candidates.filter(isPeer), ...candidates.filter(key => !isPeer(key))].slice(0, RECORDS)
  for (const key of related) {
    shown.add(key)
    await openSources(key)
  }
  if (related.length === 0 && !hasLostPremise(evidence, own)) return "Nothing else is recorded that it could be compared with."
  return { evidence, fragmentsOf: key => fragments.get(key) ?? [], shown: [...shown] }
}

// Two records of one capture describe the same moment, so neither replaced the other.
const isOfSameCapture = (a: Belief, b: Belief): boolean =>
  a.kind !== BeliefKind.Inferred &&
  b.kind !== BeliefKind.Inferred &&
  a.basis.source_refs.some(({ source_id }) => b.basis.source_refs.some(ref => ref.source_id === source_id))

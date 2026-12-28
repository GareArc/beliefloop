import {
  type ActorRef,
  type Belief,
  BeliefKind,
  BeliefRef,
  BeliefState,
  type CanonicalReader,
  type Commit,
  type CommitFeed,
  findForbiddenWrite,
  Id,
  type LifecycleManager,
  type Mutation,
  MutationBatch,
  type MutationRejection,
  type MutationResult,
  MutationStatus,
  MutationType,
  OperationError,
  OperationErrorCode,
  type PreparedSource,
  ReadStatus,
  refOf,
  SourceRef,
} from "@beliefloop/contracts"
import type { BeliefStore, CommitLog, SourceStore, UnitOfWork, WriteTransaction } from "./ports"
import { receive, type ReceivedCapture, type ReceivedRequest } from "./request"
import { locate } from "./source-lines"

export type CognitiveCorePorts = {
  beliefs: BeliefStore
  sources: SourceStore
  log: CommitLog
  unitOfWork: UnitOfWork
  now?: () => Date
  createBeliefId?: () => Id
}

type Rejected<S extends MutationStatus> = Extract<MutationRejection, { status: S }>
type Issue = Rejected<typeof MutationStatus.Invalid>["issues"][number]
type Path = Issue["path"]

const NOT_FOUND = { status: ReadStatus.NotFound } as const

// The store could not answer. Every other failure is a defect and rejects, because no retry would cure it.
const UNANSWERED: ReadonlySet<OperationErrorCode> = new Set([OperationErrorCode.Unavailable, OperationErrorCode.Timeout])

export function createCognitiveCore({
  beliefs,
  sources,
  log,
  unitOfWork,
  now = () => new Date(),
  createBeliefId = () => `B-${crypto.randomUUID()}`,
}: CognitiveCorePorts): LifecycleManager & CanonicalReader & CommitFeed {
  return {
    async commit(input, context) {
      const parsed = MutationBatch.safeParse(input)
      if (!parsed.success) return invalid(parsed.error.issues.map(toIssue))
      if (!isSameActor(parsed.data.actor, context.actor)) return forbidden("batch actor is not the caller")
      const request = await receive(parsed.data)
      const newIds = request.batch.mutations.map(createBeliefId)
      try {
        return await unitOfWork.write(transaction => decide(transaction, request, newIds, now))
      } catch (error) {
        if (!(error instanceof OperationError && UNANSWERED.has(error.code))) throw error
        return { status: MutationStatus.Unavailable, reason: error.message }
      }
    },

    // A reference that no record can have is not found. It never reaches the store, which would reject it.
    async findCommit(operationId) {
      return Id.safeParse(operationId).success ? log.findCommit(operationId) : NOT_FOUND
    },
    async get(ref) {
      const { data } = BeliefRef.strip().safeParse(ref)
      return data ? beliefs.get(data) : NOT_FOUND
    },
    async readSource(ref, { maxBytes } = {}) {
      if (maxBytes !== undefined && !(Number.isSafeInteger(maxBytes) && maxBytes >= 0)) {
        throw new OperationError(OperationErrorCode.InvalidInput, "maxBytes must be a whole number of bytes")
      }
      const { data } = SourceRef.strip().safeParse(ref)
      const capture = data ? await sources.findCapture(data.source_id) : NOT_FOUND
      if (!data || capture.status === ReadStatus.NotFound) return NOT_FOUND
      const located = locate(capture.value, data)
      if (!located) return NOT_FOUND
      const bytes = located.slice(0, maxBytes)
      const complete = bytes.length === located.length
      return { status: ReadStatus.Ok, value: { ref: data, source: capture.value.source, bytes, complete } }
    },

    read: page => log.read(page),
    snapshot: () => log.snapshot(),
  }
}

// Runs while no other writer can. The operation is looked up before anything else is judged: a late retry succeeds
// although its target is retired by then, and a changed payload is a mismatch whatever else is wrong with it.
async function decide(
  transaction: WriteTransaction,
  request: ReceivedRequest,
  newIds: Id[],
  now: () => Date,
): Promise<MutationResult> {
  const { batch, captures, fingerprint } = request
  const { operation_id, actor, causes, mutations } = batch
  const recorded = await transaction.log.findOperation(operation_id)
  if (recorded.status === ReadStatus.Ok) {
    return recorded.value.requestFingerprint === fingerprint
      ? { status: MutationStatus.Committed, commit: recorded.value.commit }
      : { status: MutationStatus.IdempotencyMismatch, operation_id }
  }

  const problem = findForbiddenWrite(batch)
  if (problem) return forbidden(problem)
  const captureIssues = await findCaptureIssues(transaction, captures)
  if (captureIssues.length > 0) return invalid(captureIssues)
  const { issues, retired, targets } = await readTargets(transaction, mutations)
  if (issues.length > 0) return invalid(issues)
  if (retired.length > 0) return { status: MutationStatus.Conflict, retired }
  const basisIssues = await findBasisIssues(transaction, mutations, captures)
  if (basisIssues.length > 0) return invalid(basisIssues)

  const at = now().toISOString()
  const watermark = transaction.nextWatermark
  const beliefs = mutations.map((mutation, index): Belief => {
    if (mutation.type === MutationType.Create) {
      return { id: newIds[index]!, ...mutation.draft, state: BeliefState.Active, created_at: at, created_watermark: watermark }
    }
    const { reason, replacement } = mutation
    const replaced_by = replacement && ("ref" in replacement ? replacement.ref : { belief_id: newIds[replacement.mutationIndex]! })
    return { ...targets[index]!, state: BeliefState.Retired, retirement: { at, watermark, reason, ...(replaced_by && { replaced_by }) } }
  })
  const changes = mutations.map(({ type }, index) => ({ type, belief: refOf(beliefs[index]!) }))
  const commit: Commit = { operation_id, watermark, actor, causes, changes }
  await transaction.sources.add(captures)
  await transaction.log.append({ commit, beliefs, requestFingerprint: fingerprint })
  return { status: MutationStatus.Committed, commit }
}

async function findCaptureIssues({ sources }: WriteTransaction, captures: ReceivedCapture[]): Promise<Issue[]> {
  const issues: Issue[] = []
  for (const [index, { source, digest }] of captures.entries()) {
    const path = ["sources", index, "source"]
    if (digest !== source.content_hash) issues.push({ path: [...path, "content_hash"], message: "does not match the bytes" })
    const stored = await sources.findSource(source.id)
    if (stored.status === ReadStatus.Ok) issues.push({ path: [...path, "id"], message: "names a capture that already exists" })
  }
  return issues
}

// `targets[i]` is the Belief that `mutations[i]` retires. Retirement is final and the first one wins, so a target or a
// replacement that somebody else retired meanwhile is a conflict: the producer decided on something that is over.
async function readTargets({ beliefs }: WriteTransaction, mutations: Mutation[]) {
  const issues: Issue[] = []
  const retired = new Map<Id, BeliefRef>()
  const targets: (Belief | undefined)[] = []
  const read = async (ref: BeliefRef, path: Path): Promise<Belief | null> => {
    const found = await beliefs.get(ref)
    if (found.status === ReadStatus.NotFound) {
      issues.push({ path, message: "does not exist" })
      return null
    }
    if (found.value.state === BeliefState.Retired) retired.set(ref.belief_id, ref)
    return found.value
  }
  for (const [index, mutation] of mutations.entries()) {
    if (mutation.type === MutationType.Create) continue
    const { target, replacement } = mutation
    const belief = await read(target, ["mutations", index, "target"])
    if (!belief) continue
    targets[index] = belief

    if (!replacement) continue
    const path = ["mutations", index, "replacement"]
    const creating = "ref" in replacement ? null : mutations[replacement.mutationIndex]
    const kind = "ref" in replacement ? (await read(replacement.ref, path))?.kind : creating?.type === MutationType.Create ? creating.draft.kind : undefined
    // An inference never takes the place of what was observed or stated.
    if (kind === BeliefKind.Inferred && belief.kind !== BeliefKind.Inferred) {
      issues.push({ path, message: `is inferred and cannot replace ${belief.kind} evidence` })
    }
  }
  return { issues, retired: [...retired.values()], targets }
}

// Premises must exist, but can be retired: what was concluded from them was. They cannot form a cycle, because they existed before this write.
async function findBasisIssues(
  { beliefs, sources }: WriteTransaction,
  mutations: Mutation[],
  captures: PreparedSource[],
): Promise<Issue[]> {
  const known = new Map(captures.map(capture => [capture.source.id, capture]))
  const findSourceProblem = async (ref: SourceRef): Promise<string | null> => {
    if (!known.has(ref.source_id)) {
      // The bytes are needed only to check lines.
      if (ref.locator === undefined) {
        return (await sources.findSource(ref.source_id)).status === ReadStatus.Ok ? null : "does not exist"
      }
      const stored = await sources.findCapture(ref.source_id)
      if (stored.status === ReadStatus.NotFound) return "does not exist"
      known.set(ref.source_id, stored.value)
    }
    return locate(known.get(ref.source_id)!, ref) ? null : "names lines that the capture does not have"
  }

  const issues: Issue[] = []
  for (const [index, mutation] of mutations.entries()) {
    if (mutation.type !== MutationType.Create) continue
    const { source_refs, premise_refs } = mutation.draft.basis
    const path: Path = ["mutations", index, "draft", "basis"]
    for (const [position, ref] of source_refs.entries()) {
      const message = await findSourceProblem(ref)
      if (message) issues.push({ path: [...path, "source_refs", position], message })
    }
    for (const [position, ref] of premise_refs.entries()) {
      const premise = await beliefs.get(ref)
      if (premise.status === ReadStatus.NotFound) {
        issues.push({ path: [...path, "premise_refs", position], message: "does not exist" })
      }
    }
  }
  return issues
}

const isSameActor = (claimed: ActorRef, trusted: ActorRef) => claimed.kind === trusted.kind && claimed.id === trusted.id

const toIssue = ({ path, message }: { path: PropertyKey[]; message: string }): Issue => ({
  path: path.map(key => (typeof key === "number" ? key : String(key))),
  message,
})

const invalid = (issues: Issue[]): MutationResult => ({ status: MutationStatus.Invalid, issues })
const forbidden = (reason: string): MutationResult => ({ status: MutationStatus.Forbidden, reason })

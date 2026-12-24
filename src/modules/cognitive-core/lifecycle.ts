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
  SourceRef,
  type Timestamp,
} from "../../../contracts"
import type { BeliefStore, CommitLog, SourceStore, UnitOfWork, WriteTransaction } from "./ports"
import { isRecorded, receive, type ReceivedCapture, type ReceivedRequest } from "./request"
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
type Conflict = Rejected<typeof MutationStatus.Conflict>["conflicts"][number]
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
// although its target moved on, and a changed payload is a mismatch whatever else is wrong with it.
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
    return (await isRecorded(request, recorded.value))
      ? { status: MutationStatus.Committed, commit: recorded.value.commit }
      : { status: MutationStatus.IdempotencyMismatch, operation_id }
  }

  const problem = findForbiddenWrite(batch)
  if (problem) return forbidden(problem)
  const captureIssues = await findCaptureIssues(transaction, captures)
  if (captureIssues.length > 0) return invalid(captureIssues)
  const { issues, conflicts, targets } = await readTargets(transaction, mutations)
  if (issues.length > 0) return invalid(issues)
  if (conflicts.length > 0) return { status: MutationStatus.Conflict, conflicts }
  const basisIssues = await findBasisIssues(transaction, mutations, captures)
  if (basisIssues.length > 0) return invalid(basisIssues)

  const recordedAt = now().toISOString()
  const revisions = mutations.map((mutation, index) => toRevision(mutation, targets[index], newIds, index, recordedAt))
  const commit: Commit = {
    operation_id,
    watermark: transaction.nextWatermark,
    actor,
    causes,
    changes: mutations.map((mutation, index) => ({
      before: mutation.type === MutationType.Create ? null : mutation.target,
      after: { belief_id: revisions[index]!.id, revision: revisions[index]!.revision },
    })),
  }
  await transaction.sources.add(captures)
  await transaction.log.append({ commit, revisions, requestFingerprint: fingerprint })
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

// `targets[i]` is the current revision that `mutations[i]` retires. A replacement by reference has to be current too: a
// conflict on it is one for the producer, who chose it from a head that has moved.
async function readTargets({ beliefs }: WriteTransaction, mutations: Mutation[]) {
  const issues: Issue[] = []
  const conflicts: Conflict[] = []
  const targets: (Belief | undefined)[] = []
  for (const [index, mutation] of mutations.entries()) {
    if (mutation.type === MutationType.Create) continue
    const { target, replacement } = mutation
    const found = await beliefs.get(target)
    if (found.status === ReadStatus.NotFound) {
      issues.push({ path: ["mutations", index, "target"], message: "does not exist" })
      continue
    }
    const { belief, head } = found.value
    targets[index] = belief
    if (head.revision !== target.revision) conflicts.push({ target, head })
    else if (belief.state === BeliefState.Retired) {
      issues.push({ path: ["mutations", index, "target"], message: "is already retired" })
    }

    if (!replacement) continue
    const path = ["mutations", index, "replacement"]
    let kind: BeliefKind
    if ("ref" in replacement) {
      const replacing = await beliefs.get(replacement.ref)
      if (replacing.status === ReadStatus.NotFound) {
        issues.push({ path, message: "does not exist" })
        continue
      }
      const { belief: current, head: currentHead } = replacing.value
      if (currentHead.revision !== current.revision) conflicts.push({ target: replacement.ref, head: currentHead })
      else if (current.state === BeliefState.Retired) issues.push({ path, message: "is retired" })
      kind = current.kind
    } else {
      const creating = mutations[replacement.mutationIndex]
      if (creating?.type !== MutationType.Create) continue
      kind = creating.draft.kind
    }
    // An inference never takes the place of what was observed or stated.
    if (kind === BeliefKind.Inferred && belief.kind !== BeliefKind.Inferred) {
      issues.push({ path, message: `is inferred and cannot replace ${belief.kind} evidence` })
    }
  }
  return { issues, conflicts, targets }
}

// Premises must exist, but need not be current. They cannot form a cycle, because they existed before this write.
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

// `newIds[i]` is the ID of what `mutations[i]` creates. A retirement takes over the content exactly as it was.
function toRevision(mutation: Mutation, target: Belief | undefined, newIds: Id[], index: number, recorded_at: Timestamp): Belief {
  if (mutation.type === MutationType.Create) return { id: newIds[index]!, revision: 1, ...mutation.draft, recorded_at }
  const { reason: retirement_reason, replacement } = mutation
  const replaced_by =
    replacement && ("ref" in replacement ? replacement.ref : { belief_id: newIds[replacement.mutationIndex]!, revision: 1 })
  return {
    ...target!,
    revision: target!.revision + 1,
    state: BeliefState.Retired,
    retirement_reason,
    ...(replaced_by && { replaced_by }),
    recorded_at,
  }
}

const isSameActor = (claimed: ActorRef, trusted: ActorRef) => claimed.kind === trusted.kind && claimed.id === trusted.id

const toIssue = ({ path, message }: { path: PropertyKey[]; message: string }): Issue => ({
  path: path.map(key => (typeof key === "number" ? key : String(key))),
  message,
})

const invalid = (issues: Issue[]): MutationResult => ({ status: MutationStatus.Invalid, issues })
const forbidden = (reason: string): MutationResult => ({ status: MutationStatus.Forbidden, reason })

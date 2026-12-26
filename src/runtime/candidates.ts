import {
  beliefKey,
  type BeliefRef,
  type Candidate,
  type Commit,
  evidenceOf,
  type Id,
  type JudgmentRecord,
  outputsOf,
  OutputType,
  reviewTarget,
  type ValueOf,
} from "../../contracts"

// Where a recorded question stands before anybody may see it. The four last ones are final.
export const CandidateState = {
  // Its quiet window runs.
  Waiting: "waiting",
  // A review task holds it.
  Reviewing: "reviewing",
  Published: "published",
  Suppressed: "suppressed",
  // Something it rests on is no longer Active. Its evidence is frozen, so it can never be published.
  Outdated: "outdated",
  // Nobody could settle it: too many rechecks, or a review that failed for good.
  Unresolved: "unresolved",
} as const
export type CandidateState = ValueOf<typeof CandidateState>

export type CandidatePolicy = {
  // How long a candidate waits before each of its reviews. Evidence that contradicts it often arrives in this time.
  quietMs: number
  // How many reviews one candidate may start.
  reviews: number
}

// `round` counts its reviews, the present one included. `reason` says why it ended without a Ticket.
export type StoredCandidate = {
  candidate: Candidate
  // The premises of its evidence and its target: what must be Active for it to be published.
  dependencies: BeliefRef[]
  state: CandidateState
  round: number
  quietUntil: Date
  ticketId: Id | null
  reason: string | null
}
export type NewCandidate = Pick<StoredCandidate, "candidate" | "dependencies" | "state" | "quietUntil" | "reason">

// The review of one candidate that a task carries out.
export type ReviewRound = { candidate: Candidate; round: number }

export type CandidateOutcome =
  | { state: typeof CandidateState.Published; ticketId: Id }
  | { state: typeof CandidateState.Suppressed | typeof CandidateState.Outdated | typeof CandidateState.Unresolved; reason: string }
  // Another review, after another quiet window.
  | { state: typeof CandidateState.Waiting; quietUntil: Date; reason: string }

// Of these candidates, in the order in which they are due, the ones whose review may start while the reviews of the
// candidates with the dependencies `busy` run. Two that share a dependency may ask the same, so the later one waits until
// the earlier one has its outcome. It then meets either an open Ticket or nothing, never another undecided question: no
// two can suppress each other, and none is dropped for one that is never published. One that waits holds its place, so a
// later one cannot overtake it again and again.
export function independentOf<T extends Pick<StoredCandidate, "dependencies">>(due: T[], busy: BeliefRef[]): T[] {
  const taken = new Set(busy.map(beliefKey))
  return due.filter(({ dependencies }) => {
    const keys = dependencies.map(beliefKey)
    const isFree = !keys.some(key => taken.has(key))
    for (const key of keys) taken.add(key)
    return isFree
  })
}

export interface CandidateStore {
  // Stores what is not stored yet. The operation and the position of the question are the key, so a repetition changes
  // nothing.
  stage(candidates: NewCandidate[]): Promise<void>
  find(candidate: Candidate): Promise<StoredCandidate | null>
  // Ends one round. False, with nothing changed, if the candidate is no longer in it.
  conclude(review: ReviewRound, outcome: CandidateOutcome): Promise<boolean>
}

// Tells the runs of a review from all others in Trace. What members see leaves them out.
export const REVIEW_TASK_PREFIX = "review-"
// Each task of a later round has an ID of its own, so that it gets a budget and a decision of its own.
export const reviewTaskId = ({ candidate: { operationId, output }, round }: ReviewRound): Id =>
  `${REVIEW_TASK_PREFIX}${operationId}-${output.resultIndex}-${output.outputIndex}-${round}`

const UNCLASSIFIED = "The question has no classification, because an earlier version recorded it"

// One private candidate per recorded question.
export function candidatesOf(record: JudgmentRecord, commit: Commit | null, quietUntil: Date): NewCandidate[] {
  return outputsOf(record, OutputType.Review).map(({ position, output }) => {
    const refs = [...evidenceOf(record, position).basis.premise_refs, reviewTarget(record, position, commit)]
    return {
      candidate: { operationId: record.operationId, output: position },
      dependencies: [...new Map(refs.map(ref => [beliefKey(ref), ref])).values()],
      quietUntil,
      ...(output.classification
        ? { state: CandidateState.Waiting, reason: null }
        : { state: CandidateState.Unresolved, reason: UNCLASSIFIED }),
    }
  })
}

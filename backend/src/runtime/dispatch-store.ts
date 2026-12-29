import type { BeliefRef, CognitiveWorkUnit, Id, OperationFailure, ValueOf, Watermark } from "@beliefloop/contracts"
import type { TraceStore } from "../modules/trace"
import type { BatchPolicy, ExplorationPolicy, InvestigatingRole, NewSeed, SeedAllowance } from "./batches"
import type { CallAdmission } from "./budget"
import type { ReviewRound } from "./candidates"

// One Work Unit to investigate in one role. `taskId` is the operation ID of its judgment and of its commit.
export type InvestigationTask = { taskId: Id; role: InvestigatingRole; unit: CognitiveWorkUnit; causes: Id[] }
// What a row holds. With `review` it is the final review of a candidate, and its unit has no Seeds.
export type DispatchTask = InvestigationTask & { review: ReviewRound | null }

export const DispatchState = { Pending: "pending", Completed: "completed", Failed: "failed" } as const
export type DispatchState = ValueOf<typeof DispatchState>

// `attempts` includes this one. `failure` is how the last attempt failed, or null if none did or if it just stopped.
export type ClaimedTask = DispatchTask & { claim: Id; attempts: number; failure: OperationFailure | null }

// Ends a claim. A pending task can be claimed again at `claimableAt`.
export type Settlement =
  | { state: typeof DispatchState.Completed }
  | { state: typeof DispatchState.Failed; failure: OperationFailure }
  | { state: typeof DispatchState.Pending; claimableAt: Date; failure: OperationFailure | null; countsAttempt: boolean }

// The attempt that may spend the model calls of a task and decide it. `claim` is null for a task without a row, which a
// person started. Such an attempt loses the task once Runtime stores it.
export type TaskOwner = { taskId: Id; claim: Id | null }

export const TakeStatus = { Taken: "taken", Busy: "busy", Unmanaged: "unmanaged" } as const
// `claimableAt` is the time that the task had before.
export type TakenTask = { status: typeof TakeStatus.Taken; task: ClaimedTask; claimableAt: Date }
export type Taken =
  | TakenTask
  | { status: typeof TakeStatus.Busy }
  | { status: typeof TakeStatus.Unmanaged }

// What the commits from `from` to `to` mean for the schedule. Each Seed waits once for each of `roles`.
export type CursorMove = { from: Watermark; to: Watermark; seeds: NewSeed[]; roles: InvestigatingRole[]; retired: BeliefRef[] }

export type StartOptions = { now: Date; roles: InvestigatingRole[]; batch: BatchPolicy; allowance: SeedAllowance }
// `held` says that the allowance keeps Seeds from starting.
export type StartedBatch = { tasks: number; seeds: number; held: boolean }

export interface DispatchStore {
  // The last commit that was consumed.
  cursor(): Promise<Watermark>
  // Moves the cursor, lets the Seeds wait, drops those that wait for a `retired` Belief and closes the waiting candidates
  // that rest on one: all or nothing. False, with nothing changed, if the cursor is no longer at `from`.
  advance(move: CursorMove): Promise<boolean>
  // Starts one batch of waiting Seeds, new evidence first. The tasks and what they take from the allowance are stored
  // together, so neither a crash nor a second process can lose it or count it twice.
  start(options: StartOptions & { flushNow: boolean }): Promise<StartedBatch>
  // Starts some of `beliefs` again without new input: those whose last start is the longest ago, and of those the first
  // ones. Nothing while Seeds wait, while the allowance is used up, or if the last exploration was less than `everyMs` ago.
  explore(beliefs: BeliefRef[], options: StartOptions & { exploration: ExplorationPolicy }): Promise<StartedBatch>
  // When Seeds were last explored, or first started if none ever were. Null if none was started at all.
  lastExploration(): Promise<Date | null>
  // Stores one review task for each candidate whose quiet window has ended. Returns their number.
  startReviews(now: Date): Promise<number>
  // What still waits for its allowance or for the end of its quiet window.
  countWaiting(): Promise<{ seeds: number; candidates: number }>
  // Claims one pending task until `leaseEnd`, also one whose earlier claim ran out, and none of the roles `except`. Null if
  // none can be claimed.
  claim(options: { now: Date; leaseEnd: Date; except?: InvestigatingRole[] }): Promise<ClaimedTask | null>
  // False, with nothing changed, if `claim` no longer owns the task. A review that failed ends its candidate too.
  settle(owner: Pick<ClaimedTask, "taskId" | "claim">, settlement: Settlement): Promise<boolean>
  countPending(except?: InvestigatingRole[]): Promise<number>
  // Claims the task `taskId` for a person until `leaseEnd`, in any state. Busy while the lease of another claim runs.
  take(taskId: Id, times: { now: Date; leaseEnd: Date }): Promise<Taken>
  // Ends a claim of `take`, and completes the task if `completed`. Otherwise the task is as it was before, and a retry
  // still waits until `claimableAt`.
  giveBack(owner: Pick<ClaimedTask, "taskId" | "claim">, outcome: { completed: boolean; claimableAt: Date }): Promise<boolean>
  // Trace as one attempt sees it. A judgment, a disposition and an event that needs `admission` are refused once `owner`
  // lost the task, and so is a second disposition or a second change of Dream.
  // An event that needs it is stored only if the admission agrees, and nothing else is admitted to the task in between.
  tracesOf(owner: TaskOwner, admission: CallAdmission): TraceStore
}

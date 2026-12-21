import type { CognitiveWorkUnit, Id, OperationFailure, ValueOf, Watermark } from "../../contracts"
import type { TraceStore } from "../modules/trace"
import type { CallAdmission } from "./budget"

// One Work Unit to investigate. `taskId` is the operation ID of its judgment and of its commit.
export type InvestigationTask = { taskId: Id; unit: CognitiveWorkUnit; causes: Id[] }

export const DispatchState = { Pending: "pending", Completed: "completed", Failed: "failed" } as const
export type DispatchState = ValueOf<typeof DispatchState>

// `attempts` includes this one. `failure` is how the last attempt failed, or null if none did or if it just stopped.
export type ClaimedTask = InvestigationTask & { claim: Id; attempts: number; failure: OperationFailure | null }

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

export type CursorMove = { from: Watermark; to: Watermark; tasks: InvestigationTask[]; now: Date }

export interface DispatchStore {
  // The last commit that was consumed.
  cursor(): Promise<Watermark>
  // Moves the cursor and stores the tasks, both or neither. False, with nothing changed, if it is no longer at `from`.
  advance(move: CursorMove): Promise<boolean>
  // Claims one pending task until `leaseEnd`, also one whose earlier claim ran out. Null if none can be claimed.
  claim(times: { now: Date; leaseEnd: Date }): Promise<ClaimedTask | null>
  // False, with nothing changed, if `claim` no longer owns the task.
  settle(owner: Pick<ClaimedTask, "taskId" | "claim">, settlement: Settlement): Promise<boolean>
  countPending(): Promise<number>
  // Claims the task `taskId` for a person until `leaseEnd`, in any state. Busy while the lease of another claim runs.
  take(taskId: Id, times: { now: Date; leaseEnd: Date }): Promise<Taken>
  // Ends a claim of `take`, and completes the task if `completed`. Otherwise the task is as it was before, and a retry
  // still waits until `claimableAt`.
  giveBack(owner: Pick<ClaimedTask, "taskId" | "claim">, outcome: { completed: boolean; claimableAt: Date }): Promise<boolean>
  // Trace as one attempt sees it. A judgment, and an event that needs `admission`, is refused once `owner` lost the task.
  // Such an event is stored only if the admission agrees, and nothing else is admitted to the task in between.
  tracesOf(owner: TaskOwner, admission: CallAdmission): TraceStore
}

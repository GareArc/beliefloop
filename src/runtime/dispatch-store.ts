import type { CognitiveWorkUnit, Id, OperationFailure, ValueOf, Watermark } from "../../contracts"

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
}

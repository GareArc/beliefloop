import {
  type RunActor,
  type ExecutionContext,
  type Id,
  type InvocationContext,
  OperationError,
  OperationErrorCode,
  type RunAllowance,
  type RunBudget,
  type Runner,
  RunStatus,
  TraceEventName,
  type TraceRecorder,
} from "@beliefloop/contracts"
import type { RecordedRun } from "../modules/trace"
import { type Clock, within } from "../shared/clock"
import type { Log } from "../shared/log"
import { framesOf, toFailure, toOperationError } from "./failure"

export type RunnerPorts = {
  clock: Clock
  log: Log
  recorderOf(run: RecordedRun): TraceRecorder
  // How long an operation may go on after its signal aborted, and how long recording the end may take.
  graceMs: number
}

export interface StoppableRunner extends Runner {
  // An abort of `stop` cancels the attempt. Nothing is recorded if it aborted before the attempt began.
  run<T, A extends RunActor>(
    invocation: InvocationContext<A>,
    operation: (context: ExecutionContext<A>) => Promise<T>,
    stop?: AbortSignal,
  ): Promise<T>
}

// An attempt settles at most two grace periods after its deadline or after `stop`, whatever the operation does. An
// operation that ignores its signal is abandoned. It keeps running, but its run is closed: it can record nothing and
// start no model call. What it still commits is harmless, because the next attempt uses the same operation ID.
export function createRunner({ clock, log, recorderOf, graceMs }: RunnerPorts): StoppableRunner {
  async function recordEnd(recorder: TraceRecorder, runId: Id, error: OperationError | null): Promise<void> {
    const failure = error && toFailure(error)
    const status = statusOf(error)
    const written = recorder.record({ name: TraceEventName.RunEnded, data: { status, failure } })
    const late = new OperationError(OperationErrorCode.Timeout, "The end of the run was not recorded in time")
    // The operation is over, and a missing record cannot undo what it wrote. The run then shows no end.
    await within(clock, graceMs, written, late).catch((lost: unknown) => {
      log("run_end_not_recorded", { runId, status, code: toOperationError(lost).code })
    })
  }

  return {
    async run(invocation, operation, stop) {
      if (stop?.aborted) throw cancelled()
      const { taskId, causes, actor, budget } = invocation
      const runId = crypto.randomUUID()
      const recorder = recorderOf({ runId, taskId, actor })
      const abort = new AbortController()
      const { signal } = abort
      const cancel = () => abort.abort(cancelled())
      stop?.addEventListener("abort", cancel, { once: true })
      const callOffDeadline = clock.after(budget.timeoutMs, () => {
        abort.abort(new OperationError(OperationErrorCode.Timeout, `The run passed its deadline of ${budget.timeoutMs} ms`))
      })

      const run = { open: true, started: false }
      const attempt = async () => {
        await recorder.record({ name: TraceEventName.RunStarted, data: { invocation: { taskId, causes, actor, budget } } })
        run.started = true
        signal.throwIfAborted()
        return operation({
          taskId,
          causes,
          actor,
          budget,
          runId,
          signal,
          trace: whileOpen(recorder, run),
          allowance: createAllowance(budget, run),
        })
      }

      let failure: OperationError | null = null
      try {
        return await untilAbandoned(clock, graceMs, attempt(), signal)
      } catch (error) {
        const expected = error instanceof OperationError
        if (!expected && !signal.aborted) log("unexpected_error", { runId, taskId, at: framesOf(error) })
        failure = !expected && signal.aborted ? (signal.reason as OperationError) : toOperationError(error)
        throw failure
      } finally {
        run.open = false
        callOffDeadline()
        stop?.removeEventListener("abort", cancel)
        if (run.started) await recordEnd(recorder, runId, failure)
      }
    },
  }
}

const cancelled = () => new OperationError(OperationErrorCode.Cancelled, "The run was cancelled")

function statusOf(error: OperationError | null): RunStatus {
  if (!error) return RunStatus.Completed
  // A pause of paid calls ends a run from outside, like a stop.
  const isCutOff = error.code === OperationErrorCode.Cancelled || error.code === OperationErrorCode.Paused
  return isCutOff ? RunStatus.Cancelled : RunStatus.Failed
}

type RunState = { readonly open: boolean }

// The trace that the operation gets. The Runner alone starts and ends a run, so the operation can neither record a second
// invocation, with another budget or other causes, nor end its run early.
function whileOpen(recorder: TraceRecorder, run: RunState): TraceRecorder {
  const check = () => {
    if (!run.open) throw new OperationError(OperationErrorCode.Cancelled, "This run has ended")
  }
  return {
    async record(event) {
      check()
      if (event.name === TraceEventName.RunStarted || event.name === TraceEventName.RunEnded) {
        throw new OperationError(OperationErrorCode.Forbidden, `Only the Runner records ${event.name}`)
      }
      return recorder.record(event)
    },
    async recordJudgment(unit, judgment) {
      check()
      return recorder.recordJudgment(unit, judgment)
    },
  }
}

function createAllowance({ maxTokens, maxModelCalls }: RunBudget, run: RunState): RunAllowance {
  let tokens = maxTokens
  let modelCalls = maxModelCalls
  return {
    remaining: () => ({ tokens, modelCalls }),
    startCall() {
      if (!run.open || tokens === 0 || modelCalls === 0) return false
      modelCalls -= 1
      return true
    },
    recordUsage(usage) {
      if (usage) tokens = Math.max(0, tokens - usage.totalTokens)
    },
  }
}

// Settles like `work`, or rejects with the reason of the abort once the grace period after it has passed.
function untilAbandoned<T>(clock: Clock, graceMs: number, work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    let callOff = () => {}
    const abandon = () => {
      callOff = clock.after(graceMs, () => reject(signal.reason))
    }
    signal.addEventListener("abort", abandon, { once: true })
    work.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", abandon)
      callOff()
    })
  })
}

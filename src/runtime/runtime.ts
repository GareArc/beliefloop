import { type CommitFeed, type CommitFeedEntry, OperationError, OperationErrorCode, type OperationFailure } from "../../contracts"
import { type Clock, pause, within } from "../shared/clock"
import type { Log } from "../shared/log"
import { ModelConfigurationError } from "../shared/model-configuration"
import { type BatchPolicy, holdsSeeds, isFull, planMove } from "./batches"
import { type ClaimedTask, DispatchState, type DispatchStore, type Settlement } from "./dispatch-store"
import { toFailure, toOperationError } from "./failure"
import type { Investigation } from "./investigation"
import { createPeriodicTrigger } from "./periodic"

const FEED_PAGE = 100

export type RuntimePolicy = {
  batch: BatchPolicy
  concurrentRuns: number
  // Attempts that may infer. One more can finish a recorded decision.
  attempts: number
  retryDelayMs: number
  // Must outlast one whole attempt, or a second owner starts while the first still works.
  leaseMs: number
  pollMs: number
  stopMs: number
}

export type RuntimePorts = {
  feed: Pick<CommitFeed, "read">
  store: DispatchStore
  investigation: Investigation
  clock: Clock
  log: Log
  policy: RuntimePolicy
}

export type Drained = { completed: number; failed: number; pending: number; halted: boolean }

export type Runtime = {
  // Dispatches new outside evidence until `stop`.
  start(): void
  // Dispatches everything that waits now, without waiting for a batch to fill, and ends when no task is pending or when
  // claiming has halted. Rejects if the storage fails. No timer of `start` is involved.
  drain(): Promise<Drained>
  // Cancels the runs and gives their tasks back. Ends in bounded time, whatever a run does.
  stop(): Promise<void>
}

type Step = "flush" | "work"

export function createRuntime({ feed, store, investigation, clock, log, policy }: RuntimePorts): Runtime {
  const stopping = new AbortController()
  const workers = new Set<Promise<void>>()
  const ended = { completed: 0, failed: 0 }
  let halted = false
  const failing = new Set<Step>()

  const later = (ms: number) => new Date(clock.now().getTime() + ms)

  // Reads until a batch is full or the feed ends. The feed itself is the queue of waiting seeds, so nothing is kept in
  // memory between two polls.
  async function readWaiting(from: number): Promise<CommitFeedEntry[]> {
    const entries: CommitFeedEntry[] = []
    for (;;) {
      const after = entries.at(-1)?.commit.watermark ?? from
      const page = await feed.read({ after, limit: FEED_PAGE })
      entries.push(...page)
      if (page.length < FEED_PAGE || !holdsSeeds(entries) || isFull(entries, policy.batch)) return entries
    }
  }

  async function flush(flushNow: boolean): Promise<void> {
    while (!stopping.signal.aborted) {
      const from = await store.cursor()
      const entries = await readWaiting(from)
      const move = planMove({ entries, from, now: clock.now(), policy: policy.batch, flushNow })
      if (!move) return
      const moved = await store.advance(move)
      if (moved && move.tasks.length > 0) log("batch_flushed", { watermark: move.to, tasks: move.tasks.length })
    }
  }

  // One line when the storage starts to fail and one when every step works again, instead of one per poll.
  async function watchStorage(step: Step, run: () => Promise<void>): Promise<void> {
    try {
      await run()
      if (failing.delete(step) && failing.size === 0) log("dispatch_resumed")
    } catch (error) {
      if (failing.size === 0) log("dispatch_interrupted", { step, code: toOperationError(error).code })
      failing.add(step)
    }
  }

  function hire(): void {
    if (halted || stopping.signal.aborted || workers.size >= policy.concurrentRuns) return
    const worker = watchStorage("work", work).finally(() => workers.delete(worker))
    workers.add(worker)
  }

  async function work(): Promise<void> {
    while (!halted && !stopping.signal.aborted) {
      const task = await store.claim({ now: clock.now(), leaseEnd: later(policy.leaseMs) })
      if (!task) return
      // Where there was one task, there may be more.
      hire()
      const settlement = await attempt(task)
      await settle(task, settlement)
    }
  }

  async function attempt(task: ClaimedTask): Promise<Settlement> {
    const { taskId, attempts, failure: lastFailure } = task
    const surplus = attempts - policy.attempts
    // Even the closing attempt stopped without a word. Nothing is tried again, or a task that kills its process would do
    // so forever.
    if (surplus > 1) return { state: DispatchState.Failed, failure: toFailure(silentEnd()) }
    log("attempt_started", { taskId, attempt: attempts })
    try {
      await investigation(task, { stop: stopping.signal, closing: surplus === 1 ? { lastFailure } : undefined })
      return { state: DispatchState.Completed }
    } catch (error) {
      return settlementOf(toOperationError(error), task)
    }
  }

  function settlementOf(error: OperationError, { attempts, failure: lastFailure }: ClaimedTask): Settlement {
    const failure = toFailure(error)
    const { Pending, Failed } = DispatchState
    if (error.code === OperationErrorCode.Cancelled && stopping.signal.aborted) {
      return { state: Pending, claimableAt: clock.now(), failure: lastFailure, countsAttempt: false }
    }
    // The fault lies in the deployment, so every other task would fail in the same way. This process claims nothing more
    // until an operator corrects its configuration and restarts it. Evidence still comes in and waits as pending tasks.
    if (error.code === OperationErrorCode.Misconfigured) {
      if (!halted) log("dispatch_halted", diagnose(error, failure))
      halted = true
      return { state: Pending, claimableAt: clock.now(), failure, countsAttempt: false }
    }
    if (!failure.retryable || attempts > policy.attempts) return { state: Failed, failure }
    const claimableAt = later(policy.retryDelayMs * 2 ** (attempts - 1))
    return { state: Pending, claimableAt, failure, countsAttempt: true }
  }

  async function settle(task: ClaimedTask, settlement: Settlement): Promise<void> {
    const { taskId, attempts } = task
    const { state } = settlement
    const code = "failure" in settlement ? settlement.failure?.code : undefined
    // If this write is lost, the lease runs out and the next attempt finds the recorded decision.
    const owned = await store.settle(task, settlement)
    log(owned ? "attempt_settled" : "claim_lost", { taskId, attempt: attempts, state, code })
    if (owned && state !== DispatchState.Pending) ended[state] += 1
  }

  async function poll(): Promise<void> {
    await watchStorage("flush", () => flush(false))
    hire()
  }
  const timer = createPeriodicTrigger(clock, policy.pollMs, poll)

  return {
    start: () => timer.start(),

    async drain() {
      for (;;) {
        await flush(true)
        const pending = await store.countPending()
        if (pending === 0 || halted || stopping.signal.aborted) return { ...ended, pending, halted }
        hire()
        while (workers.size > 0) await Promise.all(workers)
        // What is left waits for its retry, or another process works on it.
        const isDone = halted || (await store.countPending()) === 0
        if (!isDone) await pause(clock, policy.pollMs, stopping.signal)
      }
    },

    async stop() {
      stopping.abort()
      const late = new OperationError(OperationErrorCode.Timeout, "The runs did not end in time")
      const idle = Promise.all([timer.stop(), ...workers])
      await within(clock, policy.stopMs, idle, late).catch(() => log("stop_incomplete", { runs: workers.size }))
    },
  }
}

const silentEnd = () =>
  new OperationError(
    OperationErrorCode.BudgetExhausted,
    "No attempt is left, and the last one stopped without a result. Trace holds what each attempt recorded.",
  )

// Only names from the configuration and the fixed text of the failure, which never holds a key or a provider answer.
function diagnose(error: OperationError, { code, message: reason }: OperationFailure) {
  if (!(error instanceof ModelConfigurationError)) return { category: "deployment", code, reason, action: RESTART }
  return { category: "model_configuration", code, reason, ...error.profile, action: CORRECT_MODEL }
}
const RESTART = "Correct the deployment configuration and restart Runtime. Pending tasks continue after the restart."
const CORRECT_MODEL =
  "Correct this model profile or the credentials it names in the startup configuration, then restart Runtime. " +
  "Pending tasks continue after the restart, without losing an attempt."

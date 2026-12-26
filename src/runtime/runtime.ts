import { BeliefState, type CommitFeed, OperationError, OperationErrorCode, type OperationFailure } from "../../contracts"
import { type Clock, pause, within } from "../shared/clock"
import type { Log } from "../shared/log"
import { type Admission, guardPaidWork, type PaidWork, UNSUPERVISED } from "../shared/paid-work"
import { ModelConfigurationError } from "../shared/model-configuration"
import { type BatchPolicy, type ExplorationPolicy, type InvestigatingRole, periodOf, readFeed, type SeedAllowance } from "./batches"
import { type ClaimedTask, DispatchState, type DispatchStore, type Settlement, type StartedBatch } from "./dispatch-store"
import { toFailure, toOperationError } from "./failure"
import type { Investigation } from "./investigation"
import { createPeriodicTrigger } from "./periodic"
import type { Review } from "./review"

const FEED_PAGE = 100

export type RuntimePolicy = {
  // Who investigates each Seed.
  roles: InvestigatingRole[]
  batch: BatchPolicy
  allowance: SeedAllowance
  exploration: ExplorationPolicy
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
  feed: CommitFeed
  store: DispatchStore
  investigation: Investigation
  review: Review
  clock: Clock
  log: Log
  policy: RuntimePolicy
  paidWork?: PaidWork
}

// `waitingSeeds` wait for a later period and `waitingCandidates` for the end of their quiet window. Neither is a failure.
export type Drained = {
  completed: number
  failed: number
  pending: number
  halted: boolean
  waitingSeeds: number
  waitingCandidates: number
  // Only if an Admin paused paid calls. Then what is pending waits for the release.
  paused?: true
}

export type Runtime = {
  // Dispatches new Seeds, explores and reviews candidates until `stop`.
  start(): void
  // Dispatches everything that may start now, without waiting for a batch to fill, and ends when no task is pending or
  // when claiming has halted or is paused. It starts Seeds in the present period only and reviews only what has waited long enough, so
  // it ends although every investigation can give new Seeds. What still waits is stored, and a later start or drain goes
  // on with it. Rejects if the storage fails. No timer of `start` is involved, so nothing is explored.
  drain(): Promise<Drained>
  // Cancels the runs and gives their tasks back. Ends in bounded time, whatever a run does.
  stop(): Promise<void>
}

type Step = "flush" | "work"

export function createRuntime({ feed, store, investigation, review, clock, log, policy, paidWork = UNSUPERVISED }: RuntimePorts): Runtime {
  const stopping = new AbortController()
  const workers = new Set<Promise<void>>()
  const ended = { completed: 0, failed: 0 }
  const guard = guardPaidWork(paidWork)
  const failing = new Set<Step>()

  const later = (ms: number) => new Date(clock.now().getTime() + ms)

  // Takes in what was committed since the last poll. The cursor and what follows from the commits are stored together.
  async function readNews(): Promise<void> {
    while (!stopping.signal.aborted) {
      const from = await store.cursor()
      const entries = await feed.read({ after: from, limit: FEED_PAGE })
      const last = entries.at(-1)
      if (!last) return
      await store.advance({ from, to: last.commit.watermark, roles: policy.roles, ...readFeed(entries) })
    }
  }

  const { roles, batch, allowance, exploration } = policy
  const startOptions = () => ({ now: clock.now(), roles, batch, allowance })
  const present = () => periodOf(clock.now(), allowance.periodMs).getTime()

  let heldIn: number | null = null
  function report(event: string, { tasks, seeds, held }: StartedBatch): void {
    if (tasks > 0) log(event, { tasks, seeds })
    // Once per period, not once per poll.
    if (!held || heldIn === present()) return
    heldIn = present()
    log("seeds_held", { until: new Date(heldIn + allowance.periodMs).toISOString() })
  }

  // `period` limits a drain to the period in which it began.
  async function flush(flushNow: boolean, period?: number): Promise<void> {
    await readNews()
    // Tasks that nobody may work on would only pile up beyond the allowance of one period. What was committed is kept.
    await guard.admit()
    if (guard.isPaused()) return
    while (!stopping.signal.aborted && (period ?? present()) === present()) {
      const started = await store.start({ ...startOptions(), flushNow })
      report("batch_flushed", started)
      if (started.tasks === 0) break
    }
    if (stopping.signal.aborted) return
    const reviews = await store.startReviews(clock.now())
    if (reviews > 0) log("reviews_started", { reviews })
  }

  // The time of the last exploration is stored, so neither a restart nor a second process explores more often.
  let exploreAt: number | null = null
  async function explore(): Promise<void> {
    const now = clock.now().getTime()
    exploreAt ??= ((await store.lastExploration())?.getTime() ?? now) + exploration.everyMs
    if (now < exploreAt) return
    const { heads } = await feed.snapshot()
    const active = heads.filter(({ state }) => state === BeliefState.Active).map(({ id, revision }) => ({ belief_id: id, revision }))
    const started = await store.explore(shuffled(active), { ...startOptions(), exploration })
    report("exploration_started", started)
    // A Seed that waits, or a used-up allowance, only puts it off.
    exploreAt = now + (started.tasks > 0 ? exploration.everyMs : batch.maxAgeMs)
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
    if (stopping.signal.aborted || workers.size >= policy.concurrentRuns) return
    const worker = watchStorage("work", work).finally(() => workers.delete(worker))
    workers.add(worker)
  }

  async function work(): Promise<void> {
    while (!stopping.signal.aborted) {
      const admission = await guard.admit()
      if (!admission) return
      const task = await store.claim({ now: clock.now(), leaseEnd: later(policy.leaseMs) })
      if (!task) return
      // Where there was one task, there may be more.
      hire()
      const settlement = await attempt(task, admission)
      await settle(task, settlement)
    }
  }

  async function attempt(task: ClaimedTask, admission: Admission): Promise<Settlement> {
    const { taskId, attempts, failure: lastFailure } = task
    const surplus = attempts - policy.attempts
    // Even the closing attempt stopped without a word. Nothing is tried again, or a task that kills its process would do
    // so forever.
    if (surplus > 1) return { state: DispatchState.Failed, failure: toFailure(silentEnd()) }
    log("attempt_started", { taskId, attempt: attempts })
    try {
      const options = { stop: stopping.signal, closing: surplus === 1 ? { lastFailure } : undefined }
      const { review: round } = task
      if (round) await review({ ...task, review: round }, options)
      else await investigation(task, options)
      return { state: DispatchState.Completed }
    } catch (error) {
      return settlementOf(toOperationError(error), task, admission)
    }
  }

  function settlementOf(error: OperationError, { attempts, failure: lastFailure }: ClaimedTask, admission: Admission): Settlement {
    const failure = toFailure(error)
    const { Pending, Failed } = DispatchState
    // Neither a stop nor a pause of paid calls says anything about the task. It goes on where it stands.
    if ((error.code === OperationErrorCode.Cancelled && stopping.signal.aborted) || error.code === OperationErrorCode.Paused) {
      return { state: Pending, claimableAt: clock.now(), failure: lastFailure, countsAttempt: false }
    }
    // The fault lies in the configuration, so every other task would fail in the same way. This process claims nothing more
    // until the configuration changes. Evidence still comes in and waits as pending tasks.
    if (error.code === OperationErrorCode.Misconfigured) {
      if (guard.halt(admission)) log("dispatch_halted", diagnose(error, failure))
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
    await watchStorage("flush", async () => {
      await flush(false)
      if (!guard.isPaused()) await explore()
    })
    hire()
  }
  const timer = createPeriodicTrigger(clock, policy.pollMs, poll)

  return {
    start: () => timer.start(),

    async drain() {
      const period = present()
      for (;;) {
        await flush(true, period)
        const pending = await store.countPending()
        const isBlocked = () => guard.isHalted() || guard.isPaused()
        if (pending === 0 || isBlocked() || stopping.signal.aborted) {
          const { seeds: waitingSeeds, candidates: waitingCandidates } = await store.countWaiting()
          return { ...ended, pending, halted: guard.isHalted(), waitingSeeds, waitingCandidates, ...(guard.isPaused() && { paused: true as const }) }
        }
        hire()
        while (workers.size > 0) await Promise.all(workers)
        // What is left waits for its retry, or another process works on it.
        const isDone = isBlocked() || (await store.countPending()) === 0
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

function shuffled<T>(items: T[]): T[] {
  return items
    .map(item => ({ item, at: Math.random() }))
    .sort((a, b) => a.at - b.at)
    .map(({ item }) => item)
}

const silentEnd = () =>
  new OperationError(
    OperationErrorCode.BudgetExhausted,
    "No attempt is left, and the last one stopped without a result. Trace holds what each attempt recorded.",
  )

// Only names from the configuration and the fixed text of the failure, which never holds a key or a provider answer.
function diagnose(error: OperationError, { code, message: reason }: OperationFailure) {
  if (!(error instanceof ModelConfigurationError)) return { category: "deployment", code, reason, action: CORRECT_DEPLOYMENT }
  return { category: "model_configuration", code, reason, ...error.profile, action: CORRECT_MODEL }
}
const GOES_ON = "Pending tasks then continue by themselves, without losing an attempt."
const CORRECT_DEPLOYMENT = `Correct the configuration that the reason names. A change of the model settings is noticed at once, and anything else needs a restart. ${GOES_ON}`
const CORRECT_MODEL = `Correct this model profile or its credentials in the model settings. A profile or a key that comes from the deployment needs a restart instead. ${GOES_ON}`

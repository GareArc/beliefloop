import { BeliefState, type CommitFeed, OperationError, OperationErrorCode, type OperationFailure, refOf } from "@beliefloop/contracts"
import { type Adjustable, present } from "../shared/adjustable"
import { type Clock, pause, within } from "../shared/clock"
import type { Log } from "../shared/log"
import { type Admission, guardPaidWork, type PaidWork, type PaidWorkGuard, UNSUPERVISED } from "../shared/paid-work"
import { ModelConfigurationError } from "../shared/model-configuration"
import { type BatchPolicy, type ExplorationPolicy, type InvestigatingRole, periodOf, readFeed, type SeedAllowance } from "./batches"
import { type ClaimedTask, DispatchState, type DispatchStore, type Settlement, type StartedBatch } from "./dispatch-store"
import { toFailure, toOperationError } from "./failure"
import type { Investigation } from "./investigation"
import { createPeriodicTrigger } from "./periodic"
import type { Review } from "./review"

const FEED_PAGE = 100

// What an Admin can change while the server runs. Each poll asks for it.
export type RuntimeSchedule = {
  // Whether new Seeds start by themselves. They wait while it is false, and reviews go on.
  isInvestigating: boolean
  // Who investigates each Seed.
  roles: InvestigatingRole[]
  allowance: SeedAllowance
  exploration: ExplorationPolicy
}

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
  feed: CommitFeed
  store: DispatchStore
  investigation: Investigation
  review: Review
  clock: Clock
  log: Log
  policy: RuntimePolicy
  schedule: Adjustable<RuntimeSchedule>
  // By role, because each one has a model and a key of its own.
  paidWorkOf?: (role: InvestigatingRole) => PaidWork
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
  // when what is left waits for another configuration or for the end of a pause. It starts Seeds in the present period only
  // and reviews only what has waited long enough, so it ends although every investigation can give new Seeds. What still
  // waits is stored, and a later start or drain goes on with it. Rejects if the storage fails. No timer of `start` is
  // involved, so nothing is explored.
  drain(): Promise<Drained>
  // Starts what waits now, within the allowance and also if investigations are switched off, and resolves with the number
  // of new tasks. It waits for none of them.
  trigger(): Promise<number>
  // Whether the present model configuration of a role that investigates was refused in this process.
  isHalted(): Promise<boolean>
  // Cancels the runs and gives their tasks back. Ends in bounded time, whatever a run does.
  stop(): Promise<void>
}

type Step = "flush" | "work"
type Admissions = Record<InvestigatingRole, Admission | null>

export function createRuntime({ feed, store, investigation, review, clock, log, policy, schedule, paidWorkOf = () => UNSUPERVISED }: RuntimePorts): Runtime {
  const stopping = new AbortController()
  const workers = new Set<Promise<void>>()
  const ended = { completed: 0, failed: 0 }
  // A refusal stops the role whose model or key it is about, and the other one goes on.
  const guards = { investigator: guardPaidWork(paidWorkOf("investigator")), skeptic: guardPaidWork(paidWorkOf("skeptic")) } satisfies Record<InvestigatingRole, PaidWorkGuard>
  const ROLES = Object.keys(guards) as InvestigatingRole[]
  const isPaused = () => ROLES.some(role => guards[role].isPaused())
  // What each role may start with now, or null for one that may not.
  async function admit(): Promise<Admissions> {
    const [investigator, skeptic] = await Promise.all([guards.investigator.admit(), guards.skeptic.admit()])
    return { investigator, skeptic }
  }
  // As they were found with the last admission. A pause comes first, because nothing can be told apart behind it.
  const halted = () => (isPaused() ? [] : ROLES.filter(role => guards[role].isHalted()))
  const failing = new Set<Step>()

  const later = (ms: number) => new Date(clock.now().getTime() + ms)

  // Takes in what was committed since the last poll. The cursor and what follows from the commits are stored together. A poll
  // that has begun reads one page also if a stop comes meanwhile.
  async function readNews(roles: InvestigatingRole[]): Promise<void> {
    do {
      const from = await store.cursor()
      const entries = await feed.read({ after: from, limit: FEED_PAGE })
      const last = entries.at(-1)
      if (!last) return
      await store.advance({ from, to: last.commit.watermark, roles, ...readFeed(entries) })
    } while (!stopping.signal.aborted)
  }

  const { batch } = policy
  const startOptions = ({ roles, allowance }: RuntimeSchedule) => ({ now: clock.now(), roles, batch, allowance })
  const periodNow = ({ allowance }: RuntimeSchedule) => periodOf(clock.now(), allowance.periodMs).getTime()

  let heldIn: number | null = null
  function report(event: string, { tasks, seeds, held }: StartedBatch, current: RuntimeSchedule): void {
    if (tasks > 0) log(event, { tasks, seeds })
    // Once per period, not once per poll.
    if (!held || heldIn === periodNow(current)) return
    heldIn = periodNow(current)
    log("seeds_held", { until: new Date(heldIn + current.allowance.periodMs).toISOString() })
  }

  // `period` limits a drain to the period in which it began. Resolves with the number of tasks that investigate.
  async function flush(current: RuntimeSchedule, { flushNow, period }: { flushNow: boolean; period?: number }): Promise<number> {
    let tasks = 0
    await readNews(current.roles)
    // Tasks that nobody may work on would only pile up beyond the allowance of one period. What was committed is kept.
    await admit()
    if (isPaused()) return tasks
    while (current.isInvestigating && !stopping.signal.aborted && (period ?? periodNow(current)) === periodNow(current)) {
      const started = await store.start({ ...startOptions(current), flushNow })
      report("batch_flushed", started, current)
      if (started.tasks === 0) break
      tasks += started.tasks
    }
    if (stopping.signal.aborted) return tasks
    const reviews = await store.startReviews(clock.now())
    if (reviews > 0) log("reviews_started", { reviews })
    return tasks
  }

  // The time of the last exploration is stored, so neither a restart nor a second process explores more often.
  let exploredAt: number | null = null
  let notBefore = 0
  async function explore(current: RuntimeSchedule): Promise<void> {
    const { exploration } = current
    if (exploration.seeds === 0) return
    const now = clock.now().getTime()
    exploredAt ??= (await store.lastExploration())?.getTime() ?? now
    if (now < Math.max(exploredAt + exploration.everyMs, notBefore)) return
    const { beliefs } = await feed.snapshot()
    const active = beliefs.filter(({ state }) => state === BeliefState.Active).map(refOf)
    const started = await store.explore(shuffled(active), { ...startOptions(current), exploration })
    report("exploration_started", started, current)
    // A Seed that waits, or a used-up allowance, only puts it off.
    if (started.tasks > 0) exploredAt = now
    else notBefore = now + batch.maxAgeMs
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
      const admissions = await admit()
      if (isPaused()) return
      const task = await store.claim({ now: clock.now(), leaseEnd: later(policy.leaseMs), except: ROLES.filter(role => !admissions[role]) })
      if (!task) return
      // Where there was one task, there may be more.
      hire()
      const settlement = await attempt(task, admissions[task.role]!)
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

  function settlementOf(error: OperationError, { role, attempts, failure: lastFailure }: ClaimedTask, admission: Admission): Settlement {
    const failure = toFailure(error)
    const { Pending, Failed } = DispatchState
    // Neither a stop nor a pause of paid calls says anything about the task. It goes on where it stands.
    if ((error.code === OperationErrorCode.Cancelled && stopping.signal.aborted) || error.code === OperationErrorCode.Paused) {
      return { state: Pending, claimableAt: clock.now(), failure: lastFailure, countsAttempt: false }
    }
    // The fault lies in the configuration of the role, so its other tasks would fail in the same way. This process claims none
    // of them until the configuration changes. Evidence still comes in and waits as pending tasks. The task may have started
    // with an older configuration than the present one.
    if (error.code === OperationErrorCode.Misconfigured) {
      if (guards[role].halt(admission)) log("dispatch_halted", diagnose(error, failure))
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
      const current = await present(schedule)
      await flush(current, { flushNow: false })
      if (current.isInvestigating && !isPaused()) await explore(current)
    })
    hire()
  }
  const timer = createPeriodicTrigger(clock, policy.pollMs, poll)

  return {
    start: () => timer.start(),

    async drain() {
      const period = periodNow(await present(schedule))
      for (;;) {
        await flush(await present(schedule), { flushNow: true, period })
        await admit()
        const pending = await store.countPending()
        if (isPaused() || (await store.countPending(halted())) === 0 || stopping.signal.aborted) {
          const { seeds: waitingSeeds, candidates: waitingCandidates } = await store.countWaiting()
          return { ...ended, pending, halted: halted().length > 0, waitingSeeds, waitingCandidates, ...(isPaused() && { paused: true as const }) }
        }
        hire()
        while (workers.size > 0) await Promise.all(workers)
        // What is left waits for its retry, or another process works on it.
        await admit()
        if (!isPaused() && (await store.countPending(halted())) > 0) await pause(clock, policy.pollMs, stopping.signal)
      }
    },

    async trigger() {
      const tasks = await flush({ ...(await present(schedule)), isInvestigating: true }, { flushNow: true })
      hire()
      return tasks
    },
    async isHalted() {
      const [{ roles }] = await Promise.all([present(schedule), admit()])
      return halted().some(role => roles.includes(role))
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

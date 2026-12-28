import { ActorKind, type BeliefRef, findSeedGaps, type Id, OperationError, OperationErrorCode, type ProjectionMonitor, ReadStatus } from "@beliefloop/contracts"
import { runsLocally } from "../infrastructure/models"
import { createCandidateStore } from "../infrastructure/postgres/candidate-store"
import { createDispatchStore } from "../infrastructure/postgres/dispatch-store"
import { createDream } from "../modules/dream"
import { humanTaskIdOf } from "../modules/ingestion"
import { createInvestigator } from "../modules/investigation"
import type { Memory } from "../modules/memory"
import { createTraceReader, createTraceRecorder } from "../modules/trace"
import type { AttemptPorts } from "../runtime/attempt"
import type { InvestigatingRole } from "../runtime/batches"
import { createCallAdmission } from "../runtime/budget"
import { TakeStatus, type TakenTask } from "../runtime/dispatch-store"
import { createFinishJudgment } from "../runtime/finish-judgment"
import { createInvestigation } from "../runtime/investigation"
import { createMaintenance } from "../runtime/maintenance"
import { createMaintenanceTasks } from "../runtime/maintenance-tasks"
import { createReview } from "../runtime/review"
import { createRunner } from "../runtime/runner"
import { createRuntime } from "../runtime/runtime"
import type { Projections } from "./background"
import type { Cognition } from "./cognition"
import { type CognitiveServices, type Investigations, type Settings, stopTimeOf } from "./options"
import type { Foundation } from "./platform"

// An attempt ends at most two grace periods after its deadline. The rest is for reading Trace before it and for
// settling its claim after it. If that takes longer, a second attempt can overlap with the first. It changes no result:
// the claim fences the task, its model calls that cost and its decision, and the operation ID fences its commit. A single
// database call may take `databaseCallMs`, which is far less than the lease, and a claim that is settled too late is
// fenced.
const leaseOf = ({ limits, reviewLimits, graceMs }: Settings) => Math.max(limits.timeoutMs, reviewLimits.timeoutMs) + 5 * graceMs

// Which roles take Seeds.
export const investigatingRoles = (isChallenged: boolean): InvestigatingRole[] => (isChallenged ? [ActorKind.Investigator, ActorKind.Skeptic] : [ActorKind.Investigator])

// Only `serve` syncs in the background, so the projection is synchronized beside each wait before an investigation. The wait
// stays the one bounded wait of M3: it ends when the index is there or when its time is up, whatever the sync does.
function syncingMonitor({ read }: Pick<Memory, "read">, projections: Pick<Projections, "syncUntil">): ProjectionMonitor {
  return {
    async waitFor(watermark, timeoutMs, signal) {
      const waited = new AbortController()
      void projections.syncUntil(waited.signal)
      try {
        return await read.waitFor(watermark, timeoutMs, signal)
      } finally {
        waited.abort()
      }
    },
  }
}

export type InvestigationParts = Pick<Foundation, "clock" | "log" | "settings" | "database" | "stores" | "traces" | "core" | "models" | "memory" | "runtimeSettings" | "paidWorkOf"> &
  Pick<Cognition, "topics" | "sources" | "projections">

// The dispatch of Seeds, the review of candidates and Dream (M4 and M5), with the services that `services` names.
export function connectInvestigations(parts: InvestigationParts, services: CognitiveServices): Investigations {
  const { clock, log, settings, database, stores, traces, core, models, memory, runtimeSettings, paidWorkOf, topics, sources, projections } = parts
  const now = () => clock.now()
  const { reviewer, publisher, tickets, skeptic = null, monitor = syncingMonitor(memory, projections) } = services
  const investigator =
    services.investigator ?? createInvestigator({ read: memory.read, gateway: models.generation(ActorKind.Investigator), topics })
  const { limits: { projectionWaitMs }, batch, concurrentRuns, attempts, retryDelayMs, pollMs, graceMs } = settings
  const { policies } = runtimeSettings
  const isCharged = (model: string) => !runsLocally(model)
  const store = createDispatchStore(database)
  const candidates = createCandidateStore(database)
  const admission = createCallAdmission(isCharged)
  const attempt: AttemptPorts = {
    runnerFor: owner =>
      createRunner({ clock, log, graceMs, recorderOf: run => createTraceRecorder({ store: store.tracesOf(owner, admission), now }, run) }),
    traces,
    isCharged,
  }
  const reader = createTraceReader({ store: traces, facts: stores, tickets, submissionTaskOf: humanTaskIdOf })
  const investigation = createInvestigation({
    ...attempt,
    investigator,
    skeptic,
    finishJudgment: createFinishJudgment({ lifecycle: core, candidates, clock, quietMs: settings.candidates.quietMs }),
    monitor,
    reader,
    async limits() {
      const { limits, skepticModelCalls } = await policies()
      return { investigator: limits, skeptic: { ...limits, modelCalls: skepticModelCalls } }
    },
  })
  const review = createReview({
    ...attempt,
    reviewer,
    publisher,
    tickets,
    candidates,
    beliefs: core,
    commits: core,
    reader,
    monitor,
    clock,
    limits: async () => ({ ...(await policies()).reviewLimits, projectionWaitMs }),
    policy: settings.candidates,
  })
  // Asked with every poll.
  async function schedule() {
    const { investigates, skepticDiscovery, allowance, exploration } = await policies()
    return { isInvestigating: investigates, roles: investigatingRoles(skeptic !== null && skepticDiscovery), allowance, exploration }
  }
  const timing = { retryDelayMs, pollMs, leaseMs: leaseOf(settings), stopMs: stopTimeOf(settings) }

  async function investigateUnmanaged(taskId: Id, seeds: BeliefRef[], stop?: AbortSignal) {
    const beliefs = await Promise.all(seeds.map(seed => core.get(seed)))
    const watermarks = beliefs.map(belief => {
      if (belief.status === ReadStatus.Ok) return belief.value.created_watermark
      throw new OperationError(OperationErrorCode.InvalidInput, "A seed does not exist")
    })
    const unit = { seeds, minWatermark: Math.max(...watermarks) }
    await investigation({ taskId, role: ActorKind.Investigator, unit, causes: [], claim: null }, { stop })
  }

  // Runs a task of Runtime under a claim of its own, so that no worker spends or decides meanwhile.
  async function investigateTaken({ task, claimableAt }: TakenTask, seeds: BeliefRef[], stop?: AbortSignal) {
    let completed = false
    try {
      const { missing, unexpected } = findSeedGaps(task.unit.seeds, seeds)
      if (missing.length + unexpected.length > 0) {
        throw new OperationError(OperationErrorCode.InvalidInput, "Runtime assigned other seeds to this task")
      }
      await investigation(task, { stop })
      completed = true
    } finally {
      // If this is lost, the lease runs out.
      await store.giveBack(task, { completed, claimableAt }).catch(() => log("claim_not_given_back", { taskId: task.taskId }))
    }
  }

  const maintenance = createMaintenance({
    ...attempt,
    dream: createDream({ read: memory.read, lifecycle: core, gateway: models.generation(ActorKind.Dream) }),
    sources,
    catalog: stores.catalog,
    feed: core,
    monitor,
    clock,
    log,
    policy: settings.maintenance,
    schedule: async () => {
      const { checksGuidance, maintenance } = await policies()
      return { ...maintenance, checksGuidance }
    },
    limits: async () => ({ ...(await policies()).maintenanceLimits, projectionWaitMs }),
    paidWork: paidWorkOf(ActorKind.Dream),
  })

  const maintenanceTasks = createMaintenanceTasks({
    traces,
    sources,
    // An attempt first waits for the index, and its end is recorded a moment later.
    attemptMs: settings.maintenanceLimits.timeoutMs + projectionWaitMs + graceMs,
    retryDelayMs: settings.maintenance.retryDelayMs,
    isCharged,
    everyMs: async () => (await policies()).maintenance.everyMs,
    now,
  })

  return {
    reader,
    maintenance,
    maintenanceTasks,
    runtime: createRuntime({
      feed: core,
      store,
      investigation,
      review,
      clock,
      log,
      policy: { batch, concurrentRuns, attempts, ...timing },
      schedule,
      paidWorkOf,
    }),
    async investigate(taskId, seeds, stop) {
      const now = clock.now()
      const taken = await store.take(taskId, { now, leaseEnd: new Date(now.getTime() + timing.leaseMs) })
      if (taken.status === TakeStatus.Unmanaged) return investigateUnmanaged(taskId, seeds, stop)
      if (taken.status === TakeStatus.Busy) {
        throw new OperationError(OperationErrorCode.Unavailable, "Another attempt is working on this task. Try again later.")
      }
      await investigateTaken(taken, seeds, stop)
    },
  }
}

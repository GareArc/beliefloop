import { fileURLToPath } from "node:url"
import {
  type BeliefRef,
  type CanonicalReader,
  type CommitFeed,
  findSeedGaps,
  type Id,
  type Investigator,
  type LifecycleManager,
  OperationError,
  OperationErrorCode,
  type ProjectionMonitor,
  ReadStatus,
  type ReviewDesk,
} from "../contracts"
import { createModels, type Models, parseModelConfig, runsLocally } from "./infrastructure/models"
import { createCanonicalStores } from "./infrastructure/postgres/canonical-stores"
import { CALL_LIMIT_MS, type Database, migrateDatabase, openDatabase } from "./infrastructure/postgres/database"
import { createDispatchStore } from "./infrastructure/postgres/dispatch-store"
import { createPostgresTraceStore } from "./infrastructure/postgres/trace-store"
import { createCognitiveCore } from "./modules/cognitive-core"
import { createTraceReader, createTraceRecorder } from "./modules/trace"
import type { BatchPolicy } from "./runtime/batches"
import { createCallAdmission } from "./runtime/budget"
import { TakeStatus, type TakenTask } from "./runtime/dispatch-store"
import { createFinishJudgment } from "./runtime/finish-judgment"
import { createInvestigation, type InvestigationLimits } from "./runtime/investigation"
import { createRunner } from "./runtime/runner"
import { createRuntime, type Runtime } from "./runtime/runtime"
import { type Clock, systemClock, within } from "./shared/clock"
import type { Config } from "./shared/config"
import type { Log } from "./shared/log"

// Both resolve for src/ and for the bundled dist/, which sit one level below the root.
const MIGRATIONS_FOLDER = fileURLToPath(new URL("../drizzle", import.meta.url))
const MODELS_FILE = new URL("../models.yaml", import.meta.url)

export type Settings = {
  batch: BatchPolicy
  limits: InvestigationLimits
  concurrentRuns: number
  attempts: number
  retryDelayMs: number
  pollMs: number
  graceMs: number
  databaseCallMs: number
  databaseCloseMs: number
}

// Starting values. See "Provisional tuning" in docs/architecture.md.
export const DEFAULT_SETTINGS: Settings = {
  batch: { seeds: 100, maxAgeMs: 30_000, unitSize: 10 },
  limits: {
    tokensForOneSeed: 5_000,
    tokensForManySeeds: 15_000,
    modelCalls: 7,
    timeoutMs: 180_000,
    projectionWaitMs: 5_000,
  },
  concurrentRuns: 3,
  attempts: 3,
  // Doubles with each attempt, so that the attempts outlast a short outage of the model vendor.
  retryDelayMs: 60_000,
  pollMs: 1_000,
  graceMs: 2_000,
  databaseCallMs: CALL_LIMIT_MS,
  databaseCloseMs: 6_000,
}

// An attempt ends at most two grace periods after its deadline. The rest is for reading Trace before it and for
// settling its claim after it. If that takes longer, a second attempt can overlap with the first. It changes no result:
// the claim fences the task, its model calls that cost and its decision, and the operation ID fences its commit. A single
// database call may take `databaseCallMs`, which is far less than the lease, and a claim that is settled too late is
// fenced.
const leaseOf = ({ limits, graceMs }: Settings) => limits.timeoutMs + 5 * graceMs
const stopTimeOf = ({ graceMs }: Settings) => 3 * graceMs
// A stop takes at most the time above, one grace period for the models and `databaseCloseMs` for the pool. Keep
// `stop_grace_period` in compose.yaml longer than that, or Docker kills the process first.

export type CognitiveCore = LifecycleManager & CanonicalReader & CommitFeed
export type Platform = { clock: Clock; core: CognitiveCore; models: Models }

// What the application still needs from M3, M4 and M6 before it can investigate.
export type CognitiveServices = {
  desk: ReviewDesk
  monitor: ProjectionMonitor
  // It records a judgment and stops. Runtime commits and publishes it, so it needs no Lifecycle or Review Desk.
  investigator: Investigator
}

export type CompositionOptions = {
  log: Log
  clock?: Clock
  settings?: Settings
  // The text of another models.yaml.
  modelConfig?: string
  bindServices?: (platform: Platform) => CognitiveServices
}

export type Investigations = {
  runtime: Runtime
  // One attempt at explicit seeds, in this process. Repeating it with the same ID continues the same task.
  investigate(taskId: Id, seeds: BeliefRef[], stop?: AbortSignal): Promise<void>
}

export type Application = Platform & {
  database: Database
  // Null while no Investigator is bound. Evidence then waits in the feed, and nothing is lost.
  investigations: Investigations | null
  // Stop the runs first. Ends in bounded time, also if an abandoned call still holds a model.
  close(): Promise<void>
}

// The one place that builds the application. It migrates the database, creates every service once and starts nothing.
export async function compose(config: Config, options: CompositionOptions): Promise<Application> {
  const { log, clock = systemClock, settings = DEFAULT_SETTINGS } = options
  const modelConfig = parseModelConfig(options.modelConfig ?? (await Bun.file(MODELS_FILE).text()))
  await migrateDatabase(config.databaseUrl, MIGRATIONS_FOLDER)
  const database = openDatabase(config.databaseUrl, settings.databaseCallMs)
  const stores = createCanonicalStores(database)
  const traces = createPostgresTraceStore(database)
  const now = () => clock.now()
  const core = createCognitiveCore({ ...stores, now })
  const models = createModels(modelConfig, process.env)
  if (models.missingSecrets.length > 0) log("missing_secrets", { variables: models.missingSecrets })
  const platform: Platform = { clock, core, models }

  function connect({ desk, monitor, investigator }: CognitiveServices): Investigations {
    const { limits, batch, concurrentRuns, attempts, retryDelayMs, pollMs, graceMs } = settings
    const isCharged = (model: string) => !runsLocally(model)
    const store = createDispatchStore(database)
    const admission = createCallAdmission(isCharged)
    const investigation = createInvestigation({
      runnerFor: owner =>
        createRunner({ clock, log, graceMs, recorderOf: run => createTraceRecorder({ store: store.tracesOf(owner, admission), now }, run) }),
      investigator,
      finishJudgment: createFinishJudgment({ lifecycle: core, desk }),
      monitor,
      traces,
      reader: createTraceReader({ store: traces, facts: stores, reviews: desk }),
      isCharged,
      limits,
    })
    const timing = { retryDelayMs, pollMs, leaseMs: leaseOf(settings), stopMs: stopTimeOf(settings) }

    async function investigateUnmanaged(taskId: Id, seeds: BeliefRef[], stop?: AbortSignal) {
      const origins = await Promise.all(seeds.map(seed => stores.log.findCommitOf(seed)))
      const watermarks = origins.map(origin => {
        if (origin.status === ReadStatus.Ok) return origin.value.watermark
        throw new OperationError(OperationErrorCode.InvalidInput, "A seed does not exist")
      })
      const unit = { seeds, minWatermark: Math.max(...watermarks) }
      await investigation({ taskId, unit, causes: [], claim: null }, { stop })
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

    return {
      runtime: createRuntime({
        feed: core,
        store,
        investigation,
        clock,
        log,
        policy: { batch, concurrentRuns, attempts, ...timing },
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

  return {
    ...platform,
    database,
    investigations: options.bindServices ? connect(options.bindServices(platform)) : null,
    async close() {
      const late = new OperationError(OperationErrorCode.Timeout, "It did not close in time")
      await within(clock, settings.graceMs, models.close(), late).catch(() => log("models_not_closed"))
      // A pool of Bun 1.3.11 that lost connections can ignore its own timeout and never close. Its limits are real time,
      // whatever the clock says.
      await within(systemClock, settings.databaseCloseMs, database.close(), late).catch(() => log("database_not_closed"))
    },
  }
}

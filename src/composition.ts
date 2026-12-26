import { fileURLToPath } from "node:url"
import type { Hono } from "hono"
import {
  ActorKind,
  type BeliefRef,
  type CandidateReviewer,
  type CanonicalReader,
  type CommitFeed,
  type EmbeddingModel,
  findSeedGaps,
  type Id,
  type Investigator,
  type LifecycleManager,
  type OpenTicketReader,
  OperationError,
  OperationErrorCode,
  type ProjectionMonitor,
  ProjectionStatus,
  ReadStatus,
  type TicketPublisher,
  type TicketReader,
  topicsOf,
  type TraceReader,
} from "../contracts"
import { API_OPERATIONS, AUTH_EXCHANGES, ExecutionMode } from "../contracts/http"
import openApi from "../openapi/openapi.json"
import { createEvidenceHandlers } from "./application/evidence"
import { createFindingViews } from "./application/findings"
import { createGitHubSettingsHandlers, defineGitHubCredential, gitHubTokenState, importGitHubToken, readGitHubToken } from "./application/github-settings"
import { createGuidanceHandlers } from "./application/guidance"
import { type IdentityService, simulatedIdentity, unconfiguredIdentity } from "./application/identity"
import { createIntakeActivity, createIntakeService } from "./application/intake"
import { createMemberHandlers } from "./application/members"
import { createModelHandlers } from "./application/models"
import { createRuntimeHandlers, type Health } from "./application/runtime"
import { createRuntimeSettings } from "./application/runtime-settings"
import { createTaskReaders } from "./application/runtime-tasks"
import { createSettingsHandlers } from "./application/settings"
import { createOrganizationHandlers, defineWorkspace } from "./application/organization"
import { memberPeople, type People, presetPeople } from "./application/people"
import { createSetupService } from "./application/setup"
import { CALLBACK_PATH, createSignIn } from "./application/sign-in"
import { createSignInSettingsHandlers, type SignInSettingsPorts } from "./application/sign-in-settings"
import { takeOverEnvironment } from "./application/sign-in-start"
import { createStatusHandlers, modelOf, type ProcessFacts } from "./application/status"
import { createTopicHandlers, createTopicSearch } from "./application/topics"
import { createWorkspaceHandlers, type WorkspacePorts } from "./application/workspace"
import { createApi } from "./http/api"
import { createGitHubReader } from "./infrastructure/github/reader"
import { createGoogleIdentityProvider, type GoogleOptions } from "./infrastructure/google/identity-provider"
import { createEndpointChecker, createModelsFrom, type Models, runsLocally } from "./infrastructure/models"
import { createCandidateStore } from "./infrastructure/postgres/candidate-store"
import { createCanonicalStores } from "./infrastructure/postgres/canonical-stores"
import { CALL_LIMIT_MS, type Database, migrateDatabase, openDatabase, probeDatabase } from "./infrastructure/postgres/database"
import { createDispatchStore } from "./infrastructure/postgres/dispatch-store"
import { createGroupStore } from "./infrastructure/postgres/group-store"
import { createIntakeStore } from "./infrastructure/postgres/intake-store"
import { createInteractionStore } from "./infrastructure/postgres/interaction-store"
import { createMemberStore, type PolicyOf } from "./infrastructure/postgres/member-store"
import { createMemoryStorage, type MemoryReadiness, type MemoryStorage } from "./infrastructure/postgres/memory-database"
import { createModelCallRecords } from "./infrastructure/postgres/model-call-records"
import { createInvestigationTasks, createOperationalRecords } from "./infrastructure/postgres/operational-records"
import { createPaidCallControl, type PaidCallControl } from "./infrastructure/postgres/paid-call-gate"
import { createProjectionStore } from "./infrastructure/postgres/projection-store"
import { createSessionStore } from "./infrastructure/postgres/session-store"
import { createSettingsStore } from "./infrastructure/postgres/settings-store"
import { createSetupStore } from "./infrastructure/postgres/setup-store"
import { createActivate, createChangeStore } from "./infrastructure/postgres/sign-in-store"
import { createTopicStore } from "./infrastructure/postgres/topic-store"
import { createPostgresTraceStore } from "./infrastructure/postgres/trace-store"
import { createSeal, createSessionTokens, createSetupTokens, createVault } from "./infrastructure/secrets"
import { createCognitiveCore } from "./modules/cognitive-core"
import { createDream } from "./modules/dream"
import { createIngestion, humanTaskIdOf, type Ingestion } from "./modules/ingestion"
import { createInteraction, type Interaction } from "./modules/interaction"
import { createCandidateReviewer, createInvestigator, createSkeptic } from "./modules/investigation"
import { createGroups, createMembers, type Groups, type MemberPolicy, type Members } from "./modules/members"
import { createMemory, type Memory } from "./modules/memory"
import { createModelSettings, type ModelSettings, parseModelCatalog } from "./modules/models"
import { createSessions } from "./modules/sessions"
import { createSettings, type SettingsService } from "./modules/settings"
import { createSignInChanges, defineSignInSettings, policyOf } from "./modules/sign-in"
import { createSources, DEFAULT_SOURCES_POLICY, type GitHubReader, type Sources, type SourcesPolicy } from "./modules/sources"
import { createTopics, type Topics } from "./modules/topics"
import { createTraceReader, createTraceRecorder, type RecordedRun } from "./modules/trace"
import type { AttemptPorts } from "./runtime/attempt"
import type { BatchPolicy, ExplorationPolicy, InvestigatingRole, SeedAllowance } from "./runtime/batches"
import { createCallAdmission } from "./runtime/budget"
import type { CandidatePolicy } from "./runtime/candidates"
import { TakeStatus, type TakenTask } from "./runtime/dispatch-store"
import { createFinishJudgment } from "./runtime/finish-judgment"
import { createInvestigation, type InvestigationLimits } from "./runtime/investigation"
import { createMaintenance, type MaintenanceLimits, type MaintenancePolicy, type MaintenanceRuntime } from "./runtime/maintenance"
import { createMaintenanceTasks, type MaintenanceTask } from "./runtime/maintenance-tasks"
import { createPeriodicTrigger, type PeriodicTrigger } from "./runtime/periodic"
import { createReview, type ReviewLimits } from "./runtime/review"
import { createRunner } from "./runtime/runner"
import { createRuntime, type Runtime } from "./runtime/runtime"
import { type Clock, pause, systemClock, within } from "./shared/clock"
import type { AuthSettings, BackgroundWork, Config } from "./shared/config"
import type { Log } from "./shared/log"
import type { PaidWork } from "./shared/paid-work"
import { type Directory, toDirectory } from "./shared/workspace"

// Both resolve for src/ and for the bundled dist/, which sit one level below the root.
const MIGRATIONS_FOLDER = fileURLToPath(new URL("../drizzle", import.meta.url))
const MEMORY_MIGRATIONS_FOLDER = fileURLToPath(new URL("../drizzle-memory", import.meta.url))
const MODELS_FILE = new URL("../models.yaml", import.meta.url)
const WORKSPACE_FILE = new URL("../workspace.yaml", import.meta.url)

export type Settings = {
  batch: BatchPolicy
  allowance: SeedAllowance
  exploration: ExplorationPolicy
  // Whether the Skeptic investigates each Seed too, if one is bound. The final review does not depend on it.
  skepticDiscovery: boolean
  candidates: CandidatePolicy
  limits: InvestigationLimits
  // The discovery of the Skeptic has the limits above, with this many model calls.
  skepticModelCalls: number
  reviewLimits: Omit<ReviewLimits, "projectionWaitMs">
  // Dream: when it looks at existing Beliefs, and what the check of one of them may use in all its attempts.
  maintenance: MaintenancePolicy
  maintenanceLimits: Omit<MaintenanceLimits, "projectionWaitMs">
  concurrentRuns: number
  attempts: number
  retryDelayMs: number
  pollMs: number
  graceMs: number
  databaseCallMs: number
  databaseCloseMs: number
  // How often the projection catches up with the Commit Log, and how often cluster membership is recomputed at most.
  projectionSyncMs: number
  clusterMs: number
  // How long a resolution waits for another process if the one that hands it over has died.
  handoffLeaseMs: number
  // How many distinct published Tickets make a Topic public.
  topicActiveAt: number
}

// Starting values. See "Provisional tuning" in docs/architecture.md.
export const DEFAULT_SETTINGS: Settings = {
  batch: { seeds: 100, maxAgeMs: 30_000, unitSize: 10 },
  // Room for a large document in both roles. An inference can lead to another one without end, so this is what bounds the
  // cost: at ten Seeds and ten calls per unit, not more than about 200 calls per hour.
  allowance: { periodMs: 60 * 60_000, seeds: 200, internalSeeds: 80 },
  // Slow and small, because it looks again at what was investigated already.
  exploration: { everyMs: 6 * 60 * 60_000, seeds: 5 },
  skepticDiscovery: true,
  // Longer than the investigation of a document that arrives together with the finding. A recheck repeats a paid review,
  // so a candidate that three reviews could not settle ends.
  candidates: { quietMs: 10 * 60_000, reviews: 3 },
  limits: {
    tokensForOneSeed: 60_000,
    tokensForManySeeds: 60_000,
    modelCalls: 10,
    timeoutMs: 180_000,
    // Ends as soon as the index is there. Leaves room for loading the local embedding model in the first sync.
    projectionWaitMs: 15_000,
  },
  skepticModelCalls: 8,
  // One question with its evidence and a search against it, so less than an investigation of ten Seeds.
  reviewLimits: { tokens: 40_000, modelCalls: 6, timeoutMs: 180_000 },
  // Usually one call per check. A document with many rules is worked off over several polls.
  maintenance: { pollMs: 60_000, runs: 10, everyMs: 6 * 60 * 60_000, sample: 5, dependents: 5, retryDelayMs: 60_000 },
  // One question and one repair, with as much again for a retry.
  maintenanceLimits: { tokens: 40_000, modelCalls: 4, timeoutMs: 180_000 },
  concurrentRuns: 3,
  attempts: 3,
  // Doubles with each attempt, so that the attempts outlast a short outage of the model vendor.
  retryDelayMs: 60_000,
  pollMs: 1_000,
  graceMs: 2_000,
  databaseCallMs: CALL_LIMIT_MS,
  databaseCloseMs: 6_000,
  projectionSyncMs: 1_000,
  clusterMs: 60_000,
  handoffLeaseMs: 60_000,
  topicActiveAt: 2,
}

const AUTH_PROBE_MS = 2_000

// How often collection looks for due repositories and waiting documents. How often it asks GitHub is in SourcesPolicy.
const SOURCES_POLL_MS = 5_000

// An attempt ends at most two grace periods after its deadline. The rest is for reading Trace before it and for
// settling its claim after it. If that takes longer, a second attempt can overlap with the first. It changes no result:
// the claim fences the task, its model calls that cost and its decision, and the operation ID fences its commit. A single
// database call may take `databaseCallMs`, which is far less than the lease, and a claim that is settled too late is
// fenced.
const leaseOf = ({ limits, reviewLimits, graceMs }: Settings) => Math.max(limits.timeoutMs, reviewLimits.timeoutMs) + 5 * graceMs
const stopTimeOf = ({ graceMs }: Settings) => 3 * graceMs
// A stop takes at most the time above, in which the runs and collection stop beside each other, one grace period for the
// models and `databaseCloseMs` for the pool. Keep `stop_grace_period` in compose.yaml longer than that, or Docker kills
// the process first.

export type CognitiveCore = LifecycleManager & CanonicalReader & CommitFeed
// `memory` is M3: the Cognitive Interface, its projection monitor and the sync behind them.
export type Platform = { clock: Clock; core: CognitiveCore; models: Models; memory: Memory }

// What dispatch needs beside Core and Memory. By default these are M4 and M6, and a test can bind others.
export type CognitiveServices = {
  // M4's final reviewer of candidates, and M6's Tickets.
  reviewer: CandidateReviewer
  publisher: TicketPublisher
  tickets: TicketReader & OpenTicketReader
  // The discovery of the Skeptic. Without one only the Investigator takes Seeds.
  skeptic?: Investigator
  // Unless another one is bound, M3's own wait, with a sync of the projection beside it.
  monitor?: ProjectionMonitor
  // M4 unless another one is bound. It records a judgment and stops. Runtime commits it and holds its questions back as
  // private candidates, so it needs no Lifecycle and no Tickets.
  investigator?: Investigator
}

// How members identify themselves.
// - google: a deployment. People sign in, and accounts are stored. Before its first setup nobody can.
// - simulated: preset members without a sign-in. Only a script for a fixture, a replay, a demonstration or a test asks
//   for it. No environment variable can.
// - unconfigured: every business operation is refused.
// `issuer` replaces Google in a test and is never read from the environment.
export type IdentityOption = { kind: "google"; auth: AuthSettings; issuer?: GoogleOptions["issuer"] } | { kind: "simulated" } | { kind: "unconfigured"; problems: string[] }

export type CompositionOptions = {
  log: Log
  // Unconfigured unless it is set, so that nobody serves the API without a decision about it.
  identity?: IdentityOption
  clock?: Clock
  // What an Admin stores in the settings of the runtime comes before it.
  settings?: Settings
  // Whether the deployment allows less paid work than that. See `reduce`.
  isReduced?: boolean
  // The text of another models.yaml.
  modelConfig?: string
  // The text of another workspace.yaml.
  workspaceConfig?: string
  // Replaces the services of dispatch, all together.
  bindServices?: (platform: Platform) => CognitiveServices
  // Replaces the embedding profile for M3 only, so that a test can index without loading a model.
  encoder?: EmbeddingModel
  // Replaces the REST API of GitHub.
  github?: GitHubReader
  // Another address of that API.
  gitHubUrl?: string
  sourcesPolicy?: Partial<SourcesPolicy>
  // What this process will start, for the status. Without it the status says that nothing runs here, which is true for
  // everything but the command that serves.
  backgroundWork?: BackgroundWork
  // What the workspace says about this process, for a replay or a demonstration. An ordinary live run unless it is set.
  session?: WorkspacePorts["session"]
}

export type Investigations = {
  runtime: Runtime
  // Trace across runs, from a Ticket to its sources and from its resolution to what came of it.
  reader: TraceReader
  // One attempt at explicit seeds, in this process. Repeating it with the same ID continues the same task.
  investigate(taskId: Id, seeds: BeliefRef[], stop?: AbortSignal): Promise<void>
  // M5: checks what guidance replaced and a random sample. Started by the command that serves.
  maintenance: MaintenanceRuntime
  // What M5 checked, checks and will check.
  maintenanceTasks(): Promise<MaintenanceTask[]>
}

// Core is ready when its database answers. Memory is ready when its database answers, holds its extensions and has been
// migrated. The application is ready only with both and with a usable sign-in. Core cognition does not depend on Memory: commits, exact reads and
// dispatch keep working while Memory is down, and search then reports the projection as not ready.
export type Readiness = {
  ready: boolean
  core: { ready: boolean; database: "reachable" | "unreachable" }
  memory: MemoryReadiness
  // Whether people can sign in and one of them is or can become an Admin. Otherwise what an operator has to correct. It
  // names settings and no value. A server that waits for its first setup is ready, so that somebody can finish it.
  // `unknown` means that the Core database did not answer.
  auth: { ready: boolean; problems: string[]; state: "configured" | "setup_required" | "misconfigured" | "unknown" }
}

export type Application = Platform & {
  // The Providers of M2. Each delivery is a run of its own.
  ingestion: Ingestion
  // Built-in collection of merged pull requests and of documents, which it delivers through `ingestion`.
  sources: Sources
  // Polls `sources`. Started by the command that serves.
  collection: PeriodicTrigger
  // M6: Tickets, their discussion and resolution, and what a feed or an inbox reads.
  interaction: Interaction
  // M6: the topic catalog.
  topics: Topics
  // What workspace.yaml says: the ID and the first name of the workspace, and the preset members with their groups.
  directory: Directory
  // Which model each role uses and with which key. `readiness` tells what they lack at this moment.
  modelSettings: ModelSettings
  // Versioned settings and their secrets. Each owner defines its own area.
  settings: SettingsService
  // Stands before every paid model call of every process that uses this database.
  paidCalls: PaidCallControl
  identity: IdentityService
  // The HTTP operations of `contracts/http`.
  api: Hono
  // The Core database.
  database: Database
  // The Memory database of M3, with its own pool, migrations and lifetime.
  memoryStorage: MemoryStorage
  readiness(): Promise<Readiness>
  // Keeps the projection in step with the Commit Log in the background. Started by the commands that serve.
  projections: PeriodicTrigger
  // Hands resolutions to the Human Provider in the background. Started by the command that serves.
  resolutions: PeriodicTrigger
  investigations: Investigations
  // Stop the runs first. Ends in bounded time, also if an abandoned call still holds a model.
  close(): Promise<void>
}

const investigatingRoles = (isChallenged: boolean): InvestigatingRole[] => (isChallenged ? [ActorKind.Investigator, ActorKind.Skeptic] : [ActorKind.Investigator])

// The one place that builds the application. It migrates both databases, creates every service once and starts nothing.
// The Core database must migrate, or nothing starts. The Memory database is created if its server lacks it. If it
// cannot be prepared, the application still starts without it, says so, and the projection sync tries again.
export async function compose(config: Config, options: CompositionOptions): Promise<Application> {
  const { log, clock = systemClock, settings = DEFAULT_SETTINGS } = options
  const modelCatalog = parseModelCatalog(options.modelConfig ?? (await Bun.file(MODELS_FILE).text()))
  const directory = toDirectory(Bun.YAML.parse(options.workspaceConfig ?? (await Bun.file(WORKSPACE_FILE).text())))
  await migrateDatabase(config.databaseUrl, MIGRATIONS_FOLDER)
  const database = openDatabase(config.databaseUrl, settings.databaseCallMs)
  const memoryStorage = createMemoryStorage(config.memoryDatabaseUrl, MEMORY_MIGRATIONS_FOLDER, settings.databaseCallMs)
  try {
    const { created } = await memoryStorage.prepare()
    if (created) log("memory_database_created")
  } catch (error) {
    log("memory_unavailable", toFailure(error))
  }
  const stores = createCanonicalStores(database)
  const traces = createPostgresTraceStore(database)
  const now = () => clock.now()
  const core = createCognitiveCore({ ...stores, now })
  const vault = config.settingsKey ? createVault(config.settingsKey) : null
  const settingsService = createSettings({ store: createSettingsStore(database), vault, clock, log })
  const runtimeSettings = createRuntimeSettings({
    settings: settingsService,
    initial: { ...settings, syncEveryMs: options.sourcesPolicy?.syncEveryMs ?? DEFAULT_SOURCES_POLICY.syncEveryMs, investigates: true, checksGuidance: true },
    isReduced: options.isReduced ?? false,
    mode: options.backgroundWork ?? null,
  })
  // The credential of GitHub (#97). GITHUB_TOKEN counts only until the first version is stored.
  const gitHubCredential = defineGitHubCredential(settingsService)
  const takenOver = await importGitHubToken(gitHubCredential, process.env.GITHUB_TOKEN)
  if (takenOver === "not_stored") log("github_token_not_stored", { missing: "SETTINGS_ENCRYPTION_KEY" })
  if (takenOver === "present" && process.env.GITHUB_TOKEN?.trim()) log("environment_ignored", { area: "github", variables: ["GITHUB_TOKEN"], note: "The settings hold the token. Change it there" })
  const paidCalls = createPaidCallControl(database)
  const modelSettings = createModelSettings({ catalog: modelCatalog, settings: settingsService, environment: process.env, endpoints: config.modelEndpoints, canStoreKeys: Boolean(config.settingsKey), log })
  await modelSettings.importEnvironment()
  const { problems } = await modelSettings.readiness()
  const missingSecrets = [...new Set(problems.flatMap(problem => (problem.code === "key_missing" ? [problem.variable] : [])))]
  const { embedding, concurrentCalls } = modelCatalog.config
  const models = createModelsFrom(modelSettings, { embedding, concurrentCalls, missingSecrets }, paidCalls)
  if (missingSecrets.length > 0) log("missing_secrets", { variables: missingSecrets })
  const paidWork: PaidWork = {
    isPaused: async () => (await paidCalls.state()).isPaused,
    configurationVersion: async () => (await modelSettings.readiness()).version,
  }
  const memory = createMemory({
    canonical: core,
    store: createProjectionStore(memoryStorage.database),
    encoder: options.encoder ?? models.embedding,
    clock,
  })
  const platform: Platform = { clock, core, models, memory }
  const recorderOf = (run: RecordedRun) => createTraceRecorder({ store: traces, now }, run)
  const ingestion = createIngestion({
    lifecycle: core,
    gateway: models.generation(ActorKind.Provider),
    runner: createRunner({ clock, log, graceMs: settings.graceMs, recorderOf }),
    now,
  })
  const topics = createTopics({
    store: createTopicStore(database),
    tickets: { tagged: (tagIds, personId) => interaction.tagged(tagIds, personId) },
    headsOf: stores.catalog.headsOf,
    clock,
    activeAt: settings.topicActiveAt,
  })
  const interaction = createInteraction({
    store: createInteractionStore(database),
    tagsOf: ({ record, approval }) => topics.bind(topicsOf(record, approval.disposition.candidate.output)),
    beliefs: core,
    deliver: ingestion.human.deliver,
    clock,
    attempts: settings.attempts,
    retryDelayMs: settings.retryDelayMs,
    leaseMs: settings.handoffLeaseMs,
    paidWork,
  })
  const sources = createSources({
    store: createIntakeStore(database),
    github: options.github ?? createGitHubReader({ token: () => readGitHubToken(gitHubCredential), apiUrl: options.gitHubUrl, now }),
    ingestion,
    canonical: core,
    clock,
    log,
    policy: options.sourcesPolicy,
    findings: interaction,
    paidWork,
    credentialVersion: async () => (await gitHubCredential.current()).version,
    syncEveryMs: async () => (await runtimeSettings.policies()).syncEveryMs,
  })
  const polling = createPeriodicTrigger(clock, SOURCES_POLL_MS, () => sources.poll())
  let collectionStopped: Promise<void> | null = null
  const collection: PeriodicTrigger = {
    start: () => polling.start(),
    // Ends in bounded time and once for all, so that `serve` can stop it beside the runs and `close` again.
    stop() {
      const late = new OperationError(OperationErrorCode.Timeout, "Collection did not stop in time")
      const stopped = Promise.all([sources.stop(), polling.stop()]).then(() => {})
      return (collectionStopped ??= within(clock, stopTimeOf(settings), stopped, late).catch(() => log("collection_not_stopped")))
    },
  }
  const projections = maintainProjections(memory, memoryStorage, clock, log, settings)
  const resolutions = handResolutionsOver(interaction, clock, log, settings)

  // Only `serve` syncs in the background, so the projection is synchronized beside each wait before an investigation. The
  // wait stays the one bounded wait of M3: it ends when the index is there or when its time is up, whatever the sync does.
  const syncingMonitor: ProjectionMonitor = {
    async waitFor(watermark, timeoutMs, signal) {
      const waited = new AbortController()
      void projections.syncUntil(waited.signal)
      try {
        return await memory.read.waitFor(watermark, timeoutMs, signal)
      } finally {
        waited.abort()
      }
    },
  }

  function connect(services: CognitiveServices): Investigations {
    const { reviewer, publisher, tickets, skeptic = null, monitor = syncingMonitor } = services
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
      const origins = await Promise.all(seeds.map(seed => stores.log.findCommitOf(seed)))
      const watermarks = origins.map(origin => {
        if (origin.status === ReadStatus.Ok) return origin.value.watermark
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
      paidWork,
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
        paidWork,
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

  function defaultServices(): CognitiveServices {
    const skepticPorts = { read: memory.read, gateway: models.generation(ActorKind.Skeptic) }
    const reviewer = createCandidateReviewer(skepticPorts)
    return { reviewer, skeptic: createSkeptic({ ...skepticPorts, topics }), publisher: interaction, tickets: interaction }
  }

  const { identity, people, members, groups, signIn } = await identify(options.identity ?? { kind: "unconfigured", problems: ["No identity was chosen"] })

  type Identified = { identity: IdentityService; people: People; members: Members | null; groups: Groups | null; signIn: SignInSettingsPorts | null }
  async function identify(option: IdentityOption): Promise<Identified> {
    const preset = { people: presetPeople(directory), members: null, groups: null, signIn: null }
    if (option.kind === "simulated") return { ...preset, identity: simulatedIdentity(preset.people) }
    if (option.kind === "unconfigured") return { ...preset, identity: unconfiguredIdentity(option.problems) }
    // Accounts (#86).
    const { auth, issuer } = option
    const signInSettings = defineSignInSettings(settingsService)
    const membersOf = (policy: PolicyOf) => createMembers({ store: createMemberStore(database, policy), clock })
    const policy: PolicyOf = read => policyOf(signInSettings, read)
    const members = membersOf(policy)
    const groups = createGroups({ store: createGroupStore(database), clock })
    const people = memberPeople({ members, groups, participants: interaction.participants, preset: directory })
    // Another domain than before cuts off everybody of the earlier one. Their sessions go for good, so that the earlier
    // domain brings none back.
    const sessionStore = createSessionStore(database)
    const domain = (await policy()).allowedDomain ?? auth.legacy.signIn?.allowedDomain
    const count = domain ? await sessionStore.removeOutside(domain) : 0
    if (count > 0) log("sessions_ended", { count, reason: "The allowed domain does not cover these accounts" })

    const adminProblem = (assumed: MemberPolicy) => membersOf(async () => assumed).adminProblem()
    const problems = [...(await takeOverEnvironment({ settings: signInSettings, legacy: auth.legacy, canStore: vault !== null, adminProblem, log })), ...auth.problems]
    if (!auth.config || problems.length > 0) return { identity: unconfiguredIdentity(problems), people, members, groups, signIn: null }

    // Sign-in with Google (#85), its first setup and its replacement (#94).
    const { publicOrigin, sessionSecret } = auth.config
    const callbackUrl = publicOrigin + CALLBACK_PATH
    const provider = createGoogleIdentityProvider({ issuer, redirectUri: callbackUrl })
    const changes = vault && createSignInChanges({ store: createChangeStore(database), tokens: createSetupTokens(sessionSecret), vault, clock })
    const identity = createSignIn({
      provider,
      members,
      sessions: createSessions({ store: sessionStore, tokens: createSessionTokens(sessionSecret), clock }),
      settings: signInSettings,
      changes,
      activate: createActivate(database, policy),
      seal: createSeal(sessionSecret, "sign-in attempt v1"),
      clock,
      log,
      publicOrigin,
    })
    return { identity, people, members, groups, signIn: { settings: signInSettings, changes, provider, clock, callbackUrl } }
  }

  // Setup, personal welcome and status (#88).
  const processFacts: ProcessFacts = {
    startedAt: clock.now(),
    backgroundWork: options.backgroundWork ?? null,
    models: () => modelSettings.readiness(),
    hasGitHubToken: async () => (await gitHubTokenState(gitHubCredential)).isSet,
    areSourcesHalted: () => sources.isHalted(),
    areConclusionsHalted: () => interaction.isHalted(),
    isInvestigationHalted: () => investigations.runtime.isHalted(),
  }
  const records = createOperationalRecords(database, async () => {
    const { skepticDiscovery, allowance } = await runtimeSettings.policies()
    return { roles: investigatingRoles(skepticDiscovery), allowance }
  })
  const setup = createSetupService({ workspaceId: directory.workspace.id, store: createSetupStore(database), records, people, process: processFacts, now })
  const probe = async () => {
    const [core, memory] = await Promise.all([probeDatabase(database.db), memoryStorage.probe()])
    return { core, memory }
  }

  const investigations = connect(options.bindServices?.(platform) ?? defaultServices())
  const status = createStatusHandlers({
    records,
    probe,
    process: processFacts,
    control: async () => {
      const [{ isPaused }, { investigates }] = await Promise.all([paidCalls.state(), runtimeSettings.policies()])
      return { arePaidCallsPaused: isPaused, isInvestigating: investigates }
    },
    now,
  })
  const workspace = defineWorkspace(settingsService, directory.workspace)

  // One application service per group of operations.
  const api = createApi(
    API_OPERATIONS,
    {
      // The versions of all settings and who changed them (#93). What a setting means stands with its owner.
      ...createSettingsHandlers(settingsService),
      // The client at Google and the domain (#94).
      ...createSignInSettingsHandlers(signIn),
      // The models of the roles, their keys and what they used (#96).
      ...createModelHandlers({ models: modelSettings, checker: createEndpointChecker(), records: createModelCallRecords(database), isCharged: model => !runsLocally(model), now }),
      // Members (#86).
      ...createMemberHandlers({ people, members }),
      // Workspace and groups (#95).
      ...createOrganizationHandlers({ workspaceId: directory.workspace.id, workspace, people, groups }),
      // Setup and personal welcome (#88).
      ...setup.handlers,
      // What helps a member next. The assistant itself is planned (#103).
      ...createGuidanceHandlers({
        setup: setup.handlers,
        countUnread: async personId => (await interaction.count({ personId, unread: true, delivery: "notify" })).total,
        documents: () => sources.supported().documents,
      }),
      // Status (#88), and what each feature offers to the caller (#92).
      ...status,
      // Background work and its settings (#98).
      ...runtimeSettings.handlers,
      ...createRuntimeHandlers({
        status: status.getStatus,
        records,
        tasks: createTaskReaders({ sources, interaction, investigations: createInvestigationTasks(database), maintenance: investigations.maintenanceTasks, catalog: stores.catalog }),
        sources,
        paidCalls,
        investigations: investigations.runtime,
        maintenance: investigations.maintenance,
        projection: projections.health,
        models: processFacts.models,
        policies: runtimeSettings.policies,
        startedAt: processFacts.startedAt,
        mode: processFacts.backgroundWork,
        log,
        now,
      }),
      ...createWorkspaceHandlers({
        workspace: async () => ({ id: directory.workspace.id, name: (await workspace.current()).values.name }),
        people,
        authentication: identity.authentication,
        welcome: setup.welcome,
        interaction,
        topics,
        canonical: core,
        clock,
        session: options.session ?? { mode: ExecutionMode.Live, note: null },
      }),
      ...createEvidenceHandlers({
        canonical: core,
        catalog: stores.catalog,
        log: stores.log,
        traces,
        interaction,
        findings: createFindingViews({ interaction, topics }),
        topics: createTopicSearch(topics),
        intake: createIntakeActivity(sources),
        captures: sources,
      }),
      ...createTopicHandlers(topics),
      // Repositories and documents (#87).
      ...createIntakeService({
        sources,
        tickets: interaction,
        tokenState: () => gitHubTokenState(gitHubCredential),
        hasModelKey: async () => {
          const { isMissing, isHalted } = modelOf(await modelSettings.readiness(), [ActorKind.Provider])
          return !isMissing && !isHalted
        },
        now,
      }),
      // The credential of GitHub (#97).
      ...createGitHubSettingsHandlers({ credential: gitHubCredential, sources, now, log }),
    },
    { log, authenticate: identity.authenticate, exchanges: { operations: AUTH_EXCHANGES, handlers: identity.exchanges }, publicOrigin: identity.publicOrigin, mode: options.session?.mode, document: openApi },
  )

  return {
    ...platform,
    directory,
    settings: settingsService,
    modelSettings,
    paidCalls,
    identity,
    api,
    ingestion,
    sources,
    collection,
    interaction,
    topics,
    database,
    memoryStorage,
    async readiness() {
      const [core, memoryReadiness] = await Promise.all([probeDatabase(database.db), memoryStorage.probe()])
      const auth = await authReadiness(identity, core.ready)
      return {
        ready: core.ready && memoryReadiness.ready && auth.ready,
        core: { ready: core.ready, database: core.database },
        memory: memoryReadiness,
        auth,
      }
    },
    projections,
    resolutions,
    investigations,
    async close() {
      const late = new OperationError(OperationErrorCode.Timeout, "It did not close in time")
      await Promise.all([
        within(clock, settings.graceMs, projections.stop(), late).catch(() => log("projections_not_stopped")),
        collection.stop(),
        within(clock, settings.graceMs, resolutions.stop(), late).catch(() => log("resolutions_not_stopped")),
      ])
      await within(clock, settings.graceMs, models.close(), late).catch(() => log("models_not_closed"))
      // A pool of Bun 1.3.11 that lost connections can ignore its own timeout and never close. Its limits are real time,
      // whatever the clock says.
      await Promise.all([
        within(systemClock, settings.databaseCloseMs, database.close(), late).catch(() => log("database_not_closed")),
        within(systemClock, settings.databaseCloseMs, memoryStorage.close(), late).catch(() => log("memory_database_not_closed")),
      ])
    },
  }
}

// Reads the database only if it answered a moment ago, and never waits long for it.
async function authReadiness(identity: IdentityService, isDatabaseReady: boolean): Promise<Readiness["auth"]> {
  const unknown: Readiness["auth"] = { ready: false, problems: [], state: "unknown" }
  if (!isDatabaseReady) return unknown
  const late = new OperationError(OperationErrorCode.Timeout, "The state of the sign-in could not be read in time")
  const found = await within(systemClock, AUTH_PROBE_MS, identity.state(), late).catch(() => null)
  if (!found) return unknown
  const { isSetupRequired, problems } = found
  return { ready: problems.length === 0, problems, state: problems.length > 0 ? "misconfigured" : isSetupRequired ? "setup_required" : "configured" }
}

// Catches the projection up on every tick and recomputes clusters at most every `clusterMs` once they are published. A
// failure is logged with its code only, once per run of failures, and retried on the next tick. The checkpoint never
// passes a commit that failed.
function maintainProjections(
  memory: Memory,
  storage: Pick<MemoryStorage, "prepare">,
  clock: Clock,
  log: Log,
  { projectionSyncMs, clusterMs }: Settings,
) {
  let stopping = new AbortController()
  let running: Promise<void> | null = null
  let clusteredAt = -Infinity
  let failing: OperationErrorCode | "defect" | null = null
  const health: Omit<Health, "isFailing"> = { lastSuccessAt: null, lastFailure: null }
  let clusterFailing: string | null = null
  const tick = async () => {
    try {
      // Once it has succeeded, this returns at once. Until then, every tick tries to prepare the Memory database again.
      await storage.prepare()
      const report = await memory.sync.catchUp({ signal: stopping.signal })
      if (report.applied > 0 || report.activated) log("projection_synced", report)
      failing = null
      health.lastSuccessAt = clock.now().toISOString()
    } catch (error) {
      const { code } = toFailure(error)
      // Once per run of failures, so that a lasting outage does not flood the log.
      if (failing !== code && !stopping.signal.aborted) log("projection_sync_failed", { code })
      failing = code
      health.lastFailure = { at: clock.now().toISOString(), code: code === "defect" ? OperationErrorCode.Unavailable : code }
    }
    if (clock.now().getTime() - clusteredAt < clusterMs || stopping.signal.aborted) return
    const started = clock.now().getTime()
    try {
      // Until something is published, the next tick tries again, so membership is ready soon after the first activation.
      if ((await memory.clusters.refresh()).status === ProjectionStatus.Ready) clusteredAt = started
      clusterFailing = null
    } catch (error) {
      const { code } = toFailure(error)
      if (clusterFailing !== code && !stopping.signal.aborted) log("cluster_refresh_failed", { code })
      clusterFailing = code
    }
  }
  // The timer and an investigation can both ask for a sync. One at a time is enough for the process.
  const sync = () => {
    if (stopping.signal.aborted) return Promise.resolve()
    running ??= tick().finally(() => {
      running = null
    })
    return running
  }
  const trigger = createPeriodicTrigger(clock, projectionSyncMs, sync)
  let callOff = () => {}
  return {
    // Of this process since its start.
    health: (): Health => ({ ...health, isFailing: failing !== null }),
    // Syncs at once and again after every interval until `done` aborts, so that one failure does not leave a waiting run
    // without an index. A sync that is already running may have read the Commit Log too early, so another one follows it.
    // One that still runs at the end goes on, and later reads use what it brings. It never rejects: a failure is logged
    // like that of any other tick.
    async syncUntil(done: AbortSignal): Promise<void> {
      await running
      while (!done.aborted && !stopping.signal.aborted) {
        await sync()
        await pause(clock, projectionSyncMs, done)
      }
    },
    // The first tick comes one interval after the start, so a process that is stopped at once has nothing to settle.
    start() {
      stopping = new AbortController()
      callOff = clock.after(projectionSyncMs, () => trigger.start())
    },
    async stop() {
      callOff()
      stopping.abort(new OperationError(OperationErrorCode.Cancelled, "The application is stopping"))
      await trigger.stop()
      await running
    },
  }
}

// A failure is logged once per run of failures. What it left behind is due again when its lease runs out.
function handResolutionsOver(interaction: Interaction, clock: Clock, log: Log, { pollMs }: Settings): PeriodicTrigger {
  let stopping = new AbortController()
  let failing: string | null = null
  let wasHalted = false
  const trigger = createPeriodicTrigger(clock, pollMs, async () => {
    try {
      for (const { ticketId, admission } of await interaction.processResolutions(stopping.signal)) {
        log("resolution_processed", { ticketId, status: admission?.status ?? "pending" })
      }
      const isHalted = interaction.isHalted()
      if (isHalted && !wasHalted) {
        log("resolutions_halted", { code: OperationErrorCode.Misconfigured, action: "Correct the model configuration. What waits then goes on by itself" })
      }
      wasHalted = isHalted
      failing = null
    } catch (error) {
      const { code } = toFailure(error)
      if (failing !== code && !stopping.signal.aborted) log("resolutions_not_processed", { code })
      failing = code
    }
  })
  return {
    start() {
      stopping = new AbortController()
      trigger.start()
    },
    async stop() {
      stopping.abort()
      await trigger.stop()
    },
  }
}

const toFailure = (error: unknown) =>
  error instanceof OperationError ? error.toFailure() : { code: "defect" as const, message: "Unexpected failure" }

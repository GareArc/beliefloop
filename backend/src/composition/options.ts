import type { Hono } from "hono"
import type {
  BeliefRef,
  CandidateReviewer,
  CanonicalReader,
  CommitFeed,
  EmbeddingModel,
  Id,
  Investigator,
  LifecycleManager,
  OpenTicketReader,
  ProjectionMonitor,
  TicketPublisher,
  TicketReader,
  TraceReader,
} from "@beliefloop/contracts"
import type { IdentityService } from "../application/identity"
import type { WorkspacePorts } from "../application/workspace"
import type { GoogleOptions } from "../infrastructure/google/identity-provider"
import type { ModelDefaults, Models, ProviderRegistry } from "../infrastructure/models"
import { CALL_LIMIT_MS, type Database } from "../infrastructure/postgres/database"
import type { MemoryReadiness, MemoryStorage } from "../infrastructure/postgres/memory-database"
import type { PaidCallControl } from "../infrastructure/postgres/paid-call-gate"
import type { Audit } from "../modules/audit"
import type { Ingestion } from "../modules/ingestion"
import type { Interaction } from "../modules/interaction"
import type { Memory } from "../modules/memory"
import type { ModelSettings } from "../modules/models"
import type { Notifications } from "../modules/notifications"
import type { SettingsService } from "../modules/settings"
import type { GitHubReader, Sources, SourcesPolicy } from "../modules/sources"
import type { Topics } from "../modules/topics"
import type { BatchPolicy, ExplorationPolicy, SeedAllowance } from "../runtime/batches"
import type { CandidatePolicy } from "../runtime/candidates"
import type { InvestigationLimits } from "../runtime/investigation"
import type { MaintenanceLimits, MaintenancePolicy, MaintenanceRuntime } from "../runtime/maintenance"
import type { MaintenanceTask } from "../runtime/maintenance-tasks"
import type { PeriodicTrigger } from "../runtime/periodic"
import type { ReviewLimits } from "../runtime/review"
import type { Runtime } from "../runtime/runtime"
import type { Clock } from "../shared/clock"
import type { AuthSettings, BackgroundWork } from "../shared/config"
import type { Log } from "../shared/log"
import type { Directory } from "../shared/workspace"

// What the application is built from and what it consists of. The parts of this folder build it, and `../composition.ts`
// is the only entry to them.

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
  // What the model settings start with instead of DEFAULT_MODELS.
  modelDefaults?: ModelDefaults
  // Replaces the providers of models that this version supports.
  modelProviders?: ProviderRegistry
  // The text of another workspace.yaml.
  workspaceConfig?: string
  // Replaces the services of dispatch, all together.
  bindServices?: (platform: Platform) => CognitiveServices
  // Replaces the chosen embedding for M3 only, so that a test can index without loading a model.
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
  // Who did what to the administration. An operator at the command line leaves a record too.
  audit: Audit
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
  // The personal inboxes, and what fills them in the background. Started by the command that serves.
  notifications: Notifications
  deliveries: PeriodicTrigger
  investigations: Investigations
  // Ends the answers of the assistant that a dead process left behind. Started by the command that serves. A stop also ends
  // the answers that this process writes, and it answers no question after it.
  assistance: PeriodicTrigger
  // Stop the runs first. Ends in bounded time, also if an abandoned call still holds a model.
  close(): Promise<void>
}

// How long whatever works in the background may take to stop.
//
// A stop of the application takes at most this time, in which the runs and collection stop beside each other, one grace
// period for the models and `databaseCloseMs` for the pool. Keep `stop_grace_period` in compose.yaml longer than that, or
// Docker kills the process first.
export const stopTimeOf = ({ graceMs }: Pick<Settings, "graceMs">) => 3 * graceMs

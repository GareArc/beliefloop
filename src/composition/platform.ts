import { fileURLToPath } from "node:url"
import { explain } from "../application/audit"
import { defineGitHubCredential, importGitHubToken } from "../application/github-settings"
import { createRuntimeSettings } from "../application/runtime"
import { createRequestScope } from "../infrastructure/http/request-scope"
import { createCliModels, createModelsFrom } from "../infrastructure/models"
import { createAuditReader, createAuditStore } from "../infrastructure/postgres/audit-store"
import { createCanonicalStores } from "../infrastructure/postgres/canonical-stores"
import { migrateDatabase, openDatabase } from "../infrastructure/postgres/database"
import { isSingleUser } from "../infrastructure/postgres/member-store"
import { createMemoryStorage } from "../infrastructure/postgres/memory-database"
import { createPaidCallControl } from "../infrastructure/postgres/paid-call-gate"
import { createProjectionStore } from "../infrastructure/postgres/projection-store"
import { createSettingsStore } from "../infrastructure/postgres/settings-store"
import { createPostgresTraceStore } from "../infrastructure/postgres/trace-store"
import { createVault } from "../infrastructure/secrets"
import { createAudit } from "../modules/audit"
import { createCognitiveCore } from "../modules/cognitive-core"
import { createMemory } from "../modules/memory"
import { createModelSettings, type ModelRole, parseModelCatalog } from "../modules/models"
import { createSettings } from "../modules/settings"
import { DEFAULT_SOURCES_POLICY } from "../modules/sources"
import { systemClock } from "../shared/clock"
import type { Config } from "../shared/config"
import type { PaidWork } from "../shared/paid-work"
import { toDirectory } from "../shared/workspace"
import { toFailure } from "./background"
import { type CompositionOptions, DEFAULT_SETTINGS } from "./options"

// Taken from the entry of the bundle or from src/, which both sit one level below the root.
export type Assets = { migrations: URL; memoryMigrations: URL; models: URL; workspace: URL }

// Both databases, the canonical store, the settings and the models: what every other part rests on. The Core database must
// migrate, or nothing starts. The Memory database is created if its server lacks it. If it cannot be prepared, the
// application still starts without it, says so, and the projection sync tries again.
export async function createPlatform(config: Config, options: CompositionOptions, assets: Assets) {
  const { log, clock = systemClock, settings = DEFAULT_SETTINGS } = options
  const modelCatalog = parseModelCatalog(options.modelConfig ?? (await Bun.file(assets.models).text()))
  const directory = toDirectory(Bun.YAML.parse(options.workspaceConfig ?? (await Bun.file(assets.workspace).text())))
  await migrateDatabase(config.databaseUrl, fileURLToPath(assets.migrations))
  const database = openDatabase(config.databaseUrl, settings.databaseCallMs)
  const memoryStorage = createMemoryStorage(config.memoryDatabaseUrl, fileURLToPath(assets.memoryMigrations), settings.databaseCallMs)
  try {
    const { created } = await memoryStorage.prepare()
    if (created) log("memory_database_created")
  } catch (error) {
    log("memory_unavailable", toFailure(error))
  }
  const stores = createCanonicalStores(database)
  const traces = createPostgresTraceStore(database)
  const core = createCognitiveCore({ ...stores, now: () => clock.now() })
  const vault = config.settingsKey ? createVault(config.settingsKey) : null
  // Who did what to the administration (#123).
  const requests = createRequestScope()
  const audit = createAudit({ store: createAuditStore(database), clock, log, correlationId: requests.id, explain })
  const settingsService = createSettings({ store: createSettingsStore(database), vault, clock, log, correlationId: requests.id })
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
  const paidCalls = createPaidCallControl(database, audit)
  const cliModels = createCliModels({ isSingleUser: () => isSingleUser(database) })
  const modelSettings = createModelSettings({ catalog: modelCatalog, settings: settingsService, environment: process.env, endpoints: config.modelEndpoints, canStoreKeys: Boolean(config.settingsKey), checkInstallation: cliModels.problemOf, log })
  await modelSettings.importEnvironment()
  const { problems } = await modelSettings.readiness()
  const missingSecrets = [...new Set(problems.flatMap(problem => (problem.code === "key_missing" ? [problem.variable] : [])))]
  const { embedding, concurrentCalls } = modelCatalog.config
  const models = createModelsFrom(modelSettings, { embedding, concurrentCalls, missingSecrets }, paidCalls, cliModels)
  if (missingSecrets.length > 0) log("missing_secrets", { variables: missingSecrets })
  for (const problem of problems) {
    if (problem.code === "installation_unavailable") log("command_line_model_unavailable", { role: problem.role, installation: problem.installation, reason: problem.reason })
  }
  // Each role has a model and a key of its own, so each kind of work goes by those of the role that it calls.
  const paidWorkOf = (role: ModelRole): PaidWork => ({
    isPaused: async () => (await paidCalls.state()).isPaused,
    configuration: () => modelSettings.configurationOf(role),
  })
  const memory = createMemory({
    canonical: core,
    store: createProjectionStore(memoryStorage.database),
    encoder: options.encoder ?? models.embedding,
    clock,
  })
  return { log, clock, settings, directory, database, memoryStorage, stores, traces, core, vault, requests, audit, auditReader: createAuditReader(database), settingsService, runtimeSettings, gitHubCredential, paidCalls, modelSettings, models, paidWorkOf, memory }
}
// What the other parts take from it. Each one names the fields that it needs.
export type Foundation = Awaited<ReturnType<typeof createPlatform>>

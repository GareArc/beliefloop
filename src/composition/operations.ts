import { createGuidanceHandlers } from "../application/guidance"
import { gitHubTokenState } from "../application/github-settings"
import type { People } from "../application/people"
import { createRuntimeHandlers, createTaskFinder, createTaskReaders } from "../application/runtime"
import { createSetupService } from "../application/setup"
import { createStatusHandlers, type ProcessFacts } from "../application/status"
import { probeDatabase } from "../infrastructure/postgres/database"
import { createDispatchStore } from "../infrastructure/postgres/dispatch-store"
import { createInvestigationOrigins, createInvestigationTasks, createOperationalRecords, createScheduleRecords, createTaskRuns } from "../infrastructure/postgres/operational-records"
import { createSetupStore } from "../infrastructure/postgres/setup-store"
import type { Cognition } from "./cognition"
import { investigatingRoles } from "./investigations"
import type { CompositionOptions, Investigations } from "./options"
import type { Foundation } from "./platform"

export type OperationsParts = Pick<Foundation, "clock" | "log" | "settings" | "directory" | "database" | "memory" | "memoryStorage" | "stores" | "traces" | "runtimeSettings" | "gitHubCredential" | "paidCalls" | "modelSettings"> &
  Pick<Cognition, "sources" | "interaction" | "projections"> & { people: People; investigations: Investigations; backgroundWork: CompositionOptions["backgroundWork"] }

// How the server is doing and what an operator can do about it (#88, #98): status, setup, guidance and the runtime.
export function createOperations({ clock, log, settings, directory, database, memory, memoryStorage, stores, traces, runtimeSettings, gitHubCredential, paidCalls, modelSettings, sources, interaction, projections, people, investigations, backgroundWork }: OperationsParts) {
  const now = () => clock.now()
  const processFacts: ProcessFacts = {
    startedAt: now(),
    backgroundWork: backgroundWork ?? null,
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
  const status = createStatusHandlers({
    records,
    async probe() {
      const [core, memory] = await Promise.all([probeDatabase(database.db), memoryStorage.probe()])
      return { core, memory }
    },
    process: processFacts,
    async control() {
      const [{ isPaused }, { investigates }] = await Promise.all([paidCalls.state(), runtimeSettings.policies()])
      return { arePaidCallsPaused: isPaused, isInvestigating: investigates }
    },
    now,
  })
  const scheduleRecords = createScheduleRecords(database)
  const taskPorts = { sources, interaction, investigations: createInvestigationTasks(database), maintenance: investigations.maintenanceTasks, catalog: stores.catalog }
  return {
    welcome: setup.welcome,
    handlers: {
      ...setup.handlers,
      ...createGuidanceHandlers({
        setup: setup.handlers,
        countUnread: async personId => (await interaction.count({ personId, unread: true, delivery: "notify" })).total,
        documents: () => sources.supported().documents,
      }),
      ...status,
      ...runtimeSettings.handlers,
      ...createRuntimeHandlers({
        status: status.getStatus,
        records,
        tasks: createTaskReaders(taskPorts),
        findTask: createTaskFinder({ ...taskPorts, investigationOrigin: createInvestigationOrigins(database) }),
        details: { runs: createTaskRuns(database), sources, interaction, traces, catalog: stores.catalog },
        schedule: {
          intervals: { projectionMs: settings.projectionSyncMs, investigationMs: settings.pollMs, guidanceMs: settings.maintenance.pollMs },
          retries: { attempts: settings.attempts, delayMs: settings.retryDelayMs },
          allowance: async now => scheduleRecords.allowance(now, (await runtimeSettings.policies()).allowance),
          lastExploration: () => createDispatchStore(database).lastExploration(),
          lastCommit: scheduleRecords.lastCommit,
          // Without a wait: it asks each index where it is.
          progress: () => memory.read.waitFor(0, 0),
        },
        sources,
        paidCalls,
        investigations: investigations.runtime,
        maintenance: investigations.maintenance,
        checks: investigations.maintenanceTasks,
        projection: projections.health,
        models: processFacts.models,
        policies: runtimeSettings.policies,
        startedAt: processFacts.startedAt,
        mode: processFacts.backgroundWork,
        log,
        now,
      }),
    },
  }
}

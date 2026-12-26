import { audited, RUNTIME_RULES } from "../application/audit"
import { createGuidanceHandlers } from "../application/guidance"
import { gitHubTokenState } from "../application/github-settings"
import type { IdentityService } from "../application/identity"
import type { People } from "../application/people"
import { createReadinessHandlers } from "../application/readiness"
import { createRuntimeHandlers, createTaskReaders } from "../application/runtime"
import { createSetupService } from "../application/setup"
import { createStatusHandlers, type ProcessFacts } from "../application/status"
import { probeDatabase } from "../infrastructure/postgres/database"
import { createInvestigationTasks, createOperationalRecords } from "../infrastructure/postgres/operational-records"
import { createSetupStore } from "../infrastructure/postgres/setup-store"
import type { Assistant } from "../modules/assistant"
import type { Cognition } from "./cognition"
import { investigatingRoles } from "./investigations"
import type { CompositionOptions, Investigations } from "./options"
import type { Foundation } from "./platform"

export type OperationsParts = Pick<Foundation, "clock" | "log" | "directory" | "database" | "memoryStorage" | "stores" | "runtimeSettings" | "gitHubCredential" | "paidCalls" | "modelSettings" | "audit"> &
  Pick<Cognition, "sources" | "interaction" | "projections"> & { people: People; identity: Pick<IdentityService, "state">; investigations: Investigations; assistant: Assistant; backgroundWork: CompositionOptions["backgroundWork"] }

// How the server is doing and what an operator can do about it (#88, #98): status, setup, guidance and the runtime.
export function createOperations({ clock, log, directory, database, memoryStorage, stores, runtimeSettings, gitHubCredential, paidCalls, modelSettings, audit, sources, interaction, projections, people, identity, investigations, assistant, backgroundWork }: OperationsParts) {
  const now = () => clock.now()
  const processFacts: ProcessFacts = {
    startedAt: now(),
    backgroundWork: backgroundWork ?? null,
    models: () => modelSettings.readiness(),
    hasGitHubToken: async () => (await gitHubTokenState(gitHubCredential)).isSet,
    areSourcesHalted: () => sources.isHalted(),
    areConclusionsHalted: () => interaction.isHalted(),
    isInvestigationHalted: () => investigations.runtime.isHalted(),
    isAssistantHalted: () => assistant.isHalted(),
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
  const runtime = createRuntimeHandlers({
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
  })
  return {
    welcome: setup.welcome,
    handlers: {
      ...setup.handlers,
      ...createReadinessHandlers({
        inspect: setup.inspect,
        status: status.getStatus,
        models: processFacts.models,
        hasSignInProblem: async () => (await identity.state()).problems.length > 0,
      }),
      ...createGuidanceHandlers({
        setup: setup.handlers,
        countUnread: async personId => (await interaction.count({ personId, unread: true, delivery: "notify" })).total,
        documents: () => sources.supported().documents,
      }),
      ...status,
      ...runtimeSettings.handlers,
      ...audited(audit, runtime, RUNTIME_RULES),
    },
  }
}

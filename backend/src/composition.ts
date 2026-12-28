import { OperationError, OperationErrorCode } from "@beliefloop/contracts"
import { API_OPERATIONS, ApiErrorCode, AUTH_EXCHANGES, type Principal } from "@beliefloop/contracts/http"
import openApi from "@beliefloop/api/openapi.json"
import { defineWorkspace } from "./application/organization"
import { createAdministration } from "./composition/administration"
import { createAssistance } from "./composition/assistance"
import { createCognition, defaultServices } from "./composition/cognition"
import { createDiscovery } from "./composition/discovery"
import { authReadiness, identify } from "./composition/identity"
import { connectInvestigations } from "./composition/investigations"
import { createKnowledge } from "./composition/knowledge"
import { createMeasurement } from "./composition/measurement"
import { createNotificationService } from "./composition/notifications"
import { createOperations } from "./composition/operations"
import type { Application, CompositionOptions, Platform } from "./composition/options"
import { createPersonalPart } from "./composition/personal"
import { type Assets, createPlatform } from "./composition/platform"
import { createApi } from "./http/api"
import { probeDatabase } from "./infrastructure/postgres/database"
import { AuditAction, AuditTarget } from "./modules/audit"
import { systemClock, within } from "./shared/clock"
import type { Config } from "./shared/config"

export {
  type Application,
  type CognitiveCore,
  type CognitiveServices,
  type CompositionOptions,
  DEFAULT_SETTINGS,
  type IdentityOption,
  type Investigations,
  type Platform,
  type Readiness,
  type Settings,
} from "./composition/options"

// These resolve for src/ and for the bundled dist/, which sit one level below the project.
const ASSETS: Assets = {
  migrations: new URL("../db/core/migrations", import.meta.url),
  memoryMigrations: new URL("../db/memory/migrations", import.meta.url),
  models: new URL("../models.yaml", import.meta.url),
  workspace: new URL("../workspace.yaml", import.meta.url),
}

// The one place that builds the application, in the order in which its parts depend on each other. It migrates both
// databases, creates every service once and starts nothing. Each part in `composition/` says in its type what it takes.
export async function compose(config: Config, options: CompositionOptions): Promise<Application> {
  const foundation = await createPlatform(config, options, ASSETS)
  const { log, clock, settings, directory, database, memoryStorage, settingsService, core, models, memory, paidCalls, modelSettings, audit, requests } = foundation
  const cognition = createCognition(foundation, options)
  const { ingestion, sources, interaction, topics, collection, projections, resolutions } = cognition
  const identified = await identify({ ...foundation, settings: settingsService, interaction }, options.identity ?? { kind: "unconfigured", problems: ["No identity was chosen"] })
  const { identity, people } = identified
  const platform: Platform = { clock, core, models, memory }
  const investigations = connectInvestigations({ ...foundation, ...cognition }, options.bindServices?.(platform) ?? defaultServices(foundation, cognition))

  const workspace = defineWorkspace(settingsService, directory.workspace)
  const assistance = createAssistance({ ...foundation, interaction })
  const operations = createOperations({ ...foundation, ...cognition, people, identity, investigations, assistant: assistance.assistant, backgroundWork: options.backgroundWork })
  const { notifications, deliveries, handlers: personal } = createNotificationService({ ...foundation, ...cognition, ...identified })
  const refused = (principal: Principal, operation: string) =>
    audit.refused({ actor: { kind: "member", memberId: principal.memberId }, action: AuditAction.AccessRefused, target: { kind: AuditTarget.Operation, id: operation } }, ApiErrorCode.Forbidden)
  const api = createApi(
    API_OPERATIONS,
    {
      ...createKnowledge({ ...foundation, ...cognition, people, authentication: identity.authentication, welcome: operations.welcome, workspace, session: options.session }),
      ...createAdministration({ ...foundation, ...cognition, ...identified, workspace }),
      ...createDiscovery({ ...foundation, ...cognition, people }),
      ...createPersonalPart({ ...foundation, ...identified }),
      ...createMeasurement({ ...foundation, topics, people }),
      ...assistance.handlers,
      ...operations.handlers,
      ...personal,
    },
    { log, authenticate: identity.authenticate, exchanges: { operations: AUTH_EXCHANGES, handlers: identity.exchanges }, publicOrigin: identity.publicOrigin, mode: options.session?.mode, document: openApi, requests, refused },
  )

  return {
    ...platform,
    directory,
    settings: settingsService,
    modelSettings,
    paidCalls,
    audit,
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
    notifications,
    deliveries,
    investigations,
    assistance,
    async close() {
      const late = new OperationError(OperationErrorCode.Timeout, "It did not close in time")
      await Promise.all([
        within(clock, settings.graceMs, projections.stop(), late).catch(() => log("projections_not_stopped")),
        collection.stop(),
        assistance.stop(),
        within(clock, settings.graceMs, resolutions.stop(), late).catch(() => log("resolutions_not_stopped")),
        within(clock, settings.graceMs, deliveries.stop(), late).catch(() => log("notifications_not_stopped")),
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

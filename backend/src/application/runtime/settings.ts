import { ApiError, ApiErrorCode, type Handlers, type RUNTIME_OPERATIONS, type RuntimeSettings, RuntimeSettingsValues, SettingsArea } from "@beliefloop/contracts/http"
import type { CurrentSettings, Settings, SettingsService } from "../../modules/settings"
import type { BackgroundWork } from "../../shared/config"
import { metaOf } from "../settings"

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

// The part of the policies of the background work that an Admin can change. A size of 0 switches its kind off.
export type RuntimePolicies = {
  syncEveryMs: number
  investigates: boolean
  allowance: { seeds: number; internalSeeds: number }
  limits: { modelCalls: number }
  skepticDiscovery: boolean
  skepticModelCalls: number
  exploration: { everyMs: number; seeds: number }
  reviewLimits: { modelCalls: number }
  checksGuidance: boolean
  maintenance: { everyMs: number; sample: number }
  maintenanceLimits: { modelCalls: number }
}

// `sizes` tells the sizes of what is switched off.
export function valuesOf(policies: RuntimePolicies, sizes?: RuntimeSettingsValues): RuntimeSettingsValues {
  const { allowance, exploration, maintenance } = policies
  return {
    collection: { everyMinutes: policies.syncEveryMs / MINUTE_MS },
    investigation: { isEnabled: policies.investigates, beliefsPerHour: allowance.seeds, inferredBeliefsPerHour: allowance.internalSeeds, modelCalls: policies.limits.modelCalls },
    challenge: { isEnabled: policies.skepticDiscovery, modelCalls: policies.skepticModelCalls },
    exploration: { isEnabled: exploration.seeds > 0, everyHours: exploration.everyMs / HOUR_MS, beliefs: exploration.seeds || (sizes?.exploration.beliefs ?? 1) },
    review: { modelCalls: policies.reviewLimits.modelCalls },
    maintenance: {
      checksGuidance: policies.checksGuidance,
      takesSamples: maintenance.sample > 0,
      everyHours: maintenance.everyMs / HOUR_MS,
      beliefs: maintenance.sample || (sizes?.maintenance.beliefs ?? 1),
      modelCalls: policies.maintenanceLimits.modelCalls,
    },
  }
}

// Everything that is no setting stays as it is.
export function withValues<P extends RuntimePolicies>(policies: P, { collection, investigation, challenge, exploration, review, maintenance }: RuntimeSettingsValues): P {
  return {
    ...policies,
    syncEveryMs: collection.everyMinutes * MINUTE_MS,
    investigates: investigation.isEnabled,
    allowance: { ...policies.allowance, seeds: investigation.beliefsPerHour, internalSeeds: investigation.inferredBeliefsPerHour },
    limits: { ...policies.limits, modelCalls: investigation.modelCalls },
    skepticDiscovery: challenge.isEnabled,
    skepticModelCalls: challenge.modelCalls,
    exploration: { everyMs: exploration.everyHours * HOUR_MS, seeds: exploration.isEnabled ? exploration.beliefs : 0 },
    reviewLimits: { ...policies.reviewLimits, modelCalls: review.modelCalls },
    checksGuidance: maintenance.checksGuidance,
    maintenance: { ...policies.maintenance, everyMs: maintenance.everyHours * HOUR_MS, sample: maintenance.takesSamples ? maintenance.beliefs : 0 },
    maintenanceLimits: { ...policies.maintenanceLimits, modelCalls: maintenance.modelCalls },
  }
}

// Less paid work, for development: one role takes the new Seeds, few of them per hour, and nothing looks again at what is
// known without a reason. Every question still gets its final review.
export const reduce = <P extends RuntimePolicies>(policies: P): P => ({
  ...policies,
  skepticDiscovery: false,
  allowance: { ...policies.allowance, seeds: Math.min(20, policies.allowance.seeds), internalSeeds: Math.min(5, policies.allowance.internalSeeds) },
  exploration: { ...policies.exploration, seeds: 0 },
  maintenance: { ...policies.maintenance, sample: 0 },
})

const halt = <P extends RuntimePolicies>(policies: P): P => ({ ...reduce(policies), investigates: false, checksGuidance: false })

export type RuntimeSettingsPorts<P extends RuntimePolicies> = {
  settings: Pick<SettingsService, "define">
  // What applies while nothing is stored.
  initial: P
  // Whether the deployment allows no more than `reduce`.
  isReduced: boolean
  // What this process runs. Null if it runs nothing on its own.
  mode: BackgroundWork | null
}

type SettingsHandlers = Pick<Handlers<typeof RUNTIME_OPERATIONS>, "getRuntimeSettings" | "updateRuntimeSettings" | "resetRuntimeSettings">

// The schedules and limits of the work that nobody asks for. The deployment is the upper bound: it cuts what is stored, and
// changes nothing of it.
export function createRuntimeSettings<P extends RuntimePolicies>({ settings, initial, isReduced, mode }: RuntimeSettingsPorts<P>) {
  const area: Settings<RuntimeSettingsValues> = settings.define({ area: SettingsArea.Runtime, values: RuntimeSettingsValues, defaults: valuesOf(initial) })
  const bounded = (policies: P) => (isReduced ? reduce(policies) : policies)
  const policiesOf = ({ version, values }: CurrentSettings<RuntimeSettingsValues>) => bounded(version === 0 ? initial : withValues(initial, values))

  function view(found: CurrentSettings<RuntimeSettingsValues>): RuntimeSettings {
    const policies = policiesOf(found)
    return { ...metaOf(found), values: found.values, defaults: area.defaults, backgroundWork: mode ?? "unknown", effective: valuesOf(mode === "off" ? halt(policies) : policies, found.values) }
  }

  async function change({ principal, body }: { principal: { memberId: string }; body: { expectedVersion: number; validateOnly: boolean } }, values: RuntimeSettingsValues, action: "updated" | "reset") {
    const { expectedVersion, validateOnly } = body
    const input = { actor: { kind: "member" as const, memberId: principal.memberId }, expectedVersion, values, action }
    const stale = new ApiError(ApiErrorCode.Conflict, "Somebody changed these settings meanwhile. Read them again")
    if (validateOnly) {
      if ((await area.current()).version !== expectedVersion) throw stale
      return view((await area.prepare(input)).next)
    }
    const changed = await area.change(input)
    if (!changed) throw stale
    return view(changed)
  }

  const handlers: SettingsHandlers = {
    getRuntimeSettings: async () => view(await area.current()),
    updateRuntimeSettings: input => change(input, input.body.values, "updated"),
    resetRuntimeSettings: input => change(input, area.defaults, "reset"),
  }
  // The policies as they are at this moment, in every process.
  return { handlers, policies: async () => policiesOf(await area.current()) }
}

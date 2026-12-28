import {
  type GitHubTokenOutcome,
  type ModelProviderView,
  type ModelRole,
  type ModelSettings,
  OperationalState,
  type RuntimeSettings,
  type RuntimeSettingsValues,
  type SecretState,
  type SignInSettings,
  type SystemStatus,
  type VisibleRepositoryView,
  type WorkspaceView,
} from "@beliefloop/contracts/http"

export const SETTINGS_SECTIONS = ["models", "github", "sign-in", "runtime", "workspace"] as const
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

const SECTION_SET: ReadonlySet<string> = new Set(SETTINGS_SECTIONS)

export function isSettingsSection(value: string | undefined): value is SettingsSection {
  return typeof value === "string" && SECTION_SET.has(value)
}

export const ROLE_DISPLAY_NAMES: Record<ModelRole, string> = {
  provider: "Reading sources",
  investigator: "Investigator",
  skeptic: "Skeptic",
  dream: "Dream",
  assistant: "Assistant",
}

export const GITHUB_OUTCOME_TONE: Record<GitHubTokenOutcome, "success" | "danger" | "neutral" | "warning"> = {
  accepted: "success",
  refused: "danger",
  not_set: "neutral",
  no_answer: "warning",
}

export type SecretDisplayState = "set" | "unreadable" | "missing"

export function classifySecretState(state: SecretState): SecretDisplayState {
  if (!state.isReadable) return "unreadable"
  return state.isSet ? "set" : "missing"
}

export function describeModelServerChanges(previous: ModelSettings, latest: ModelSettings): string[] {
  const changes: string[] = []
  if (previous.generation.profile !== latest.generation.profile) {
    changes.push(`Default model changed from ${previous.generation.profile} to ${latest.generation.profile}`)
  }
  for (const latestRole of latest.roles) {
    const prevRole = previous.roles.find(item => item.role === latestRole.role)
    if (!prevRole || prevRole.profile !== latestRole.profile || prevRole.source !== latestRole.source) {
      const label = ROLE_DISPLAY_NAMES[latestRole.role] ?? latestRole.role
      const nextText = latestRole.source === "default" ? `Default (${latestRole.profile})` : latestRole.profile
      changes.push(`${label} is now ${nextText}`)
    }
  }
  for (const latestProvider of latest.providers) {
    const prevProvider = previous.providers.find(item => item.name === latestProvider.name)
    if (prevProvider && (prevProvider.credential.isSet !== latestProvider.credential.isSet || prevProvider.baseUrl !== latestProvider.baseUrl)) {
      changes.push(`Provider ${latestProvider.name} was updated`)
    }
  }
  if (previous.concurrentCalls.value !== latest.concurrentCalls.value) {
    changes.push(`Concurrent calls changed to ${latest.concurrentCalls.value}`)
  }
  if (changes.length === 0 && previous.version !== latest.version) {
    changes.push("Another Admin updated model settings. Latest values loaded.")
  }
  return changes
}

export type RepoDiscoveryStatus = "not_imported" | "active" | "disabled" | "archived"

export function classifyDiscoveredRepo(repo: VisibleRepositoryView): RepoDiscoveryStatus {
  if (!repo.subscription) return "not_imported"
  if (repo.subscription.archivedAt !== null) return "archived"
  return repo.subscription.enabled ? "active" : "disabled"
}

function isBrokenState(state: OperationalState): boolean {
  return state === OperationalState.Failed || state === OperationalState.Unconfigured || state === OperationalState.Degraded
}

export function computeSectionAttention(status: SystemStatus | undefined): Record<SettingsSection, boolean> {
  if (!status) {
    return { models: false, github: false, "sign-in": false, runtime: false, workspace: false }
  }
  return {
    models: isBrokenState(status.model.state) || status.model.providersWithoutKey.length > 0,
    github: isBrokenState(status.github.state),
    "sign-in": false,
    runtime:
      status.investigation.state === OperationalState.Paused ||
      status.investigation.state === OperationalState.Disabled ||
      status.model.state === OperationalState.Paused,
    workspace: false,
  }
}

export function effectiveLimitText(configured: number | boolean, effective: number | boolean, unit?: string): string | null {
  if (configured === effective) return null
  if (typeof effective === "boolean") {
    return `Deployment allows: ${effective ? "On" : "Off"}`
  }
  return unit ? `Deployment allows: ${effective} ${unit}` : `Deployment allows: ${effective}`
}

export function withBeliefsPerHour(values: RuntimeSettingsValues, nextBeliefsPerHour: number): RuntimeSettingsValues {
  const clamped = Math.max(1, Math.min(1000, Math.round(nextBeliefsPerHour)))
  return {
    ...values,
    investigation: {
      ...values.investigation,
      beliefsPerHour: clamped,
      inferredBeliefsPerHour: Math.min(values.investigation.inferredBeliefsPerHour, clamped),
    },
  }
}

export function isRuntimeValuesDirty(server: RuntimeSettingsValues, draft: RuntimeSettingsValues): boolean {
  return JSON.stringify(server) !== JSON.stringify(draft)
}

export function describeRuntimeServerChanges(previous: RuntimeSettings, latest: RuntimeSettings): string[] {
  const changes: string[] = []
  const a = previous.values
  const b = latest.values
  if (a.collection.everyMinutes !== b.collection.everyMinutes) {
    changes.push(`GitHub sync interval changed from ${a.collection.everyMinutes}m to ${b.collection.everyMinutes}m`)
  }
  if (a.investigation.isEnabled !== b.investigation.isEnabled) {
    changes.push(`Automatic investigation is now ${b.investigation.isEnabled ? "enabled" : "disabled"}`)
  }
  if (a.challenge.isEnabled !== b.challenge.isEnabled) {
    changes.push(`Skeptic second investigation is now ${b.challenge.isEnabled ? "enabled" : "disabled"}`)
  }
  if (a.investigation.beliefsPerHour !== b.investigation.beliefsPerHour) {
    changes.push(`Beliefs per hour changed from ${a.investigation.beliefsPerHour} to ${b.investigation.beliefsPerHour}`)
  }
  if (a.investigation.inferredBeliefsPerHour !== b.investigation.inferredBeliefsPerHour) {
    changes.push(`Inferred Beliefs per hour changed to ${b.investigation.inferredBeliefsPerHour}`)
  }
  if (changes.length === 0 && previous.version !== latest.version) {
    changes.push("Another Admin updated runtime settings. Latest values loaded.")
  }
  return changes
}

export function describeWorkspaceServerChanges(previous: WorkspaceView, latest: WorkspaceView): string[] {
  const changes: string[] = []
  if (previous.name !== latest.name) {
    changes.push(`Workspace name changed: ${previous.name} → ${latest.name}`)
  }
  if ((previous.description ?? "") !== (latest.description ?? "")) {
    changes.push("Workspace description was updated")
  }
  if (changes.length === 0 && previous.version !== latest.version) {
    changes.push("Another Admin updated workspace settings. Latest values loaded.")
  }
  return changes
}

export function describeSignInServerChanges(previous: SignInSettings, latest: SignInSettings): string[] {
  const changes: string[] = []
  if (previous.clientId !== latest.clientId) {
    changes.push(`Active Client ID changed to ${latest.clientId}`)
  }
  if (previous.allowedDomain !== latest.allowedDomain) {
    changes.push(`Allowed domain changed to ${latest.allowedDomain}`)
  }
  if ((previous.prepared?.clientId ?? null) !== (latest.prepared?.clientId ?? null)) {
    changes.push(latest.prepared ? `Prepared sign-in updated (${latest.prepared.allowedDomain})` : "Prepared sign-in was cleared")
  }
  if (changes.length === 0 && previous.version !== latest.version) {
    changes.push("Another Admin updated sign-in settings. Latest values loaded.")
  }
  return changes
}

export const MIN_REQUEST_BYTES = 1_024
export const MAX_REQUEST_BYTES = 16 * 1024 * 1024

export function isValidMaxRequestBytes(bytes: number): boolean {
  return Number.isInteger(bytes) && bytes >= MIN_REQUEST_BYTES && bytes <= MAX_REQUEST_BYTES
}

export function formatBytesShort(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes % (1024 * 1024) === 0 ? 0 : 1)} MiB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`
  return `${bytes} B`
}

export function requiresKeepKeyConfirmation(provider: Pick<ModelProviderView, "canChangeBaseUrl" | "credential" | "baseUrl">, nextBaseUrl: string): boolean {
  return provider.canChangeBaseUrl && provider.credential.isSet && nextBaseUrl !== provider.baseUrl
}

export function validateRuntimeValues(values: RuntimeSettingsValues): string | null {
  if (values.investigation.inferredBeliefsPerHour > values.investigation.beliefsPerHour) {
    return "Inferred Beliefs per hour cannot exceed total Beliefs per hour."
  }
  return null
}

import {
  type GitHubTokenOutcome,
  type ModelRole,
  type ModelSettings,
  OperationalState,
  type SecretState,
  type SystemStatus,
  type VisibleRepositoryView,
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

import { type ActionBy, OperationalState, PaidCallsPauseKind, type StatusReason, type SystemStatus } from "@beliefloop/contracts/http"
import { NEXT_ACTION_LABELS, type OperationRoute, routeForOperation, STATUS_REASON_LABELS } from "@/features/shell/status-translations"

export type SystemRunState =
  | "awaiting_sources"
  | "awaiting_model"
  | "awaiting_authorization"
  | "first_analyzing"
  | "observing"
  | "analyzing"
  | "partial_error"
  | "paused"
  | "error"

export type SystemVisualColor = "gray" | "amber" | "blue" | "green" | "red"

export type StatusItemTone = "error" | "warning" | "running" | "paused"

export type StatusItem = {
  id: string
  label: string
  state: OperationalState
  tone: StatusItemTone
  reason: string
  actionText: string | null
  actionBy: ActionBy | null
  actionRoute: OperationRoute | null
  until: string | null
  detail?: string
}

export type HealthySubsystemItem = {
  id: string
  label: string
  state: OperationalState
  reason: string
}

export type PauseScopeInfo = {
  paidCallsPaused: boolean
  investigationDisabled: boolean
  backgroundDisabled: boolean
  repositoriesDisabled: boolean
  activeSourcesSyncing: boolean
  connectedRepos: number
  enabledRepos: number
  lastGitHubSyncAt: string | null
}

export type SyncTimestamps = {
  githubAt: string | null
  documentsAt: string | null
  pullRequestsAt: string | null
  investigationAt: string | null
  latestAt: string | null
}

export type BatchSourceProgress = {
  completed: number
  total: number
  running: number
  waiting: number
}

export type BatchProgressInfo = {
  running: number
  waiting: number
  completed: number
  failed: number
  total: number
  documents: BatchSourceProgress
  pullRequests: BatchSourceProgress
}

export type ChannelWorkCounts = {
  running: number
  waiting: number
}

export type OngoingWorkInfo = {
  running: number
  waiting: number
  waitingBeliefs: number
  githubSyncing: number
  documents: ChannelWorkCounts
  pullRequests: ChannelWorkCounts
  conclusions: ChannelWorkCounts
  investigation: ChannelWorkCounts & { waitingBeliefs: number }
}

export type DiagnosticSummaryInfo = {
  affectedLabels: string[]
  failureCode: string | null
  failedAt: string | null
  requiresOperator: boolean
  requiresAdmin: boolean
}

export type SystemStatusSummary = {
  runState: SystemRunState
  color: SystemVisualColor
  items: StatusItem[]
  healthyChecks: HealthySubsystemItem[]
  pauseScope: PauseScopeInfo | null
  syncTimestamps: SyncTimestamps
  batchProgress: BatchProgressInfo | null
  ongoingWork: OngoingWorkInfo | null
  diagnosticSummary: DiagnosticSummaryInfo | null
  canResumePaidCalls: boolean
}

const ACTIVE_WAITING_REASONS: ReadonlySet<StatusReason> = new Set(["queued", "sync_due"])

const ITEM_TONE_RANK: Record<StatusItemTone, number> = {
  error: 0,
  warning: 1,
  paused: 2,
  running: 3,
}

export const STATE_VISUAL_COLOR: Record<SystemRunState, SystemVisualColor> = {
  awaiting_sources: "gray",
  awaiting_model: "gray",
  awaiting_authorization: "amber",
  first_analyzing: "blue",
  observing: "green",
  analyzing: "blue",
  partial_error: "amber",
  paused: "gray",
  error: "red",
}

export function formatUnreadBadgeCount(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) return null
  return count > 99 ? "99+" : String(Math.floor(count))
}

export function isInboxPath(pathname: string): boolean {
  return pathname === "/" || pathname === "/inbox" || pathname.startsWith("/inbox/")
}

function isAttentionOrRunningState(state: OperationalState): boolean {
  return (
    state === OperationalState.Failed ||
    state === OperationalState.Unconfigured ||
    state === OperationalState.Degraded ||
    state === OperationalState.Paused ||
    state === OperationalState.Running ||
    state === OperationalState.Waiting
  )
}

function toneForItem(state: OperationalState, reason: StatusReason, hasMissingKeys = false): StatusItemTone {
  if (state === OperationalState.Failed) return "error"
  if (state === OperationalState.Paused || state === OperationalState.Disabled) return "paused"
  if (state === OperationalState.Unconfigured || state === OperationalState.Degraded || hasMissingKeys) return "warning"
  if (state === OperationalState.Waiting) {
    return ACTIVE_WAITING_REASONS.has(reason) ? "running" : "warning"
  }
  return "running"
}

function workDetail(counts: { failed: number; running: number; waiting: number }): string | undefined {
  if (counts.failed > 0) return `${counts.failed} failed`
  if (counts.running > 0) return `${counts.running} running`
  if (counts.waiting > 0) return `${counts.waiting} queued`
  return undefined
}

function pickLatestTimestamp(values: Array<string | null | undefined>): string | null {
  let latest: string | null = null
  let latestMs = Number.NEGATIVE_INFINITY
  for (const value of values) {
    if (!value) continue
    const ms = Date.parse(value)
    if (!Number.isNaN(ms) && ms > latestMs) {
      latestMs = ms
      latest = value
    }
  }
  return latest
}

function isWorkActive(state: OperationalState, reason: StatusReason): boolean {
  return state === OperationalState.Running || (state === OperationalState.Waiting && ACTIVE_WAITING_REASONS.has(reason))
}

function hasAnySourceMaterials(status: SystemStatus): boolean {
  const docTotal =
    status.documents.counts.waiting +
    status.documents.counts.running +
    status.documents.counts.admitted +
    status.documents.counts.empty +
    status.documents.counts.failed
  const prTotal =
    status.pullRequests.counts.waiting +
    status.pullRequests.counts.running +
    status.pullRequests.counts.admitted +
    status.pullRequests.counts.empty +
    status.pullRequests.counts.failed
  return (
    docTotal > 0 ||
    status.documents.reason !== "nothing_added" ||
    status.github.repositories.total > 0 ||
    status.github.reason !== "nothing_added" ||
    prTotal > 0 ||
    status.pullRequests.reason !== "nothing_added" ||
    status.conclusions.reason !== "nothing_added" ||
    status.beliefs.active > 0 ||
    status.beliefs.retired > 0
  )
}

function hasCompletedAnalysis(status: SystemStatus): boolean {
  return (
    status.beliefs.active > 0 ||
    status.beliefs.retired > 0 ||
    status.beliefs.lastActivityAt !== null ||
    status.investigation.counts.completed > 0 ||
    status.investigation.lastFinishedAt !== null ||
    status.documents.counts.admitted > 0 ||
    status.documents.counts.empty > 0 ||
    status.pullRequests.counts.admitted > 0 ||
    status.pullRequests.counts.empty > 0
  )
}

export function deriveSystemStatusSummary(
  status: SystemStatus,
  { canManageSources, canManageWorkspace }: { canManageSources: boolean; canManageWorkspace: boolean },
): SystemStatusSummary {
  const items: StatusItem[] = []
  const push = (
    id: string,
    label: string,
    part: { state: OperationalState; reason: StatusReason; action: SystemStatus["model"]["action"] },
    extra: { until?: string | null; detail?: string; hasMissingKeys?: boolean } = {},
  ) => {
    const route = routeForOperation(part.action?.operation ?? null)
    const allowedRoute = route?.to === "/sources" && !canManageSources ? null : route?.to === "/settings/$section" && !canManageWorkspace ? null : route
    items.push({
      id,
      label,
      state: part.state,
      tone: toneForItem(part.state, part.reason, extra.hasMissingKeys),
      reason: STATUS_REASON_LABELS[part.reason],
      actionText: part.action ? NEXT_ACTION_LABELS[part.action.code] : null,
      actionBy: part.action?.by ?? null,
      actionRoute: allowedRoute,
      until: extra.until ?? null,
      detail: extra.detail,
    })
  }

  if (status.database.core.state !== OperationalState.Idle) push("db-core", "Core database", status.database.core)
  if (status.database.memory.state !== OperationalState.Idle) push("db-memory", "Memory index", status.database.memory)

  const hasMissingKeys = status.model.providersWithoutKey.length > 0
  if (isAttentionOrRunningState(status.model.state) || hasMissingKeys) {
    const detail = hasMissingKeys ? `No API key for ${status.model.providersWithoutKey.join(", ")}` : undefined
    push("model", "Model", status.model, { detail, hasMissingKeys })
  }

  if (isAttentionOrRunningState(status.github.state) || status.github.state === OperationalState.Disabled) {
    const detail =
      status.github.repositories.syncing > 0
        ? `${status.github.repositories.syncing} syncing`
        : status.github.repositories.refused > 0
          ? `${status.github.repositories.refused} refused`
          : undefined
    push("github", "GitHub sync", status.github, { until: status.github.until, detail })
  }

  if (isAttentionOrRunningState(status.documents.state)) {
    push("documents", "Documents", status.documents, { until: status.documents.until, detail: workDetail(status.documents.counts) })
  }

  if (isAttentionOrRunningState(status.pullRequests.state)) {
    push("pull-requests", "Pull requests", status.pullRequests, { until: status.pullRequests.until, detail: workDetail(status.pullRequests.counts) })
  }

  if (isAttentionOrRunningState(status.conclusions.state)) {
    push("conclusions", "Conclusions", status.conclusions, { until: status.conclusions.until, detail: workDetail(status.conclusions.counts) })
  }

  if (isAttentionOrRunningState(status.investigation.state) || status.investigation.state === OperationalState.Disabled) {
    const counts = status.investigation.counts
    const detail =
      counts.running > 0
        ? `${counts.running} running`
        : counts.waiting > 0
          ? `${counts.waiting} queued`
          : status.investigation.state === OperationalState.Failed && counts.failed > 0
            ? `${counts.failed} failed`
            : undefined
    push("investigation", "Investigation", status.investigation, { until: status.investigation.until, detail })
  }

  items.sort((a, b) => ITEM_TONE_RANK[a.tone] - ITEM_TONE_RANK[b.tone])

  // Core failure: confirmed core storage or model runtime unavailable
  const hasCoreFailure =
    status.database.core.state === OperationalState.Failed ||
    status.database.memory.state === OperationalState.Failed ||
    status.model.state === OperationalState.Failed ||
    (status.model.reason === "model_rejected" && status.model.lastCall !== null)

  const hasMaterials = hasAnySourceMaterials(status)
  const completedAny = hasCompletedAnalysis(status)
  const isFirstBatch = !completedAny

  const needsModelConfig = status.model.state === OperationalState.Unconfigured || !status.model.isConfigured || status.model.providersWithoutKey.length > 0

  const paidCallsPaused = status.model.state === OperationalState.Paused || status.model.reason === "paused"
  const investigationDisabled = status.investigation.state === OperationalState.Disabled
  const backgroundDisabled = status.backgroundWork.state === OperationalState.Disabled
  const repositoriesDisabled = status.github.state === OperationalState.Disabled
  const anyAdminPause =
    paidCallsPaused || status.investigation.state === OperationalState.Paused || investigationDisabled || backgroundDisabled || repositoriesDisabled

  const awaitingFirstAuthorization = hasMaterials && !needsModelConfig && paidCallsPaused && status.model.pauseKind === PaidCallsPauseKind.AwaitingStart

  const hasPartialFailure =
    status.documents.state === OperationalState.Degraded ||
    status.documents.state === OperationalState.Failed ||
    status.pullRequests.state === OperationalState.Degraded ||
    status.pullRequests.state === OperationalState.Failed ||
    status.conclusions.state === OperationalState.Degraded ||
    status.conclusions.state === OperationalState.Failed ||
    status.github.state === OperationalState.Failed ||
    status.github.state === OperationalState.Unconfigured ||
    (status.github.state === OperationalState.Waiting && !ACTIVE_WAITING_REASONS.has(status.github.reason)) ||
    status.investigation.state === OperationalState.Failed ||
    (status.investigation.state === OperationalState.Waiting && !ACTIVE_WAITING_REASONS.has(status.investigation.reason))

  const hasActiveWork =
    isWorkActive(status.github.state, status.github.reason) ||
    isWorkActive(status.documents.state, status.documents.reason) ||
    isWorkActive(status.pullRequests.state, status.pullRequests.reason) ||
    isWorkActive(status.conclusions.state, status.conclusions.reason) ||
    isWorkActive(status.investigation.state, status.investigation.reason)

  let runState: SystemRunState
  if (hasCoreFailure) {
    runState = "error"
  } else if (!hasMaterials) {
    runState = "awaiting_sources"
  } else if (needsModelConfig) {
    runState = "awaiting_model"
  } else if (awaitingFirstAuthorization) {
    runState = "awaiting_authorization"
  } else if (anyAdminPause) {
    runState = "paused"
  } else if (hasPartialFailure) {
    runState = "partial_error"
  } else if (hasActiveWork) {
    runState = isFirstBatch ? "first_analyzing" : "analyzing"
  } else {
    runState = "observing"
  }

  const pauseScope: PauseScopeInfo | null =
    runState === "paused"
      ? {
          paidCallsPaused,
          investigationDisabled,
          backgroundDisabled,
          repositoriesDisabled,
          activeSourcesSyncing:
            paidCallsPaused &&
            !repositoriesDisabled &&
            status.github.repositories.enabled > 0 &&
            status.github.state !== OperationalState.Failed &&
            status.github.state !== OperationalState.Unconfigured,
          connectedRepos: status.github.repositories.connected,
          enabledRepos: status.github.repositories.enabled,
          lastGitHubSyncAt: status.github.lastActivityAt,
        }
      : null

  const syncTimestamps: SyncTimestamps = {
    githubAt: status.github.lastActivityAt,
    documentsAt: status.documents.lastActivityAt,
    pullRequestsAt: status.pullRequests.lastActivityAt,
    investigationAt: status.investigation.lastFinishedAt,
    latestAt: pickLatestTimestamp([
      status.github.lastActivityAt,
      status.documents.lastActivityAt,
      status.pullRequests.lastActivityAt,
      status.investigation.lastFinishedAt,
      status.beliefs.lastActivityAt,
    ]),
  }

  const docCompleted = status.documents.counts.admitted + status.documents.counts.empty
  const docTotal = docCompleted + status.documents.counts.running + status.documents.counts.waiting + status.documents.counts.failed
  const prCompleted = status.pullRequests.counts.admitted + status.pullRequests.counts.empty
  const prTotal = prCompleted + status.pullRequests.counts.running + status.pullRequests.counts.waiting + status.pullRequests.counts.failed

  const batchProgress: BatchProgressInfo | null =
    runState === "first_analyzing" || runState === "analyzing"
      ? (() => {
          const running =
            status.documents.counts.running +
            status.pullRequests.counts.running +
            status.conclusions.counts.running +
            status.investigation.counts.running +
            status.github.repositories.syncing
          const waiting =
            status.documents.counts.waiting + status.pullRequests.counts.waiting + status.conclusions.counts.waiting + status.investigation.counts.waiting
          const completed = docCompleted + prCompleted + (runState === "analyzing" ? status.investigation.counts.completed : 0)
          const failed = status.documents.counts.failed + status.pullRequests.counts.failed + status.conclusions.counts.failed
          const materialTotal = docTotal + prTotal
          const total = materialTotal > 0 ? materialTotal : completed + running + waiting + failed
          return {
            running,
            waiting,
            completed: materialTotal > 0 ? docCompleted + prCompleted : completed,
            failed,
            total,
            documents: { completed: docCompleted, total: docTotal, running: status.documents.counts.running, waiting: status.documents.counts.waiting },
            pullRequests: { completed: prCompleted, total: prTotal, running: status.pullRequests.counts.running, waiting: status.pullRequests.counts.waiting },
          }
        })()
      : null

  const ongoingWork: OngoingWorkInfo | null =
    runState === "analyzing"
      ? {
          running:
            status.documents.counts.running +
            status.pullRequests.counts.running +
            status.conclusions.counts.running +
            status.investigation.counts.running +
            status.github.repositories.syncing,
          waiting:
            status.documents.counts.waiting + status.pullRequests.counts.waiting + status.conclusions.counts.waiting + status.investigation.counts.waiting,
          waitingBeliefs: status.investigation.counts.waitingBeliefs,
          githubSyncing: status.github.repositories.syncing,
          documents: { running: status.documents.counts.running, waiting: status.documents.counts.waiting },
          pullRequests: { running: status.pullRequests.counts.running, waiting: status.pullRequests.counts.waiting },
          conclusions: { running: status.conclusions.counts.running, waiting: status.conclusions.counts.waiting },
          investigation: {
            running: status.investigation.counts.running,
            waiting: status.investigation.counts.waiting,
            waitingBeliefs: status.investigation.counts.waitingBeliefs,
          },
        }
      : null

  const diagnosticSummary: DiagnosticSummaryInfo | null =
    runState === "error"
      ? (() => {
          const coreErrorItems = items.filter(item => item.tone === "error" || item.id === "model")
          const failedCall = status.model.lastCall && !status.model.lastCall.succeeded ? status.model.lastCall : null
          return {
            affectedLabels: coreErrorItems.map(item => item.label),
            failureCode: failedCall?.failureCode ?? null,
            failedAt: failedCall?.at ?? null,
            requiresOperator: coreErrorItems.some(item => item.actionBy === "operator"),
            requiresAdmin: coreErrorItems.some(item => item.actionBy === "admin"),
          }
        })()
      : null

  const healthyChecks: HealthySubsystemItem[] = [
    { id: "db-core", label: "Core database", state: status.database.core.state, reason: STATUS_REASON_LABELS[status.database.core.reason] },
    { id: "db-memory", label: "Memory index", state: status.database.memory.state, reason: STATUS_REASON_LABELS[status.database.memory.reason] },
    { id: "model", label: "Model", state: status.model.state, reason: STATUS_REASON_LABELS[status.model.reason] },
    { id: "github", label: "GitHub sync", state: status.github.state, reason: STATUS_REASON_LABELS[status.github.reason] },
    { id: "investigation", label: "Investigation", state: status.investigation.state, reason: STATUS_REASON_LABELS[status.investigation.reason] },
  ]

  return {
    runState,
    color: STATE_VISUAL_COLOR[runState],
    items,
    healthyChecks,
    pauseScope,
    syncTimestamps,
    batchProgress,
    ongoingWork,
    diagnosticSummary,
    canResumePaidCalls: canManageWorkspace && paidCallsPaused,
  }
}

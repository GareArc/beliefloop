import {
  OperationalState,
  type RuntimeComponent,
  type RuntimeComponentKind,
  type RuntimeOverview,
  type RuntimeTask,
  RuntimeTaskState,
  type ScheduleKind,
} from "@beliefloop/contracts/http"
import { AlertCircle, ChevronRight, Gauge, Layers, RefreshCw, RotateCcw } from "lucide-react"
import { useState } from "react"
import { useApiMutation, useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { OperationalStateBadge } from "@/components/domain/badges"
import { RelativeTime } from "@/components/domain/relative-time"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Progress } from "@/components/ui/progress"
import { SettingsGroup } from "@/features/settings/settings-shared"
import { STATUS_REASON_LABELS } from "@/features/shell/status-translations"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

const COMPONENT_LABELS: Record<RuntimeComponentKind, string> = {
  api: "HTTP API",
  database: "Core database",
  memory_projection: "Search index",
  collection: "GitHub collection",
  documents: "Documents",
  pull_requests: "Pull requests",
  conclusions: "Conclusions",
  investigation: "Investigation",
  review: "Private review",
  maintenance: "Maintenance",
}

const SCHEDULE_LABELS: Record<ScheduleKind, string> = {
  projection: "Search index sync",
  collection: "GitHub collection",
  investigation: "Investigation",
  exploration: "Re-investigation",
  guidance: "Guidance check",
  sample: "Random sampling",
}

function formatIntervalSeconds(seconds: number): string {
  if (seconds >= 3600 && seconds % 3600 === 0) return `${seconds / 3600}h`
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60}m`
  return `${seconds}s`
}

function componentHighlight(component: RuntimeComponent): "error" | "warning" | "normal" {
  if (component.state === OperationalState.Failed) return "error"
  if (component.state === OperationalState.Degraded || component.state === OperationalState.Unconfigured || component.state === OperationalState.Paused) {
    return "warning"
  }
  return "normal"
}

export function RuntimeDiagnosticsPanel({
  runtime,
  isRefreshing,
  onRefresh,
}: {
  runtime: RuntimeOverview | undefined
  isRefreshing: boolean
  onRefresh: () => void
}) {
  const showToast = useUiStore(state => state.showToast)
  const showErrorToast = useUiStore(state => state.showErrorToast)

  const diagnosticsQuery = useApiQuery("getRuntimeDiagnostics")
  const failedTasksQuery = useApiQuery("listTasks", { query: { state: RuntimeTaskState.Failed, limit: 10 } })
  const statusQuery = useApiQuery("getStatus")

  const retryDocument = useApiMutation("retryDocumentVersion")
  const retryPullRequest = useApiMutation("retryPullRequest")
  const retryResolution = useApiMutation("retryResolution")

  const [retryingTaskId, setRetryingTaskId] = useState<string | null>(null)
  const [scheduleOpen, setScheduleOpen] = useState(false)

  const diagnostics = diagnosticsQuery.data
  const failedTasks = failedTasksQuery.data?.items ?? []

  const busy = isRefreshing || diagnosticsQuery.isFetching || failedTasksQuery.isFetching || statusQuery.isFetching

  const handleRecheck = () => {
    onRefresh()
    void diagnosticsQuery.refetch()
    void failedTasksQuery.refetch()
    void statusQuery.refetch()
  }

  const handleRetryTask = (task: RuntimeTask) => {
    if (!task.retry) return
    setRetryingTaskId(task.id)
    const callbacks = {
      onSuccess: () => showToast(`Retry queued for ${task.title}`),
      onError: (error: Error) => showErrorToast(error),
      onSettled: () => setRetryingTaskId(null),
    }

    if (task.retry.operation === "retryDocumentVersion") {
      retryDocument.mutate({ params: task.retry.params, body: {} }, callbacks)
    } else if (task.retry.operation === "retryPullRequest") {
      retryPullRequest.mutate({ params: task.retry.params, body: {} }, callbacks)
    } else {
      retryResolution.mutate({ params: task.retry.params, body: {} }, callbacks)
    }
  }

  const errorCount = runtime?.components.filter(c => c.state === OperationalState.Failed).length ?? 0
  const attentionCount =
    runtime?.components.filter(c => c.state === OperationalState.Degraded || c.state === OperationalState.Unconfigured || c.state === OperationalState.Paused)
      .length ?? 0

  return (
    <SettingsGroup
      title="Runtime diagnostics"
      description={
        runtime ? (
          <span>
            Process started <RelativeTime value={runtime.startedAt} />
            {diagnostics ? (
              <>
                {" "}
                · Observed <RelativeTime value={diagnostics.observedAt} compact />
              </>
            ) : null}
          </span>
        ) : undefined
      }
      action={
        <div className="flex items-center gap-2">
          {errorCount > 0 && <Badge variant="danger">{errorCount} failed</Badge>}
          {errorCount === 0 && attentionCount > 0 && <Badge variant="warning">{attentionCount} need attention</Badge>}
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={handleRecheck}>
            <RefreshCw aria-hidden="true" className={cn("size-3.5", busy && "animate-spin")} />
            <span>{busy ? "Checking…" : "Check again"}</span>
          </Button>
        </div>
      }
    >
      <div className="divide-y divide-hairline-subtle">
        {(diagnosticsQuery.error || failedTasksQuery.error) && (
          <div className="p-4">
            <ApiErrorBanner error={diagnosticsQuery.error ?? failedTasksQuery.error} onRetry={handleRecheck} />
          </div>
        )}

        {/* Component health grid */}
        {runtime && (
          <div className="grid grid-cols-1 gap-2 p-4 sm:grid-cols-2">
            {runtime.components.map(component => {
              const highlight = componentHighlight(component)
              const counts = component.counts
              return (
                <div
                  key={component.kind}
                  className={cn(
                    "flex flex-col gap-1 rounded-[8px] border px-3 py-2.5 text-xs",
                    highlight === "error" && "border-destructive/30 bg-red-bg/45",
                    highlight === "warning" &&
                      "border-[color-mix(in_srgb,var(--warning)_28%,transparent)] bg-[color-mix(in_srgb,var(--difference-soft)_38%,var(--background))]",
                    highlight === "normal" && "border-hairline-subtle bg-inset/50",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">{COMPONENT_LABELS[component.kind]}</span>
                    <OperationalStateBadge state={component.state} />
                  </div>

                  <p className="text-secondary-text">
                    {STATUS_REASON_LABELS[component.reason]}
                    {counts && (counts.running > 0 || counts.pending > 0 || counts.failed > 0) && (
                      <span className="text-muted-foreground tabular-nums">
                        {" "}
                        ·{" "}
                        {[
                          counts.running > 0 ? `${counts.running} running` : null,
                          counts.pending > 0 ? `${counts.pending} pending` : null,
                          counts.failed > 0 ? `${counts.failed} failed` : null,
                        ]
                          .filter(Boolean)
                          .join(", ")}
                      </span>
                    )}
                  </p>

                  {component.lastFailure && (
                    <p className="flex flex-wrap items-center gap-1.5 text-[11px] text-destructive">
                      <span className="font-mono font-medium">{component.lastFailure.code}</span>
                      {component.lastFailure.at && (
                        <span className="text-muted-foreground">
                          · <RelativeTime value={component.lastFailure.at} compact />
                        </span>
                      )}
                    </p>
                  )}

                  {!component.lastFailure && (component.lastSuccessAt || component.nextRunAt) && (
                    <p className="text-[11px] text-muted-foreground">
                      {component.lastSuccessAt ? (
                        <>
                          Last ok <RelativeTime value={component.lastSuccessAt} compact />
                        </>
                      ) : null}
                      {component.lastSuccessAt && component.nextRunAt ? " · " : null}
                      {component.nextRunAt ? (
                        <>
                          Next <RelativeTime value={component.nextRunAt} compact />
                        </>
                      ) : null}
                    </p>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {/* Index projections & hourly allowance */}
        {diagnostics && (
          <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2">
            {/* Search index projections */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                  <Layers aria-hidden="true" className="size-3.5 text-muted-foreground" />
                  <span>Search index</span>
                </span>
                <span className="text-[11px] tabular-nums text-muted-foreground">Commit #{diagnostics.index.lastCommit}</span>
              </div>
              <div className="divide-y divide-hairline-subtle rounded-[8px] border border-hairline-subtle bg-inset/50 px-3">
                {diagnostics.index.projections.map(proj => {
                  const isReady = proj.status === "ready"
                  return (
                    <div key={proj.projection} className="flex items-center justify-between gap-2 py-2 text-xs">
                      <span className="truncate font-mono text-[11px] text-foreground">{proj.projection}</span>
                      <span
                        className={cn(
                          "flex-none text-[11px] font-medium tabular-nums",
                          !isReady ? "text-destructive" : proj.behind > 0 ? "text-warning" : "text-green",
                        )}
                      >
                        {!isReady ? "Not ready" : proj.behind > 0 ? `${proj.behind} behind` : "Up to date"}
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>

            {/* Hourly investigation allowance */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                  <Gauge aria-hidden="true" className="size-3.5 text-muted-foreground" />
                  <span>Hourly allowance</span>
                </span>
                <span className="text-[11px] text-muted-foreground">
                  Resets <RelativeTime value={diagnostics.allowance.until} compact />
                </span>
              </div>
              <div className="flex flex-col gap-2.5 rounded-[8px] border border-hairline-subtle bg-inset/50 px-3 py-2.5">
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-secondary-text">All Beliefs</span>
                    <span className="font-medium tabular-nums text-foreground">
                      {diagnostics.allowance.beliefs.started} / {diagnostics.allowance.beliefs.limit}
                      <span className="ml-1 font-normal text-muted-foreground">({diagnostics.allowance.beliefs.left} left)</span>
                    </span>
                  </div>
                  <Progress
                    value={diagnostics.allowance.beliefs.started}
                    max={Math.max(1, diagnostics.allowance.beliefs.limit)}
                    label="Hourly Beliefs allowance"
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-secondary-text">Inferred Beliefs</span>
                    <span className="font-medium tabular-nums text-foreground">
                      {diagnostics.allowance.inferred.started} / {diagnostics.allowance.inferred.limit}
                      <span className="ml-1 font-normal text-muted-foreground">({diagnostics.allowance.inferred.left} left)</span>
                    </span>
                  </div>
                  <Progress
                    value={diagnostics.allowance.inferred.started}
                    max={Math.max(1, diagnostics.allowance.inferred.limit)}
                    label="Hourly inferred Beliefs allowance"
                  />
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Failed tasks requiring retry or attention */}
        {failedTasks.length > 0 && (
          <div className="flex flex-col gap-2 p-4">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-semibold text-destructive">
                <AlertCircle aria-hidden="true" className="size-3.5" />
                <span>Failed tasks ({failedTasksQuery.data?.counts.failed ?? failedTasks.length})</span>
              </span>
            </div>
            <ul className="divide-y divide-hairline-subtle rounded-[8px] border border-destructive/20 bg-red-bg/30 px-3">
              {failedTasks.map(task => (
                <li key={task.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="truncate font-medium text-foreground">{task.title}</p>
                    <p className="text-[11px] text-secondary-text">
                      {task.failure && <span className="mr-1.5 font-mono text-destructive">{task.failure.code}</span>}
                      <span>{task.failure?.message ?? "Failed without result"}</span>
                      <span className="ml-1.5 text-muted-foreground tabular-nums">· {task.attempts} attempt(s)</span>
                    </p>
                  </div>
                  {task.retry && (
                    <Button type="button" size="sm" variant="outline" disabled={retryingTaskId === task.id} onClick={() => handleRetryTask(task)}>
                      <RotateCcw aria-hidden="true" className="size-3" />
                      <span>{retryingTaskId === task.id ? "Retrying…" : "Retry"}</span>
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Collapsible schedule & retry policy */}
        {diagnostics && (
          <Collapsible open={scheduleOpen} onOpenChange={setScheduleOpen} className="px-4 py-2.5">
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="flex w-full cursor-pointer items-center gap-1.5 py-1 text-left text-xs font-medium text-secondary-text transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
              >
                <ChevronRight aria-hidden="true" className={cn("size-3.5 transition-transform duration-150", scheduleOpen && "rotate-90")} />
                <span>Schedule & retry policy</span>
                <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
                  {diagnostics.retries.attempts} retries · {formatIntervalSeconds(diagnostics.retries.firstDelaySeconds)} initial wait
                </span>
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-2 pb-1">
              <div className="divide-y divide-hairline-subtle rounded-[8px] border border-hairline-subtle bg-inset/50 px-3">
                {diagnostics.schedule.map(entry => (
                  <div key={entry.kind} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-foreground">{SCHEDULE_LABELS[entry.kind]}</span>
                      <span className="text-[11px] text-muted-foreground tabular-nums">every {formatIntervalSeconds(entry.everySeconds)}</span>
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                      {entry.heldBy ? (
                        <span className="text-warning">{STATUS_REASON_LABELS[entry.heldBy]}</span>
                      ) : entry.nextAt ? (
                        <span>
                          Next <RelativeTime value={entry.nextAt} compact />
                        </span>
                      ) : entry.lastAt ? (
                        <span>
                          Last <RelativeTime value={entry.lastAt} compact />
                        </span>
                      ) : (
                        <span>Idle</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </SettingsGroup>
  )
}

import { Permission } from "@beliefloop/contracts/http"
import { Link } from "@tanstack/react-router"
import { Activity, ArrowRight, CheckCircle2, Compass, Cpu, Database, Play, RefreshCw, Sliders } from "lucide-react"
import { useState } from "react"
import { useApiMutation, useApiQuery } from "@/api/hooks"
import { OperationalStateBadge } from "@/components/domain/badges"
import { RelativeTime } from "@/components/domain/relative-time"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Progress } from "@/components/ui/progress"
import { Tooltip } from "@/components/ui/tooltip"
import { deriveSystemStatusSummary, type SystemRunState, type SystemVisualColor } from "@/features/shell/shell-helpers"
import { ACTION_BY_LABELS } from "@/features/shell/status-translations"
import { type MessageKey, useI18n } from "@/i18n"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

const STATE_LABEL_KEYS: Record<SystemRunState, MessageKey> = {
  awaiting_sources: "shell.status.state.awaiting_sources",
  awaiting_model: "shell.status.state.awaiting_model",
  awaiting_authorization: "shell.status.state.awaiting_authorization",
  first_analyzing: "shell.status.state.first_analyzing",
  observing: "shell.status.state.observing",
  analyzing: "shell.status.state.analyzing",
  partial_error: "shell.status.state.partial_error",
  paused: "shell.status.state.paused",
  error: "shell.status.state.error",
}

const STATE_DESC_KEYS: Record<SystemRunState, MessageKey> = {
  awaiting_sources: "shell.status.desc.awaiting_sources",
  awaiting_model: "shell.status.desc.awaiting_model",
  awaiting_authorization: "shell.status.desc.awaiting_authorization",
  first_analyzing: "shell.status.desc.first_analyzing",
  observing: "shell.status.desc.observing",
  analyzing: "shell.status.desc.analyzing",
  partial_error: "shell.status.desc.partial_error",
  paused: "shell.status.desc.paused",
  error: "shell.status.desc.error",
}

function StatusDotGlyph({ color, runState }: { color: SystemVisualColor; runState: SystemRunState | "checking" }) {
  if (runState === "checking") {
    return (
      <span key="checking" aria-hidden="true" className="relative inline-flex size-4 items-center justify-center">
        <span className="size-2 rounded-full bg-muted-foreground/70 motion-safe:animate-[bl-status-standby_1.4s_ease-in-out_infinite]" />
      </span>
    )
  }

  if (color === "red") {
    return (
      <span
        key="red"
        aria-hidden="true"
        className="relative inline-flex size-4 items-center justify-center motion-safe:animate-[bl-status-switch_240ms_cubic-bezier(0.22,1,0.36,1)]"
      >
        <span className="pointer-events-none absolute inset-0 rounded-full border-[1.5px] border-destructive/75 motion-safe:animate-[bl-status-error-wave_1.5s_cubic-bezier(0.2,0,0.2,1)_infinite] motion-reduce:hidden" />
        <span className="relative inline-flex size-4 items-center justify-center rounded-full bg-destructive/18 ring-[1.5px] ring-destructive/80">
          <span className="size-2 rounded-full bg-destructive motion-safe:animate-[bl-status-core-pulse_1.5s_ease-in-out_infinite]" />
        </span>
      </span>
    )
  }

  if (color === "amber") {
    return (
      <span
        key="amber"
        aria-hidden="true"
        className="relative inline-flex size-4 items-center justify-center motion-safe:animate-[bl-status-switch_240ms_cubic-bezier(0.22,1,0.36,1)]"
      >
        <span className="pointer-events-none absolute size-3.5 rounded-full bg-orange/22 motion-safe:animate-[bl-status-breathe_2.4s_ease-in-out_infinite] motion-reduce:hidden" />
        <span className="relative inline-flex size-3.5 items-center justify-center rounded-full border-[1.5px] border-orange/85 motion-safe:animate-[bl-status-warning-ring_2.4s_ease-in-out_infinite]">
          <span className="size-1.5 rounded-full bg-orange" />
        </span>
      </span>
    )
  }

  if (color === "blue") {
    return (
      <span
        key="blue"
        aria-hidden="true"
        className="relative inline-flex size-4 items-center justify-center motion-safe:animate-[bl-status-switch_240ms_cubic-bezier(0.22,1,0.36,1)]"
      >
        <span className="pointer-events-none absolute size-2 rounded-full bg-blue/50 motion-safe:animate-[bl-status-ripple_1.8s_cubic-bezier(0,0,0.2,1)_infinite] motion-reduce:size-3.5 motion-reduce:bg-blue/20" />
        <span className="pointer-events-none absolute size-2 rounded-full bg-blue/40 motion-safe:animate-[bl-status-ripple_1.8s_cubic-bezier(0,0,0.2,1)_0.7s_infinite] motion-reduce:hidden" />
        <span className="relative size-2 rounded-full bg-blue motion-safe:animate-[bl-status-core-pulse_1.8s_ease-in-out_infinite]" />
      </span>
    )
  }

  if (color === "gray") {
    const isPaused = runState === "paused"
    return (
      <span
        key={runState}
        aria-hidden="true"
        className="relative inline-flex size-4 items-center justify-center motion-safe:animate-[bl-status-switch_240ms_cubic-bezier(0.22,1,0.36,1)]"
      >
        {isPaused ? (
          <span className="relative inline-flex size-3.5 items-center justify-center rounded-full bg-muted-foreground/15 ring-1 ring-muted-foreground/45">
            <span className="size-1.5 rounded-full bg-muted-foreground" />
          </span>
        ) : (
          <span className="relative inline-flex size-3.5 items-center justify-center rounded-full border-[1.5px] border-muted-foreground/60 motion-safe:animate-[bl-status-standby_3.2s_ease-in-out_infinite]">
            <span className="size-1.5 rounded-full bg-muted-foreground/85" />
          </span>
        )}
      </span>
    )
  }

  return (
    <span
      key="green"
      aria-hidden="true"
      className="relative inline-flex size-4 items-center justify-center motion-safe:animate-[bl-status-switch_240ms_cubic-bezier(0.22,1,0.36,1)]"
    >
      <span className="pointer-events-none absolute size-3 rounded-full bg-green/35 motion-safe:animate-[bl-status-breathe_3.6s_ease-in-out_infinite] motion-reduce:hidden" />
      <span className="relative size-2 rounded-full bg-green" />
    </span>
  )
}

export function SystemStatusIndicator({ onNavigate }: { onNavigate?: () => void }) {
  const [open, setOpen] = useState(false)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const { t } = useI18n()
  const showToast = useUiStore(state => state.showToast)
  const showErrorToast = useUiStore(state => state.showErrorToast)

  const { data: session } = useApiQuery("getSession")
  const statusQuery = useApiQuery("getStatus", undefined, { enabled: Boolean(session) })
  const resumePaidCalls = useApiMutation("resumePaidCalls")

  if (!session) return null

  const canManageSources = session.permissions.includes(Permission.ManageSources)
  const canManageWorkspace = session.permissions.includes(Permission.ManageWorkspace)

  const handleNavigate = () => {
    setOpen(false)
    onNavigate?.()
  }

  const handleResumePaidCalls = () => {
    resumePaidCalls.mutate(
      { body: {} },
      {
        onSuccess: () => {
          showToast(t("shell.status.resumedToast"))
          setOpen(false)
        },
        onError: error => showErrorToast(error),
      },
    )
  }

  // Initial status check on first entry or reconnect
  if (!statusQuery.data && statusQuery.isLoading) {
    const checkingLabel = t("shell.status.checking")
    return (
      <Tooltip content={checkingLabel} side="bottom">
        <button
          type="button"
          aria-label={checkingLabel}
          data-status-state="checking"
          data-status-tone="gray"
          className="inline-flex size-[30px] flex-none cursor-default items-center justify-center rounded-[6px] text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
        >
          <StatusDotGlyph color="gray" runState="checking" />
        </button>
      </Tooltip>
    )
  }

  // Connection failure fallback -> Red error with manual recheck
  if (!statusQuery.data) {
    const errorLabel = t("shell.status.state.error")
    const ariaLabel = t("shell.status.tooltip", { state: errorLabel })
    return (
      <Popover
        open={open}
        onOpenChange={nextOpen => {
          setOpen(nextOpen)
          if (nextOpen) setTooltipOpen(false)
        }}
      >
        <Tooltip content={ariaLabel} side="bottom" open={!open && tooltipOpen} onOpenChange={setTooltipOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={ariaLabel}
              data-status-state="error"
              data-status-tone="red"
              className="inline-flex size-[30px] flex-none cursor-pointer items-center justify-center rounded-[6px] transition-colors duration-150 hover:bg-red-bg/70 data-[state=open]:bg-red-bg/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
            >
              <StatusDotGlyph color="red" runState="error" />
            </button>
          </PopoverTrigger>
        </Tooltip>
        <PopoverContent side="bottom" align="end" sideOffset={8} collisionPadding={12} className="flex w-[min(368px,calc(100vw-24px))] flex-col rounded-[12px]">
          <div className="flex items-center justify-between gap-2 border-b border-hairline-subtle px-4 py-2.5">
            <div className="flex items-center gap-2">
              <StatusDotGlyph color="red" runState="error" />
              <span className="text-xs font-semibold text-foreground">{t("shell.status.title")}</span>
            </div>
            <span className="text-xs font-medium text-destructive">{errorLabel}</span>
          </div>
          <div className="flex flex-col gap-3 px-4 py-3">
            <p className="text-xs leading-relaxed text-secondary-text">{t("shell.status.desc.unreachable")}</p>
            <div className="flex items-center gap-2">
              <Button type="button" size="sm" variant="outline" disabled={statusQuery.isFetching} onClick={() => void statusQuery.refetch()}>
                <RefreshCw aria-hidden="true" className={cn("size-3.5", statusQuery.isFetching && "animate-spin")} />
                <span>{statusQuery.isFetching ? t("shell.status.action.rechecking") : t("shell.status.action.recheck")}</span>
              </Button>
            </div>
          </div>
        </PopoverContent>
      </Popover>
    )
  }

  const summary = deriveSystemStatusSummary(statusQuery.data, { canManageSources, canManageWorkspace })
  const { runState, color, items, healthyChecks, pauseScope, syncTimestamps, batchProgress, ongoingWork, diagnosticSummary, canResumePaidCalls } = summary

  const formatChannelDetail = (counts: { running: number; waiting: number }): string => {
    const parts: string[] = []
    if (counts.running > 0) parts.push(t("shell.status.channelCounts.running", { count: counts.running }))
    if (counts.waiting > 0) parts.push(t("shell.status.channelCounts.queued", { count: counts.waiting }))
    return parts.join(" / ")
  }

  const stateLabel = t(STATE_LABEL_KEYS[runState])
  const stateDesc = t(STATE_DESC_KEYS[runState])
  const showItemCount = (runState === "analyzing" || runState === "first_analyzing" || runState === "partial_error" || runState === "error") && items.length > 0
  const ariaLabel = showItemCount
    ? t("shell.status.tooltipWithCount", { state: stateLabel, count: items.length })
    : t("shell.status.tooltip", { state: stateLabel })

  return (
    <Popover
      open={open}
      onOpenChange={nextOpen => {
        setOpen(nextOpen)
        if (nextOpen) setTooltipOpen(false)
      }}
    >
      <Tooltip content={ariaLabel} side="bottom" open={!open && tooltipOpen} onOpenChange={setTooltipOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={ariaLabel}
            data-status-state={runState}
            data-status-tone={color}
            className={cn(
              "inline-flex size-[30px] flex-none cursor-pointer items-center justify-center rounded-[6px] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
              color === "red" && "hover:bg-red-bg/70 data-[state=open]:bg-red-bg/80",
              color === "amber" && "hover:bg-difference-soft/75 data-[state=open]:bg-difference-soft/85",
              color === "blue" && "hover:bg-blue-fill/75 data-[state=open]:bg-blue-fill/85",
              color === "green" && "hover:bg-hover data-[state=open]:bg-hover",
              color === "gray" && "hover:bg-hover data-[state=open]:bg-hover",
            )}
          >
            <StatusDotGlyph color={color} runState={runState} />
          </button>
        </PopoverTrigger>
      </Tooltip>

      <PopoverContent side="bottom" align="end" sideOffset={8} collisionPadding={12} className="flex w-[min(380px,calc(100vw-24px))] flex-col rounded-[12px]">
        {/* Popover header */}
        <div className="flex items-center justify-between gap-2 border-b border-hairline-subtle px-4 py-2.5">
          <div className="flex items-center gap-2">
            <StatusDotGlyph color={color} runState={runState} />
            <span className="text-xs font-semibold text-foreground">{t("shell.status.title")}</span>
          </div>
          <span
            className={cn(
              "text-xs font-medium tabular-nums",
              color === "red" && "text-destructive",
              color === "amber" && "text-warning",
              color === "blue" && "text-blue",
              color === "green" && "text-green",
              color === "gray" && "text-muted-foreground",
            )}
          >
            {showItemCount ? `${stateLabel} · ${t("shell.status.activeCount", { count: items.length })}` : stateLabel}
          </span>
        </div>

        {/* State summary & primary contextual action */}
        <div className="flex flex-col gap-2.5 border-b border-hairline-subtle px-4 py-3">
          <p className="text-xs leading-relaxed text-secondary-text">{stateDesc}</p>

          {/* Awaiting initial sources */}
          {runState === "awaiting_sources" && (
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" asChild>
                <Link to="/sources" onClick={handleNavigate}>
                  <Database aria-hidden="true" className="size-3.5" />
                  <span>{t("shell.status.action.addSources")}</span>
                </Link>
              </Button>
            </div>
          )}

          {/* Awaiting model config */}
          {runState === "awaiting_model" && (
            <div className="flex flex-wrap items-center gap-2">
              {canManageWorkspace ? (
                <Button size="sm" asChild>
                  <Link to="/settings/$section" params={{ section: "models" }} onClick={handleNavigate}>
                    <Cpu aria-hidden="true" className="size-3.5" />
                    <span>{t("shell.status.action.configureModels")}</span>
                  </Link>
                </Button>
              ) : (
                <span className="text-[11px] text-muted-foreground">{t("shell.status.adminRequired")}</span>
              )}
            </div>
          )}

          {/* Awaiting first paid authorization */}
          {runState === "awaiting_authorization" && (
            <div className="flex flex-wrap items-center gap-2">
              {canResumePaidCalls ? (
                <Button type="button" size="sm" disabled={resumePaidCalls.isPending} onClick={handleResumePaidCalls}>
                  <Play aria-hidden="true" className="size-3.5" />
                  <span>{resumePaidCalls.isPending ? t("shell.status.action.authorizing") : t("shell.status.action.authorizeStart")}</span>
                </Button>
              ) : (
                <span className="text-[11px] text-muted-foreground">{t("shell.status.adminRequired")}</span>
              )}
            </div>
          )}

          {/* First batch analyzing */}
          {runState === "first_analyzing" && (
            <div className="flex flex-col gap-2">
              {batchProgress && (
                <div className="flex flex-col gap-1.5 rounded-[8px] border border-hairline-subtle bg-inset/75 px-3 py-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-foreground tabular-nums">
                      {t("shell.status.batchCompleted", { completed: batchProgress.completed, total: batchProgress.total })}
                    </span>
                    <span className="text-[11px] font-medium tabular-nums text-blue">
                      {t("shell.status.batchSummary", { running: batchProgress.running, waiting: batchProgress.waiting })}
                    </span>
                  </div>
                  <Progress
                    value={batchProgress.completed}
                    max={Math.max(1, batchProgress.total)}
                    label={t("shell.status.batchProgressLabel")}
                    valueText={t("shell.status.batchCompleted", { completed: batchProgress.completed, total: batchProgress.total })}
                  />
                  {(batchProgress.documents.total > 0 || batchProgress.pullRequests.total > 0) && (
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] tabular-nums text-muted-foreground">
                      {batchProgress.documents.total > 0 && (
                        <span>
                          {t("shell.status.batchDocuments", {
                            completed: batchProgress.documents.completed,
                            total: batchProgress.documents.total,
                          })}
                        </span>
                      )}
                      {batchProgress.pullRequests.total > 0 && (
                        <span>
                          {t("shell.status.batchPullRequests", {
                            completed: batchProgress.pullRequests.completed,
                            total: batchProgress.pullRequests.total,
                          })}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              )}
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" asChild>
                  <Link to="/workspace-setup" onClick={handleNavigate}>
                    <Compass aria-hidden="true" className="size-3.5" />
                    <span>{t("shell.status.action.viewBatchProgress")}</span>
                  </Link>
                </Button>
              </div>
            </div>
          )}

          {/* Routine analyzing: streaming activity progress bar + per-channel live counts */}
          {runState === "analyzing" && (
            <div className="flex flex-col gap-2">
              {ongoingWork && (
                <div className="flex flex-col gap-1.5 rounded-[8px] border border-hairline-subtle bg-inset/75 px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium tabular-nums text-blue">
                      {t("shell.status.batchSummary", { running: ongoingWork.running, waiting: ongoingWork.waiting })}
                    </span>
                    {ongoingWork.waitingBeliefs > 0 && (
                      <span className="text-[11px] tabular-nums text-muted-foreground">
                        {t("shell.status.ongoingWaitingBeliefs", { count: ongoingWork.waitingBeliefs })}
                      </span>
                    )}
                  </div>
                  <div
                    role="progressbar"
                    aria-label={t("shell.status.ongoingProgressLabel")}
                    aria-valuetext={t("shell.status.batchSummary", { running: ongoingWork.running, waiting: ongoingWork.waiting })}
                    className="relative h-1.5 w-full overflow-hidden rounded-full bg-blue-fill"
                  >
                    <span
                      aria-hidden="true"
                      className="block h-full w-2/5 rounded-full bg-blue motion-safe:animate-[bl-status-indeterminate_1.6s_ease-in-out_infinite] motion-reduce:w-1/2"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px] tabular-nums text-secondary-text">
                    {ongoingWork.githubSyncing > 0 && (
                      <span className="rounded bg-background px-1.5 py-0.5">{t("shell.status.channel.githubSync", { count: ongoingWork.githubSyncing })}</span>
                    )}
                    {(ongoingWork.documents.running > 0 || ongoingWork.documents.waiting > 0) && (
                      <span className="rounded bg-background px-1.5 py-0.5">
                        {t("shell.status.channel.documents", { detail: formatChannelDetail(ongoingWork.documents) })}
                      </span>
                    )}
                    {(ongoingWork.pullRequests.running > 0 || ongoingWork.pullRequests.waiting > 0) && (
                      <span className="rounded bg-background px-1.5 py-0.5">
                        {t("shell.status.channel.pullRequests", { detail: formatChannelDetail(ongoingWork.pullRequests) })}
                      </span>
                    )}
                    {(ongoingWork.conclusions.running > 0 || ongoingWork.conclusions.waiting > 0) && (
                      <span className="rounded bg-background px-1.5 py-0.5">
                        {t("shell.status.channel.conclusions", { detail: formatChannelDetail(ongoingWork.conclusions) })}
                      </span>
                    )}
                    {(ongoingWork.investigation.running > 0 || ongoingWork.investigation.waiting > 0) && (
                      <span className="rounded bg-background px-1.5 py-0.5">
                        {t("shell.status.channel.investigation", { detail: formatChannelDetail(ongoingWork.investigation) })}
                      </span>
                    )}
                  </div>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" asChild>
                  <Link to="/activity" onClick={handleNavigate}>
                    <Activity aria-hidden="true" className="size-3.5" />
                    <span>{t("shell.status.action.viewActivity")}</span>
                  </Link>
                </Button>
                {canManageWorkspace && (
                  <Button size="sm" variant="ghost" asChild>
                    <Link to="/settings/$section" params={{ section: "runtime" }} onClick={handleNavigate}>
                      <Sliders aria-hidden="true" className="size-3.5" />
                      <span>{t("shell.status.action.viewRuntime")}</span>
                    </Link>
                  </Button>
                )}
              </div>
            </div>
          )}

          {/* Observing (green): show latest sync time */}
          {runState === "observing" && (
            <div className="flex items-center justify-between gap-2 rounded-[8px] bg-inset/80 px-3 py-2 text-xs">
              <span className="text-muted-foreground">{t("shell.status.lastSync")}</span>
              <span className="font-medium text-foreground tabular-nums">
                {syncTimestamps.latestAt ? <RelativeTime value={syncTimestamps.latestAt} compact inButton /> : t("shell.status.lastSyncNone")}
              </span>
            </div>
          )}

          {/* Paused: explicit pause scope + still-syncing sources when only paid calls paused */}
          {runState === "paused" && pauseScope && (
            <div className="flex flex-col gap-2">
              <div className="rounded-[8px] border border-hairline-subtle bg-inset/70 px-3 py-2 text-xs">
                <p className="mb-1 text-[11px] font-semibold text-foreground">{t("shell.status.pauseScopeTitle")}</p>
                <ul className="list-disc space-y-0.5 pl-4 text-secondary-text">
                  {pauseScope.paidCallsPaused && <li>{t("shell.status.pauseScope.paidCalls")}</li>}
                  {pauseScope.investigationDisabled && <li>{t("shell.status.pauseScope.investigation")}</li>}
                  {pauseScope.backgroundDisabled && <li>{t("shell.status.pauseScope.background")}</li>}
                  {pauseScope.repositoriesDisabled && <li>{t("shell.status.pauseScope.repositories")}</li>}
                </ul>
              </div>

              {pauseScope.activeSourcesSyncing && (
                <div className="flex items-center gap-2 rounded-[8px] bg-match-soft/55 px-3 py-2 text-xs text-green">
                  <CheckCircle2 aria-hidden="true" className="size-3.5 flex-none" />
                  <span className="min-w-0 flex-1">
                    {t("shell.status.stillSyncing", { count: pauseScope.enabledRepos })}
                    {pauseScope.lastGitHubSyncAt && (
                      <span className="ml-1 opacity-80">
                        · <RelativeTime value={pauseScope.lastGitHubSyncAt} compact inButton />
                      </span>
                    )}
                  </span>
                </div>
              )}

              {canResumePaidCalls && (
                <div className="flex items-center gap-2">
                  <Button type="button" size="sm" variant="outline" disabled={resumePaidCalls.isPending} onClick={handleResumePaidCalls}>
                    <Play aria-hidden="true" className="size-3.5" />
                    <span>{resumePaidCalls.isPending ? t("shell.status.action.authorizing") : t("shell.status.action.resumePaidCalls")}</span>
                  </Button>
                </div>
              )}
            </div>
          )}

          {/* Core error: read-only diagnostic summary for all members + Admin diagnostics link + manual recheck */}
          {runState === "error" && (
            <div className="flex flex-col gap-2.5">
              {diagnosticSummary && (
                <div className="flex flex-col gap-1.5 rounded-[8px] border border-destructive/25 bg-red-bg/55 px-3 py-2 text-xs">
                  <p className="text-[11px] font-semibold text-destructive">{t("shell.status.diagSummaryTitle")}</p>
                  {diagnosticSummary.affectedLabels.length > 0 && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">{t("shell.status.diagAffected")}</span>
                      <span className="truncate font-medium text-foreground">{diagnosticSummary.affectedLabels.join(" · ")}</span>
                    </div>
                  )}
                  {diagnosticSummary.failureCode && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">{t("shell.status.diagFailureCode")}</span>
                      <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium text-destructive">
                        <span>{diagnosticSummary.failureCode}</span>
                        {diagnosticSummary.failedAt && (
                          <span className="font-sans font-normal text-muted-foreground">
                            · <RelativeTime value={diagnosticSummary.failedAt} compact inButton />
                          </span>
                        )}
                      </span>
                    </div>
                  )}
                  {!canManageWorkspace && (
                    <p className="pt-0.5 text-[11px] leading-relaxed text-secondary-text">
                      {diagnosticSummary.requiresOperator && !diagnosticSummary.requiresAdmin
                        ? t("shell.status.operatorRequired")
                        : t("shell.status.adminOrOperatorRequired")}
                    </p>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {canManageWorkspace && (
                  <Button size="sm" variant="outline" asChild>
                    <Link to="/settings/$section" params={{ section: "runtime" }} onClick={handleNavigate}>
                      <Sliders aria-hidden="true" className="size-3.5" />
                      <span>{t("shell.status.action.viewDiagnostics")}</span>
                    </Link>
                  </Button>
                )}
                <Button type="button" size="sm" variant="outline" disabled={statusQuery.isFetching} onClick={() => void statusQuery.refetch()}>
                  <RefreshCw aria-hidden="true" className={cn("size-3.5", statusQuery.isFetching && "animate-spin")} />
                  <span>{statusQuery.isFetching ? t("shell.status.action.rechecking") : t("shell.status.action.recheck")}</span>
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* Detailed status items or subsystem summary */}
        {items.length > 0 ? (
          <ul className="bl-scroll max-h-[min(300px,46dvh)] divide-y divide-hairline-subtle overflow-y-auto px-4">
            {items.map(item => (
              <li key={item.id} className="flex flex-col gap-1.5 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-foreground">{item.label}</span>
                  <OperationalStateBadge state={item.state} />
                </div>
                <p className="text-xs leading-relaxed text-secondary-text">
                  {item.reason}
                  {item.detail && <span className="text-muted-foreground"> · {item.detail}</span>}
                  {item.until && (
                    <span className="text-muted-foreground">
                      {" "}
                      · {t("shell.status.resumes")} <RelativeTime value={item.until} compact inButton />
                    </span>
                  )}
                </p>
                {(item.actionText || item.actionRoute) && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px]">
                    {item.actionText && (
                      <span className="text-muted-foreground">
                        {item.actionBy ? `${ACTION_BY_LABELS[item.actionBy]}: ` : ""}
                        {item.actionText}
                      </span>
                    )}
                    {item.actionRoute && (
                      <Link
                        {...item.actionRoute}
                        onClick={handleNavigate}
                        className="ml-auto inline-flex items-center gap-1 font-medium text-purple hover:underline focus-visible:rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
                      >
                        <span>{t("common.open")}</span>
                        <ArrowRight aria-hidden="true" className="size-3" />
                      </Link>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <div className="px-4 py-2.5">
            <ul className="divide-y divide-hairline-subtle rounded-[8px] border border-hairline-subtle bg-inset/60 px-3">
              {healthyChecks.map(check => (
                <li key={check.id} className="flex items-center justify-between gap-3 py-1.5 text-xs">
                  <span className="font-medium text-foreground">{check.label}</span>
                  <span className="truncate text-right text-muted-foreground">{check.reason}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Quick access footer */}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-hairline-subtle px-4 py-2.5">
          <span className="sr-only">{t("shell.status.quickLinks")}</span>
          <Link
            to="/sources"
            onClick={handleNavigate}
            className="inline-flex items-center gap-1.5 rounded-[6px] bg-inset px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
          >
            <Database aria-hidden="true" className="size-3.5 text-muted-foreground" strokeWidth={1.8} />
            <span>{t("shell.status.link.sources")}</span>
          </Link>
          {canManageWorkspace && (
            <>
              <Link
                to="/settings/$section"
                params={{ section: "runtime" }}
                onClick={handleNavigate}
                className="inline-flex items-center gap-1.5 rounded-[6px] bg-inset px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
              >
                <Sliders aria-hidden="true" className="size-3.5 text-muted-foreground" strokeWidth={1.8} />
                <span>{t("shell.status.link.runtime")}</span>
              </Link>
              <Link
                to="/settings/$section"
                params={{ section: "models" }}
                onClick={handleNavigate}
                className="inline-flex items-center gap-1.5 rounded-[6px] bg-inset px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
              >
                <Cpu aria-hidden="true" className="size-3.5 text-muted-foreground" strokeWidth={1.8} />
                <span>{t("shell.status.link.models")}</span>
              </Link>
            </>
          )}
        </div>

        <p className="border-t border-hairline-subtle bg-inset px-4 py-2 text-[11px] leading-relaxed text-muted-foreground">{t("shell.status.disclaimer")}</p>
      </PopoverContent>
    </Popover>
  )
}

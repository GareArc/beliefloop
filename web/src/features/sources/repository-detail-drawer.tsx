import {
  IntakeState,
  type PullRequestView,
  RepositoryAction,
  type RepositoryProgress,
  type RepositoryView,
  type SyncAttempt,
  SyncOutcome,
} from "@beliefloop/contracts/http"
import { useNavigate } from "@tanstack/react-router"
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ExternalLink,
  GitMerge,
  GitPullRequest,
  History,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from "lucide-react"
import { useState } from "react"
import { useApiMutation, useApiQuery, usePagedApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { OperationalStateBadge } from "@/components/domain/badges"
import { RelativeTime } from "@/components/domain/relative-time"
import { Button } from "@/components/ui/button"
import { Modal, ModalBody } from "@/components/ui/dialog"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { IngestionSummary } from "@/features/sources/ingestion-summary"
import { AdmittedPanel, formatSyncInterval, PROCESSING_REASON_LABELS, REPOSITORY_REASON_LABELS, splitRepository } from "@/features/sources/intake-helpers"
import { formatDurationMs, repositoryTotalPrs } from "@/features/sources/repositories-utils"
import { followLabel, syncHint } from "@/features/sources/source-scope"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

export type RepositoryDrawerTarget = {
  repository: string
  tab?: "prs" | "syncs"
  prState?: IntakeState | "all"
  prNumber?: number
}

const PR_STATE_FILTERS: Array<{ id: IntakeState | "all"; label: string }> = [
  { id: "all", label: "All" },
  { id: IntakeState.Admitted, label: "Recorded" },
  { id: IntakeState.Pending, label: "Pending" },
  { id: IntakeState.Empty, label: "No beliefs" },
  { id: IntakeState.Failed, label: "Failed" },
]

const ACCESS_LABELS: Record<RepositoryView["access"]["status"], { label: string; className: string }> = {
  authorized: { label: "Access authorized", className: "text-green" },
  denied: { label: "Access denied", className: "text-destructive" },
  not_found: { label: "Not found / no token access", className: "text-warning" },
  unknown: { label: "Access unchecked", className: "text-muted-foreground" },
}

const SYNC_OUTCOME_META: Record<SyncAttempt["outcome"], { label: string; className: string; dotClass: string }> = {
  [SyncOutcome.Completed]: { label: "Completed", className: "text-secondary-text", dotClass: "bg-green" },
  [SyncOutcome.Running]: { label: "Running", className: "text-purple font-medium", dotClass: "bg-purple" },
  [SyncOutcome.Failed]: { label: "Failed", className: "text-destructive font-medium", dotClass: "bg-destructive" },
  [SyncOutcome.Interrupted]: { label: "Interrupted", className: "text-warning font-medium", dotClass: "bg-warning" },
}

function PullRequestDetailBody({
  repository,
  number,
  onBack,
  onCloseDrawer,
}: {
  repository: string
  number: number
  onBack: () => void
  onCloseDrawer: () => void
}) {
  const navigate = useNavigate()
  const pushInspect = useUiStore(state => state.pushInspect)
  const showToast = useUiStore(state => state.showToast)

  const params = { ...splitRepository(repository), number }
  const detailQuery = useApiQuery("getPullRequest", { params })
  const retryMutation = useApiMutation("retryPullRequest")

  const pr = detailQuery.data?.pullRequest
  const admitted = detailQuery.data?.admitted

  const handleRetry = () => {
    retryMutation.mutate(
      { params },
      {
        onSuccess: () => showToast(`Retrying ${repository}#${number}`),
        onError: error => showToast(error.message),
      },
    )
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-secondary-text transition-colors hover:text-foreground"
        >
          <ArrowLeft aria-hidden="true" className="size-3.5" />
          <span>Back to {repository}</span>
        </button>

        {pr && (
          <a
            href={pr.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs font-medium text-secondary-text hover:text-foreground"
          >
            <span>Open on GitHub</span>
            <ExternalLink aria-hidden="true" className="size-3" />
          </a>
        )}
      </div>

      {detailQuery.error && <ApiErrorBanner error={detailQuery.error} onRetry={() => void detailQuery.refetch()} />}

      {detailQuery.isLoading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          <span>Loading pull request details...</span>
        </div>
      ) : pr && admitted ? (
        <>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <OperationalStateBadge state={pr.status.state} />
              <span className="text-xs font-medium text-secondary-text">{PROCESSING_REASON_LABELS[pr.status.reason]}</span>
              {pr.status.until && (
                <span className="text-xs text-muted-foreground">
                  · next <RelativeTime value={pr.status.until} compact />
                </span>
              )}
            </div>
            <h3 className="text-base leading-snug font-semibold text-foreground">{pr.title}</h3>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <GitMerge aria-hidden="true" className="size-3.5 text-purple" />
                <span>
                  Merged <RelativeTime value={pr.mergedAt} />
                </span>
              </span>
              <span aria-hidden="true" className="opacity-55">
                ·
              </span>
              <span className="font-mono text-[11px]">{pr.headRevision.slice(0, 12)}</span>
              <span aria-hidden="true" className="opacity-55">
                ·
              </span>
              <span className="tabular-nums">
                {pr.processing.attempts} {pr.processing.attempts === 1 ? "attempt" : "attempts"} · {pr.beliefCount}{" "}
                {pr.beliefCount === 1 ? "Belief" : "Beliefs"}
              </span>
            </p>
            <p className="text-[11px] text-muted-foreground">Merge time reflects when the PR merged into the tracked branch, not deployment status.</p>
          </div>

          {pr.processing.failure && (
            <div role="alert" className="flex items-start gap-2.5 rounded-[8px] border border-destructive/25 bg-red-bg px-3.5 py-3 text-xs text-destructive">
              <AlertCircle aria-hidden="true" className="mt-0.5 size-4 flex-none" />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-semibold">Processing failed</p>
                <p className="leading-relaxed">{pr.processing.failure.message}</p>
              </div>
            </div>
          )}

          {pr.allowedActions.includes("retry") && (
            <div className="flex items-center gap-2">
              <Button size="sm" disabled={retryMutation.isPending} onClick={handleRetry}>
                <RotateCcw aria-hidden="true" className={cn("size-3.5", retryMutation.isPending && "animate-spin")} />
                <span>{retryMutation.isPending ? "Retrying..." : "Retry pull request"}</span>
              </Button>
            </div>
          )}

          {retryMutation.error && <ApiErrorBanner error={retryMutation.error} />}

          <AdmittedPanel
            admitted={admitted}
            onInspectSource={ref => pushInspect({ type: "source", ref })}
            onInspectBelief={ref => pushInspect({ type: "belief", ref })}
            onOpenFinding={ticketId => {
              onCloseDrawer()
              void navigate({ to: "/findings/$ticketId", params: { ticketId } })
            }}
          />
        </>
      ) : null}
    </div>
  )
}

function SyncHistoryList({ repository, onOpenPullRequest }: { repository: string; onOpenPullRequest: (prNumber: number) => void }) {
  const params = splitRepository(repository)
  const syncsQuery = usePagedApiQuery("listRepositorySyncs", { params, query: { limit: 20 } }, { keepPrevious: true })
  const items = syncsQuery.items ?? []

  if (syncsQuery.error) {
    return <ApiErrorBanner error={syncsQuery.error} onRetry={() => void syncsQuery.refetch()} />
  }

  if (syncsQuery.isLoading && items.length === 0) {
    return (
      <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
        <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
        <span>Loading sync history...</span>
      </div>
    )
  }

  if (items.length === 0) {
    return (
      <div className="rounded-[8px] border border-hairline-subtle bg-inset px-4 py-8 text-center text-xs text-muted-foreground">
        No sync runs recorded for this repository yet.
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      {items.map(attempt => {
        const meta = SYNC_OUTCOME_META[attempt.outcome]
        return (
          <div key={attempt.id} className="flex flex-col gap-2 rounded-[8px] border border-hairline-subtle bg-inset/60 px-3.5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className={cn("inline-flex items-center gap-1.5", meta.className)}>
                {attempt.outcome === SyncOutcome.Running ? (
                  <Loader2 aria-hidden="true" className="size-3 animate-spin" />
                ) : (
                  <span aria-hidden="true" className={cn("size-1.5 rounded-full", meta.dotClass)} />
                )}
                <span>{meta.label}</span>
              </span>
              <span aria-hidden="true" className="text-muted-foreground opacity-55">
                ·
              </span>
              <span className="font-medium text-foreground">{attempt.kind === "backfill" ? "Period" : "Sync"}</span>
              <span aria-hidden="true" className="text-muted-foreground opacity-55">
                ·
              </span>
              <span className="text-muted-foreground tabular-nums">
                {attempt.found} {attempt.found === 1 ? "new PR" : "new PRs"}
              </span>
              <span className="ml-auto flex items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
                <span>{formatDurationMs(attempt.durationMs)}</span>
                <span aria-hidden="true" className="opacity-55">
                  ·
                </span>
                <RelativeTime value={attempt.startedAt} compact />
              </span>
            </div>

            {attempt.failure && (
              <div className="flex items-start gap-2 rounded-[6px] border border-destructive/20 bg-red-bg/80 px-2.5 py-1.5 text-[11px] text-destructive">
                <AlertCircle aria-hidden="true" className="mt-0.5 size-3 flex-none" />
                <span className="leading-relaxed">{attempt.failure.message}</span>
              </div>
            )}

            {attempt.pullRequests.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground">Found:</span>
                {attempt.pullRequests.map(pr => (
                  <button
                    key={pr.number}
                    type="button"
                    onClick={() => onOpenPullRequest(pr.number)}
                    className="cursor-pointer rounded-[5px] border border-hairline-subtle bg-card px-1.5 py-0.5 font-mono text-[11px] font-medium text-purple transition-colors hover:border-purple/40 hover:bg-accent/50"
                  >
                    #{pr.number}
                  </button>
                ))}
              </div>
            )}
          </div>
        )
      })}

      {syncsQuery.hasNextPage && (
        <div className="flex justify-center pt-1">
          <Button variant="ghost" size="sm" disabled={syncsQuery.isFetchingNextPage} onClick={() => void syncsQuery.fetchNextPage()}>
            {syncsQuery.isFetchingNextPage ? "Loading more..." : "Load more sync runs"}
          </Button>
        </div>
      )}
    </div>
  )
}

export function RepositoryDetailDrawer({
  target,
  repo,
  onSync,
  onCheckAccess,
  onImportPeriod,
  onSetSync,
  onSetEnabled,
  progress,
  isBusy,
  onClose,
}: {
  target: RepositoryDrawerTarget | null
  repo: RepositoryView | undefined
  onSync: (repo: RepositoryView) => void
  onCheckAccess: (repo: RepositoryView) => void
  onImportPeriod: (repo: RepositoryView) => void
  onSetSync: (repo: RepositoryView, continuousSync: boolean) => void
  onSetEnabled: (repo: RepositoryView, enabled: boolean) => void
  progress?: RepositoryProgress
  isBusy: boolean
  onClose: () => void
}) {
  const showToast = useUiStore(state => state.showToast)
  const [activeTab, setActiveTab] = useState<"prs" | "syncs">(target?.tab ?? "prs")
  const [prStateFilter, setPrStateFilter] = useState<IntakeState | "all">(target?.prState ?? "all")
  const [selectedPrNumber, setSelectedPrNumber] = useState<number | null>(target?.prNumber ?? null)
  const [retryingNumber, setRetryingNumber] = useState<number | null>(null)

  const retryPrMutation = useApiMutation("retryPullRequest")

  const params = target ? splitRepository(target.repository) : { owner: "_", name: "_" }
  const prListQuery = usePagedApiQuery(
    "listPullRequests",
    { params, query: { state: prStateFilter === "all" ? undefined : prStateFilter, limit: 20 } },
    { enabled: Boolean(target) && selectedPrNumber === null && activeTab === "prs", keepPrevious: true },
  )

  const prItems = prListQuery.items ?? []
  const totalPrs = repo ? repositoryTotalPrs(repo) : 0
  const can = (action: RepositoryAction) => Boolean(repo?.allowedActions.includes(action))

  const handleRetryPr = (pr: PullRequestView) => {
    setRetryingNumber(pr.number)
    retryPrMutation.mutate(
      { params: { ...splitRepository(pr.repository), number: pr.number }, body: {} },
      {
        onSuccess: () => showToast(`Retrying ${pr.repository}#${pr.number}`),
        onError: error => showToast(error.message),
        onSettled: () => setRetryingNumber(null),
      },
    )
  }

  const drawerTitle = target ? (selectedPrNumber !== null ? `${target.repository}#${selectedPrNumber}` : target.repository) : "Repository"

  return (
    <Modal
      open={Boolean(target)}
      onOpenChange={open => !open && onClose()}
      title={drawerTitle}
      description="Inspect repository collection status, pull requests, and sync history."
      modalStyle="sheet-right"
      extra={
        repo && selectedPrNumber === null ? (
          <a
            href={repo.url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-[var(--radius)] px-2 py-1 text-xs font-medium text-secondary-text hover:bg-hover hover:text-foreground"
          >
            <span>GitHub</span>
            <ExternalLink aria-hidden="true" className="size-3" />
          </a>
        ) : undefined
      }
    >
      <ModalBody className="flex flex-col gap-5">
        {target && selectedPrNumber !== null ? (
          <PullRequestDetailBody
            key={`${target.repository}#${selectedPrNumber}`}
            repository={target.repository}
            number={selectedPrNumber}
            onBack={() => setSelectedPrNumber(null)}
            onCloseDrawer={onClose}
          />
        ) : repo ? (
          <>
            {/* Repository summary */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <OperationalStateBadge state={repo.status.state} />
                <span className="text-xs font-medium text-secondary-text">{REPOSITORY_REASON_LABELS[repo.status.reason]}</span>
                <span aria-hidden="true" className="text-muted-foreground opacity-55">
                  ·
                </span>
                <span className="font-mono text-xs text-muted-foreground">{repo.branch}</span>
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <span className={cn("font-medium", ACCESS_LABELS[repo.access.status].className)}>{ACCESS_LABELS[repo.access.status].label}</span>
                <span aria-hidden="true" className="opacity-55">
                  ·
                </span>
                <span>
                  {repo.continuousSync ? (
                    <>
                      {followLabel(repo)}, every {formatSyncInterval(repo.syncEverySeconds)}, for merges since{" "}
                      <RelativeTime value={repo.collectFrom} mode="calendar" compact />
                    </>
                  ) : (
                    followLabel(repo)
                  )}
                </span>
                <span aria-hidden="true" className="opacity-55">
                  ·
                </span>
                <span>
                  {repo.lastSyncedAt ? (
                    <>
                      Last sync <RelativeTime value={repo.lastSyncedAt} compact />
                    </>
                  ) : repo.continuousSync ? (
                    "Never synced"
                  ) : (
                    "Not read as a whole"
                  )}
                </span>
                {repo.status.until && (
                  <>
                    <span aria-hidden="true" className="opacity-55">
                      ·
                    </span>
                    <span>
                      {repo.status.reason === "rate_limited" || repo.status.reason === "access_refused" ? "Paused until " : "Next "}
                      <RelativeTime value={repo.status.until} compact />
                    </span>
                  </>
                )}
              </div>

              {/* Quick actions */}
              {(can(RepositoryAction.Sync) || can(RepositoryAction.CheckAccess) || can(RepositoryAction.Backfill)) && (
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {can(RepositoryAction.Sync) && (
                    <Button size="sm" variant="outline" disabled={isBusy} onClick={() => onSync(repo)}>
                      <RefreshCw aria-hidden="true" className={cn("size-3.5", isBusy && "animate-spin")} />
                      <span>Sync now</span>
                    </Button>
                  )}
                  {can(RepositoryAction.CheckAccess) && (
                    <Button size="sm" variant="outline" disabled={isBusy} onClick={() => onCheckAccess(repo)}>
                      <ShieldCheck aria-hidden="true" className="size-3.5" />
                      <span>Check access</span>
                    </Button>
                  )}
                  {can(RepositoryAction.Backfill) && (
                    <Button size="sm" variant="outline" disabled={isBusy} onClick={() => onImportPeriod(repo)}>
                      <History aria-hidden="true" className="size-3.5" />
                      <span>Import a period</span>
                    </Button>
                  )}
                </div>
              )}
              {can(RepositoryAction.Enable) && (
                <div className="flex items-center justify-between gap-3 rounded-[8px] bg-inset px-3 py-2.5">
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-xs font-medium text-foreground">This repository is disabled</span>
                    <span className="text-[11px] leading-snug text-muted-foreground">Sync and waiting imports are paused. Enabling goes on with both.</span>
                  </span>
                  <Button size="sm" variant="outline" disabled={isBusy} onClick={() => onSetEnabled(repo, true)}>
                    <Play aria-hidden="true" className="size-3.5" />
                    <span>Enable</span>
                  </Button>
                </div>
              )}
              {(can(RepositoryAction.EnableSync) || can(RepositoryAction.DisableSync)) && (
                <div className="flex items-center justify-between gap-3 rounded-[8px] bg-inset px-3 py-2.5">
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-xs font-medium text-foreground">Continuous sync</span>
                    <span className="text-[11px] leading-snug text-muted-foreground">{syncHint(repo)}</span>
                  </span>
                  <Switch
                    label="Continuous sync"
                    checked={repo.continuousSync}
                    disabled={isBusy}
                    onCheckedChange={continuousSync => onSetSync(repo, continuousSync)}
                  />
                </div>
              )}
            </div>

            {repo.failure && (
              <div role="alert" className="flex items-start gap-2 rounded-[8px] border border-destructive/25 bg-red-bg px-3 py-2 text-xs text-destructive">
                <AlertCircle aria-hidden="true" className="mt-0.5 size-3.5 flex-none" />
                <span>{repo.failure.message}</span>
              </div>
            )}

            {repo.pullRequests.failed > 0 && activeTab !== "prs" && (
              <div className="flex flex-wrap items-center gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--warning)_30%,transparent)] bg-difference-soft px-3 py-2 text-xs text-warning">
                <AlertTriangle aria-hidden="true" className="size-3.5 flex-none" />
                <span className="font-medium">
                  {repo.pullRequests.failed} {repo.pullRequests.failed === 1 ? "pull request failed" : "pull requests failed"} processing.
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setPrStateFilter(IntakeState.Failed)
                    setActiveTab("prs")
                  }}
                  className="ml-auto cursor-pointer font-semibold underline hover:opacity-80"
                >
                  View failed PRs
                </button>
              </div>
            )}

            {repo.backfill && (
              <div className="flex flex-col gap-1.5 rounded-[8px] bg-inset px-3 py-2 text-xs text-secondary-text">
                <span className="flex flex-wrap items-center gap-2">
                  <History aria-hidden="true" className="size-3.5 text-purple" />
                  <span>
                    Import of{" "}
                    {repo.backfill.since ? (
                      <>
                        merges since <RelativeTime value={repo.backfill.since} mode="calendar" compact />
                      </>
                    ) : (
                      "every merge"
                    )}
                    {repo.backfill.until && (
                      <>
                        {" "}
                        until <RelativeTime value={repo.backfill.until} mode="calendar" compact />
                      </>
                    )}
                    {repo.backfill.finishedAt ? (
                      " · GitHub was read to the end"
                    ) : repo.backfill.reachedBackTo ? (
                      <>
                        {" "}
                        · read back to <RelativeTime value={repo.backfill.reachedBackTo} mode="calendar" compact />
                      </>
                    ) : (
                      " · GitHub is read next"
                    )}
                  </span>
                </span>
                {progress?.backfill && (
                  <IngestionSummary
                    label="Progress of this period"
                    noun={["pull request", "pull requests"]}
                    counts={progress.backfill.counts}
                    isTotalKnown={progress.backfill.isTotalKnown}
                  />
                )}
              </div>
            )}

            {/* Drawer sub-tabs: Pull requests | Sync history */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline-subtle pt-4">
              <ToggleGroup
                type="single"
                aria-label="Repository details view"
                value={activeTab}
                onValueChange={next => {
                  if (next === "prs" || next === "syncs") setActiveTab(next)
                }}
                className="inline-flex items-center gap-0.5 rounded-[7px] bg-inset p-0.5"
              >
                <ToggleGroupItem
                  value="prs"
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"
                >
                  <GitPullRequest aria-hidden="true" className="size-3.5" />
                  <span>Pull requests</span>
                  <span className="text-[11px] text-muted-foreground tabular-nums">{totalPrs}</span>
                </ToggleGroupItem>
                <ToggleGroupItem
                  value="syncs"
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"
                >
                  <History aria-hidden="true" className="size-3.5" />
                  <span>Sync history</span>
                </ToggleGroupItem>
              </ToggleGroup>
            </div>

            {activeTab === "prs" ? (
              <div className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <ToggleGroup
                    type="single"
                    aria-label={`Filter pull requests for ${repo.repository}`}
                    value={prStateFilter}
                    onValueChange={next => {
                      if (next) setPrStateFilter(next as IntakeState | "all")
                    }}
                    className="gap-1"
                  >
                    {PR_STATE_FILTERS.map(filter => (
                      <ToggleGroupItem key={filter.id} value={filter.id} variant="pill-inset" className="py-0.5">
                        {filter.label}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>

                  <div className="flex items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
                    <span className="text-green">{repo.pullRequests.admitted} recorded</span>
                    {repo.pullRequests.pending > 0 && <span className="text-purple">{repo.pullRequests.pending} pending</span>}
                    {repo.pullRequests.failed > 0 && <span className="font-medium text-destructive">{repo.pullRequests.failed} failed</span>}
                  </div>
                </div>

                {prListQuery.error && <ApiErrorBanner error={prListQuery.error} onRetry={() => void prListQuery.refetch()} />}

                {prListQuery.isLoading ? (
                  <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                    <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                    <span>Loading pull requests...</span>
                  </div>
                ) : prItems.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    {prItems.map(pr => (
                      <div
                        key={pr.number}
                        className="flex flex-wrap items-center gap-2 rounded-[8px] border border-hairline-subtle bg-inset/50 px-3 py-2 text-xs transition-colors hover:border-hairline hover:bg-inset"
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedPrNumber(pr.number)}
                          className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 text-left"
                        >
                          <span className="flex items-center gap-2">
                            <span className="flex-none font-mono font-semibold text-purple">#{pr.number}</span>
                            <span className="truncate font-medium text-foreground">{pr.title}</span>
                          </span>
                          <span className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                            <OperationalStateBadge state={pr.status.state} />
                            <span>{PROCESSING_REASON_LABELS[pr.status.reason]}</span>
                            <span aria-hidden="true" className="opacity-55">
                              ·
                            </span>
                            <span>
                              Merged <RelativeTime value={pr.mergedAt} compact inButton />
                            </span>
                            <span aria-hidden="true" className="opacity-55">
                              ·
                            </span>
                            <span className="tabular-nums">
                              {pr.beliefCount} {pr.beliefCount === 1 ? "Belief" : "Beliefs"}
                            </span>
                          </span>
                          {pr.processing.failure && <span className="text-[11px] text-destructive">{pr.processing.failure.message}</span>}
                        </button>

                        {pr.allowedActions.includes("retry") && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={retryPrMutation.isPending && retryingNumber === pr.number}
                            onClick={() => handleRetryPr(pr)}
                          >
                            <RotateCcw
                              aria-hidden="true"
                              className={cn("size-3", retryPrMutation.isPending && retryingNumber === pr.number && "animate-spin")}
                            />
                            <span>Retry</span>
                          </Button>
                        )}
                      </div>
                    ))}

                    {prListQuery.hasNextPage && (
                      <div className="flex justify-center pt-1">
                        <Button variant="ghost" size="sm" disabled={prListQuery.isFetchingNextPage} onClick={() => void prListQuery.fetchNextPage()}>
                          {prListQuery.isFetchingNextPage ? "Loading more..." : "Load more pull requests"}
                        </Button>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="rounded-[8px] border border-hairline-subtle bg-inset px-4 py-6 text-center text-xs text-muted-foreground">
                    {prStateFilter === "all" ? "No merged pull requests collected for this repository yet." : `No pull requests in "${prStateFilter}" state.`}
                  </p>
                )}
              </div>
            ) : (
              <SyncHistoryList repository={repo.repository} onOpenPullRequest={prNumber => setSelectedPrNumber(prNumber)} />
            )}
          </>
        ) : null}
      </ModalBody>
    </Modal>
  )
}

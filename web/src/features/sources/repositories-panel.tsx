import { type IntakeCapabilities, IntakeState, type PullRequestView, RepositoryAction, type RepositoryView } from "@contracts/http"
import { useNavigate } from "@tanstack/react-router"
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  GitMerge,
  GitPullRequest,
  History,
  Info,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from "lucide-react"
import { type FormEvent, useState } from "react"
import { useApiMutation, useApiQuery, usePagedApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { OperationalStateBadge } from "@/components/domain/badges"
import { RelativeTime } from "@/components/domain/relative-time"
import { Button } from "@/components/ui/button"
import { Modal, ModalBody, ModalFooter } from "@/components/ui/dialog"
import { EmptyState } from "@/components/ui/empty-state"
import { ErrorText, Field, Input } from "@/components/ui/input"
import { AdmittedPanel, formatSyncInterval, PROCESSING_REASON_LABELS, REPOSITORY_REASON_LABELS, splitRepository } from "@/features/sources/intake-helpers"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

const REPO_NAME_PATTERN = /^[\w.-]+\/[\w.-]+$/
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

function defaultSinceDate(): string {
  const d = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000)
  return d.toISOString().slice(0, 10)
}

function PullRequestDetailDrawer({ target, onClose }: { target: { repository: string; number: number } | null; onClose: () => void }) {
  const navigate = useNavigate()
  const pushInspect = useUiStore(state => state.pushInspect)
  const showToast = useUiStore(state => state.showToast)

  const params = target ? { ...splitRepository(target.repository), number: target.number } : { owner: "_", name: "_", number: 1 }
  const detailQuery = useApiQuery("getPullRequest", { params }, { enabled: Boolean(target) })
  const retryMutation = useApiMutation("retryPullRequest")

  const pr = detailQuery.data?.pullRequest
  const admitted = detailQuery.data?.admitted

  const handleRetry = () => {
    if (!target) return
    retryMutation.mutate(
      { params },
      {
        onSuccess: () => showToast(`Retrying ${target.repository}#${target.number}`),
        onError: error => showToast(error.message),
      },
    )
  }

  return (
    <Modal
      open={Boolean(target)}
      onOpenChange={open => !open && onClose()}
      title={target ? `${target.repository}#${target.number}` : "Pull request"}
      description="Inspect merged pull request ingestion status and admitted records."
      modalStyle="sheet-right"
      extra={
        pr ? (
          <a
            href={pr.url}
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
                onClose()
                void navigate({ to: "/findings", search: { ticket: ticketId } })
              }}
            />
          </>
        ) : null}
      </ModalBody>
    </Modal>
  )
}

function RepositoryCard({
  repo,
  onSelectPullRequest,
}: {
  repo: RepositoryView
  onSelectPullRequest: (target: { repository: string; number: number }) => void
}) {
  const showToast = useUiStore(state => state.showToast)
  const params = splitRepository(repo.repository)

  const [historyOpen, setHistoryOpen] = useState(false)
  const [stateFilter, setStateFilter] = useState<IntakeState | "all">("all")
  const [backfillOpen, setBackfillOpen] = useState(false)
  const [sinceDate, setSinceDate] = useState(defaultSinceDate)
  const [todayDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false)
  const [retryingNumber, setRetryingNumber] = useState<number | null>(null)

  const setMutation = useApiMutation("setRepository")
  const checkMutation = useApiMutation("checkRepository")
  const syncMutation = useApiMutation("syncRepository")
  const backfillMutation = useApiMutation("backfillRepository")
  const archiveMutation = useApiMutation("archiveRepository")
  const restoreMutation = useApiMutation("restoreRepository")
  const retryPrMutation = useApiMutation("retryPullRequest")

  const prListQuery = usePagedApiQuery(
    "listPullRequests",
    { params, query: { state: stateFilter === "all" ? undefined : stateFilter, limit: 20 } },
    { enabled: historyOpen, keepPrevious: true },
  )

  const can = (action: RepositoryAction) => repo.allowedActions.includes(action)
  const anyPending =
    setMutation.isPending ||
    checkMutation.isPending ||
    syncMutation.isPending ||
    backfillMutation.isPending ||
    archiveMutation.isPending ||
    restoreMutation.isPending
  const actionError = setMutation.error ?? checkMutation.error ?? syncMutation.error ?? backfillMutation.error ?? archiveMutation.error ?? restoreMutation.error

  const accessMeta = ACCESS_LABELS[repo.access.status]
  const totalPrs = repo.pullRequests.admitted + repo.pullRequests.pending + repo.pullRequests.empty + repo.pullRequests.failed

  const openFailedPrs = () => {
    setStateFilter(IntakeState.Failed)
    setHistoryOpen(true)
  }

  const handleBackfillSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (!sinceDate) return
    const iso = new Date(`${sinceDate}T00:00:00.000Z`).toISOString()
    backfillMutation.mutate(
      { params, body: { since: iso } },
      {
        onSuccess: () => {
          setBackfillOpen(false)
          showToast(`Backfill queued for ${repo.repository} since ${sinceDate}`)
        },
        onError: error => showToast(error.message),
      },
    )
  }

  const handleArchiveConfirm = () => {
    archiveMutation.mutate(
      { params, body: {} },
      {
        onSuccess: () => {
          setArchiveConfirmOpen(false)
          showToast(`Archived ${repo.repository}`)
        },
        onError: error => showToast(error.message),
      },
    )
  }

  const handleRetryPr = (pr: PullRequestView) => {
    setRetryingNumber(pr.number)
    retryPrMutation.mutate(
      { params: { ...params, number: pr.number }, body: {} },
      {
        onSuccess: () => showToast(`Retrying ${repo.repository}#${pr.number}`),
        onError: error => showToast(error.message),
        onSettled: () => setRetryingNumber(null),
      },
    )
  }

  const prItems = prListQuery.items ?? []

  return (
    <article
      className={cn(
        "flex flex-col rounded-[10px] border bg-card transition-colors",
        repo.status.state === "degraded"
          ? "border-[color-mix(in_srgb,var(--warning)_35%,var(--hairline))]"
          : repo.status.state === "failed"
            ? "border-[color-mix(in_srgb,var(--destructive)_32%,var(--hairline))]"
            : "border-hairline",
      )}
    >
      <div className="flex flex-col gap-3 p-4">
        {/* Header row */}
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="inline-flex items-center gap-1.5">
                <GitPullRequest aria-hidden="true" className="size-4 flex-none text-observed" />
                <h3 className="font-mono text-sm font-semibold text-foreground">{repo.repository}</h3>
                <a
                  href={repo.url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Open ${repo.repository} on GitHub`}
                  className="inline-flex items-center text-icon hover:text-foreground"
                >
                  <ExternalLink aria-hidden="true" className="size-3.5" />
                </a>
                <span className="font-mono text-xs text-muted-foreground">({repo.branch})</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <OperationalStateBadge state={repo.status.state} />
                <span className="text-xs text-secondary-text">{REPOSITORY_REASON_LABELS[repo.status.reason]}</span>
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <span className={cn("font-medium", accessMeta.className)}>{accessMeta.label}</span>
              <span aria-hidden="true" className="opacity-55">
                ·
              </span>
              <span>
                Collecting since <RelativeTime value={repo.collectFrom} mode="calendar" compact />
              </span>
              <span aria-hidden="true" className="opacity-55">
                ·
              </span>
              <span>
                {repo.lastSyncedAt ? (
                  <>
                    Last sync <RelativeTime value={repo.lastSyncedAt} compact />
                  </>
                ) : (
                  "Never synced"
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
          </div>

          {/* Actions strictly driven by allowedActions */}
          {repo.allowedActions.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {can(RepositoryAction.Sync) && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={anyPending}
                  onClick={() =>
                    syncMutation.mutate(
                      { params, body: {} },
                      {
                        onSuccess: () => showToast(`Sync requested for ${repo.repository}`),
                        onError: error => showToast(error.message),
                      },
                    )
                  }
                >
                  <RefreshCw aria-hidden="true" className={cn("size-3.5", syncMutation.isPending && "animate-spin")} />
                  <span>Sync now</span>
                </Button>
              )}
              {can(RepositoryAction.CheckAccess) && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={anyPending}
                  onClick={() =>
                    checkMutation.mutate(
                      { params, body: {} },
                      {
                        onSuccess: updated => showToast(`${repo.repository}: ${ACCESS_LABELS[updated.access.status].label}`),
                        onError: error => showToast(error.message),
                      },
                    )
                  }
                >
                  <ShieldCheck aria-hidden="true" className="size-3.5" />
                  <span>Check access</span>
                </Button>
              )}
              {can(RepositoryAction.Backfill) && (
                <Button size="sm" variant="outline" disabled={anyPending} onClick={() => setBackfillOpen(true)}>
                  <History aria-hidden="true" className="size-3.5" />
                  <span>Backfill</span>
                </Button>
              )}
              {can(RepositoryAction.Enable) && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={anyPending}
                  onClick={() =>
                    setMutation.mutate(
                      { params, body: { enabled: true } },
                      {
                        onSuccess: () => showToast(`Enabled ${repo.repository}`),
                        onError: error => showToast(error.message),
                      },
                    )
                  }
                >
                  <Play aria-hidden="true" className="size-3.5" />
                  <span>Enable</span>
                </Button>
              )}
              {can(RepositoryAction.Disable) && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={anyPending}
                  onClick={() =>
                    setMutation.mutate(
                      { params, body: { enabled: false } },
                      {
                        onSuccess: () => showToast(`Disabled ${repo.repository}`),
                        onError: error => showToast(error.message),
                      },
                    )
                  }
                >
                  <Pause aria-hidden="true" className="size-3.5" />
                  <span>Disable</span>
                </Button>
              )}
              {can(RepositoryAction.Archive) && (
                <Button size="sm" variant="ghost" disabled={anyPending} onClick={() => setArchiveConfirmOpen(true)}>
                  <Archive aria-hidden="true" className="size-3.5" />
                  <span>Archive</span>
                </Button>
              )}
              {can(RepositoryAction.Restore) && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={anyPending}
                  onClick={() =>
                    restoreMutation.mutate(
                      { params, body: {} },
                      {
                        onSuccess: () => showToast(`Restored ${repo.repository} (disabled until enabled)`),
                        onError: error => showToast(error.message),
                      },
                    )
                  }
                >
                  <ArchiveRestore aria-hidden="true" className="size-3.5" />
                  <span>Restore</span>
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Repository-level failure alert */}
        {repo.failure && (
          <div role="alert" className="flex items-start gap-2 rounded-[8px] border border-destructive/25 bg-red-bg px-3 py-2 text-xs text-destructive">
            <AlertCircle aria-hidden="true" className="mt-0.5 size-3.5 flex-none" />
            <span>{repo.failure.message}</span>
          </div>
        )}

        {/* Degraded / failed PRs notice (shown even if another status reason takes precedence) */}
        {repo.pullRequests.failed > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--warning)_30%,transparent)] bg-difference-soft px-3 py-2 text-xs text-warning">
            <AlertTriangle aria-hidden="true" className="size-3.5 flex-none" />
            <span className="font-medium">
              {repo.pullRequests.failed} {repo.pullRequests.failed === 1 ? "pull request failed" : "pull requests failed"} processing.
            </span>
            <button type="button" onClick={openFailedPrs} className="ml-auto cursor-pointer font-semibold underline hover:opacity-80">
              View failed PRs
            </button>
          </div>
        )}

        {/* Backfill progress */}
        {repo.backfill && (
          <div className="flex flex-wrap items-center gap-2 rounded-[8px] bg-inset px-3 py-2 text-xs text-secondary-text">
            <History aria-hidden="true" className="size-3.5 text-purple" />
            <span>
              Backfill {repo.backfill.finishedAt ? "listing finished" : "in progress"}
              {repo.backfill.since ? (
                <>
                  {" "}
                  since <RelativeTime value={repo.backfill.since} mode="calendar" compact />
                </>
              ) : null}
              {repo.backfill.reachedBackTo ? (
                <>
                  {" "}
                  · reached <RelativeTime value={repo.backfill.reachedBackTo} mode="calendar" compact />
                </>
              ) : null}
            </span>
          </div>
        )}

        {actionError && <ApiErrorBanner error={actionError} />}

        {/* PR counts strip & history expander */}
        <div className="flex flex-wrap items-center gap-3 border-t border-hairline-subtle pt-2.5 text-xs">
          <button
            type="button"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen(prev => !prev)}
            className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-secondary-text transition-colors hover:text-foreground"
          >
            {historyOpen ? <ChevronDown aria-hidden="true" className="size-3.5" /> : <ChevronRight aria-hidden="true" className="size-3.5" />}
            <span>Pull request history ({totalPrs})</span>
          </button>

          <div className="ml-auto flex flex-wrap items-center gap-2.5 text-muted-foreground tabular-nums">
            <span className="text-green">{repo.pullRequests.admitted} recorded</span>
            {repo.pullRequests.pending > 0 && (
              <span className="text-purple">
                {repo.pullRequests.pending} pending
                {repo.runningPullRequests > 0 ? ` (${repo.runningPullRequests} running)` : ""}
              </span>
            )}
            {repo.pullRequests.empty > 0 && <span>{repo.pullRequests.empty} no beliefs</span>}
            {repo.pullRequests.failed > 0 && <span className="font-medium text-destructive">{repo.pullRequests.failed} failed</span>}
          </div>
        </div>
      </div>

      {/* Expandable Pull Request history */}
      {historyOpen && (
        <div className="border-t border-hairline-subtle bg-inset px-4 py-3">
          <div className="mb-2.5 flex flex-wrap items-center gap-1" role="group" aria-label={`Filter pull requests for ${repo.repository}`}>
            {PR_STATE_FILTERS.map(filter => {
              const active = stateFilter === filter.id
              return (
                <button
                  key={filter.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setStateFilter(filter.id)}
                  className={cn(
                    "cursor-pointer rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors",
                    active ? "bg-accent text-purple" : "text-secondary-text hover:bg-hover hover:text-foreground",
                  )}
                >
                  {filter.label}
                </button>
              )
            })}
          </div>

          {prListQuery.error && <ApiErrorBanner error={prListQuery.error} onRetry={() => void prListQuery.refetch()} />}

          {prListQuery.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
              <span>Loading pull requests...</span>
            </div>
          ) : prItems.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              {prItems.map(pr => (
                <div
                  key={pr.number}
                  className="flex flex-wrap items-center gap-2 rounded-[8px] border border-hairline-subtle bg-card px-3 py-2 text-xs transition-colors hover:border-hairline"
                >
                  <button
                    type="button"
                    onClick={() => onSelectPullRequest({ repository: pr.repository, number: pr.number })}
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
                    <Button size="sm" variant="outline" disabled={retryPrMutation.isPending && retryingNumber === pr.number} onClick={() => handleRetryPr(pr)}>
                      <RotateCcw aria-hidden="true" className={cn("size-3", retryPrMutation.isPending && retryingNumber === pr.number && "animate-spin")} />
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
            <p className="py-4 text-center text-xs text-muted-foreground">
              {stateFilter === "all" ? "No merged pull requests collected for this repository yet." : `No pull requests in "${stateFilter}" state.`}
            </p>
          )}
        </div>
      )}

      {/* Backfill modal */}
      <Modal
        open={backfillOpen}
        onOpenChange={open => !open && setBackfillOpen(false)}
        title={`Backfill · ${repo.repository}`}
        description="Collect merged pull requests from an earlier date."
        modalStyle="compact"
      >
        <form onSubmit={handleBackfillSubmit}>
          <ModalBody className="flex flex-col gap-3">
            <p className="text-xs leading-relaxed text-secondary-text">
              Collects pull requests merged into <span className="font-mono">{repo.branch}</span> since the chosen date. Already-known pull requests are never
              re-read.
            </p>
            <Field label="Collect merged PRs since" htmlFor={`backfill-${repo.repository}`} required>
              <Input
                id={`backfill-${repo.repository}`}
                data-initial=""
                type="date"
                value={sinceDate}
                max={todayDate}
                onChange={event => setSinceDate(event.target.value)}
                required
              />
            </Field>
            {backfillMutation.error && <ApiErrorBanner error={backfillMutation.error} />}
          </ModalBody>
          <ModalFooter>
            <Button type="button" variant="outline" onClick={() => setBackfillOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!sinceDate || backfillMutation.isPending}>
              {backfillMutation.isPending ? "Starting backfill..." : "Start backfill"}
            </Button>
          </ModalFooter>
        </form>
      </Modal>

      {/* Archive confirmation modal */}
      <Modal
        open={archiveConfirmOpen}
        onOpenChange={open => !open && setArchiveConfirmOpen(false)}
        title={`Archive ${repo.repository}?`}
        description="Confirm archiving this repository subscription."
        modalStyle="compact"
      >
        <ModalBody className="space-y-2">
          <p className="text-sm leading-relaxed text-secondary-text">
            Archiving hides <strong>{repo.repository}</strong> from the active list and stops future collection. All extracted Beliefs, sources, and findings
            remain readable, and you can restore the repository later.
          </p>
          {archiveMutation.error && <ApiErrorBanner error={archiveMutation.error} />}
        </ModalBody>
        <ModalFooter>
          <Button type="button" variant="outline" onClick={() => setArchiveConfirmOpen(false)}>
            Cancel
          </Button>
          <Button type="button" variant="destructive" disabled={archiveMutation.isPending} onClick={handleArchiveConfirm}>
            {archiveMutation.isPending ? "Archiving..." : "Archive repository"}
          </Button>
        </ModalFooter>
      </Modal>
    </article>
  )
}

export function RepositoriesPanel({ canManageSources, capabilities }: { canManageSources: boolean; capabilities?: IntakeCapabilities["github"] }) {
  const showToast = useUiStore(state => state.showToast)
  const [showArchived, setShowArchived] = useState(false)
  const [repoInput, setRepoInput] = useState("")
  const [inputError, setInputError] = useState<string | null>(null)
  const [selectedPr, setSelectedPr] = useState<{ repository: string; number: number } | null>(null)

  const activeReposQuery = useApiQuery("listRepositories", { query: { archived: false } })
  const archivedReposQuery = useApiQuery("listRepositories", { query: { archived: true } })
  const addMutation = useApiMutation("addRepository")

  const activeRepos = activeReposQuery.data?.repositories ?? []
  const archivedRepos = archivedReposQuery.data?.repositories ?? []
  const currentQuery = showArchived ? archivedReposQuery : activeReposQuery
  const visibleRepos = showArchived ? archivedRepos : activeRepos

  const handleAdd = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = repoInput.trim()
    if (!REPO_NAME_PATTERN.test(trimmed)) {
      setInputError("Use GitHub owner/name format (for example, acme/gateway).")
      return
    }
    setInputError(null)
    addMutation.mutate(
      { body: { repository: trimmed } },
      {
        onSuccess: added => {
          setRepoInput("")
          setShowArchived(false)
          showToast(`Added repository ${added.repository}`)
        },
        onError: error => showToast(error.message),
      },
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Capabilities banner */}
      {capabilities && (
        <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-hairline-subtle bg-inset px-4 py-3 text-xs text-secondary-text">
          <Info aria-hidden="true" className="size-4 flex-none text-purple" />
          <span>
            Collects merged pull requests into <span className="font-mono font-semibold text-foreground">{capabilities.branch}</span> every{" "}
            <strong>{formatSyncInterval(capabilities.syncEverySeconds)}</strong>.{" "}
            {capabilities.hasToken ? "Server token configured (private & public repos)." : "Public repositories only (no server GitHub token configured)."}
          </span>
        </div>
      )}

      {/* Toolbar: Add repository (Admin) + Active/Archived switch */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        {canManageSources ? (
          <form onSubmit={handleAdd} className="flex min-w-[260px] flex-1 flex-col gap-1 sm:max-w-md">
            <div className="flex items-center gap-2">
              <Input
                value={repoInput}
                onChange={event => {
                  setRepoInput(event.target.value)
                  if (inputError) setInputError(null)
                }}
                placeholder="owner/name (e.g. acme/gateway)"
                aria-label="GitHub repository owner and name"
                className="py-2 font-mono text-xs"
              />
              <Button type="submit" size="sm" disabled={addMutation.isPending || !repoInput.trim()}>
                <Plus aria-hidden="true" className="size-3.5" />
                <span>{addMutation.isPending ? "Adding..." : "Add repo"}</span>
              </Button>
            </div>
            <ErrorText>{inputError ?? addMutation.error?.message}</ErrorText>
          </form>
        ) : (
          <p className="text-xs text-muted-foreground">Read-only view. Only workspace Admins can add or manage repositories.</p>
        )}

        <div className="flex items-center gap-1 rounded-[var(--radius)] bg-inset p-1" role="group" aria-label="Repository visibility filter">
          <button
            type="button"
            aria-pressed={!showArchived}
            onClick={() => setShowArchived(false)}
            className={cn(
              "cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium transition-colors",
              !showArchived ? "bg-card text-foreground shadow-xs" : "text-secondary-text hover:text-foreground",
            )}
          >
            Active ({activeRepos.length})
          </button>
          <button
            type="button"
            aria-pressed={showArchived}
            onClick={() => setShowArchived(true)}
            className={cn(
              "cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium transition-colors",
              showArchived ? "bg-card text-foreground shadow-xs" : "text-secondary-text hover:text-foreground",
            )}
          >
            Archived ({archivedRepos.length})
          </button>
        </div>
      </div>

      {currentQuery.error && <ApiErrorBanner error={currentQuery.error} onRetry={() => void currentQuery.refetch()} />}

      {currentQuery.isLoading ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          <span>Loading repositories...</span>
        </div>
      ) : visibleRepos.length > 0 ? (
        <div className="flex flex-col gap-3">
          {visibleRepos.map(repo => (
            <RepositoryCard key={repo.repository} repo={repo} onSelectPullRequest={setSelectedPr} />
          ))}
        </div>
      ) : (
        <EmptyState
          icon={showArchived ? Archive : GitPullRequest}
          title={showArchived ? "No archived repositories" : "No GitHub repositories connected"}
          description={
            showArchived
              ? "Archived repositories stop collecting while preserving admitted Beliefs and sources."
              : canManageSources
                ? "Add a GitHub repository in owner/name format above to start collecting merged pull requests."
                : "Ask a workspace Admin to connect a GitHub repository."
          }
        />
      )}

      <PullRequestDetailDrawer target={selectedPr} onClose={() => setSelectedPr(null)} />
    </div>
  )
}

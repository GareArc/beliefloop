import { type IntakeCapabilities, IntakeState, OperationalState, RepositoryAction, type RepositoryView } from "@beliefloop/contracts/http"
import {
  Archive,
  ArchiveRestore,
  ArrowUpDown,
  ExternalLink,
  GitPullRequest,
  History,
  Info,
  Loader2,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from "lucide-react"
import { type FormEvent, useMemo, useState } from "react"
import { useApiMutation, useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { RelativeTime } from "@/components/domain/relative-time"
import { ConfirmDialog } from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Modal, ModalBody, ModalFooter } from "@/components/ui/dialog"
import { Dropdown, DropdownItem, DropdownLabel, DropdownRadioGroup, DropdownRadioItem, DropdownSeparator } from "@/components/ui/dropdown-menu"
import { EmptyState } from "@/components/ui/empty-state"
import { ErrorText, Field, Input } from "@/components/ui/input"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip } from "@/components/ui/tooltip"
import { formatSyncInterval, REPOSITORY_REASON_LABELS, splitRepository } from "@/features/sources/intake-helpers"
import {
  filterAndSortRepositories,
  REPOSITORY_SORT_LABELS,
  type RepositoryFilter,
  repositoryNeedsAttention,
  type RepositorySort,
  repositorySummaryCounts,
  repositoryTotalPrs,
} from "@/features/sources/repositories-utils"
import { RepositoryDetailDrawer, type RepositoryDrawerTarget } from "@/features/sources/repository-detail-drawer"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

const REPO_NAME_PATTERN = /^[\w.-]+\/[\w.-]+$/

const ACCESS_SHORT_LABELS: Record<RepositoryView["access"]["status"], string> = {
  authorized: "Access authorized",
  denied: "Access denied",
  not_found: "Not found / no token access",
  unknown: "Access unchecked",
}

const COMPACT_REPO_STATUS_LABELS: Record<RepositoryView["status"]["reason"], string> = {
  archived: "Archived",
  disabled: "Disabled",
  syncing: "Syncing",
  access_refused: "Access refused",
  rate_limited: "Rate limited",
  sync_due: "Sync due",
  sync_failed: "Sync failed",
  processing: "Processing",
  model_unconfigured: "Model needed",
  processing_queued: "Queued",
  pull_requests_failed: "PRs failed",
  nothing_collected: "No PRs yet",
  up_to_date: "Up to date",
}

function defaultSinceDate(): string {
  const d = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000)
  return d.toISOString().slice(0, 10)
}

function RepositoryStatusCell({ repo }: { repo: RepositoryView }) {
  const { state, reason } = repo.status
  const label = COMPACT_REPO_STATUS_LABELS[reason]
  const fullLabel = REPOSITORY_REASON_LABELS[reason]

  const details: Array<{ key: string; node: React.ReactNode }> = []
  if (repo.failure) {
    details.push({ key: "failure", node: repo.failure.message })
  }
  if (repo.backfill && !repo.backfill.finishedAt) {
    details.push({
      key: "backfill",
      node: repo.backfill.since ? (
        <span>
          Backfill in progress since <RelativeTime value={repo.backfill.since} mode="calendar" compact />
        </span>
      ) : (
        "Backfill in progress"
      ),
    })
  }

  let toneClass = "text-secondary-text"
  let indicator: React.ReactNode = (
    <span aria-hidden="true" className={cn("size-1.5 flex-none rounded-full", reason === "up_to_date" ? "bg-green" : "bg-muted-foreground/50")} />
  )

  if (state === OperationalState.Failed || reason === "access_refused" || reason === "sync_failed") {
    toneClass = "font-medium text-destructive"
    indicator = <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-current" />
  } else if (state === OperationalState.Degraded || reason === "rate_limited" || reason === "pull_requests_failed") {
    toneClass = "font-medium text-warning"
    indicator = <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-current" />
  } else if (state === OperationalState.Running || reason === "syncing" || reason === "processing") {
    toneClass = "font-medium text-purple"
    indicator = <Loader2 aria-hidden="true" className="size-3 flex-none animate-spin" />
  } else if (state === OperationalState.Waiting || reason === "sync_due" || reason === "processing_queued") {
    toneClass = "text-secondary-text"
    indicator = <span aria-hidden="true" className="size-1.5 flex-none rounded-full bg-purple/70" />
  }

  return (
    <span title={details.length === 0 ? fullLabel : undefined} className={cn("flex w-full min-w-0 items-center gap-1.5 text-xs", toneClass)}>
      {indicator}
      <span className="truncate">{label}</span>
      {details.length > 0 && (
        <Tooltip
          delayDuration={120}
          className="max-w-[280px] whitespace-normal border border-hairline bg-card px-3 py-2 leading-relaxed text-foreground"
          content={
            <div className="flex flex-col gap-1">
              {details.map(item => (
                <div key={item.key}>{item.node}</div>
              ))}
            </div>
          }
        >
          <button
            type="button"
            aria-label={`Status details for ${repo.repository}`}
            className="inline-flex flex-none cursor-help items-center justify-center rounded-full p-0.5 text-current opacity-75 transition-opacity hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
          >
            <Info aria-hidden="true" className="size-3.5" />
          </button>
        </Tooltip>
      )}
    </span>
  )
}

function AddRepositoryModal({
  open,
  branch,
  onAdded,
  onClose,
}: {
  open: boolean
  branch?: string
  onAdded: (repo: RepositoryView) => void
  onClose: () => void
}) {
  const showToast = useUiStore(state => state.showToast)
  const [repoInput, setRepoInput] = useState("")
  const [inputError, setInputError] = useState<string | null>(null)
  const addMutation = useApiMutation("addRepository")

  const handleClose = () => {
    setRepoInput("")
    setInputError(null)
    addMutation.reset()
    onClose()
  }

  const handleSubmit = (event: FormEvent) => {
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
          showToast(`Added repository ${added.repository}`)
          onAdded(added)
          handleClose()
        },
        onError: error => showToast(error.message),
      },
    )
  }

  return (
    <Modal
      open={open}
      onOpenChange={next => !next && handleClose()}
      title="Add GitHub repository"
      description="Connect a repository to collect merged pull requests."
      modalStyle="compact"
      locked={addMutation.isPending}
    >
      <form onSubmit={handleSubmit}>
        <ModalBody className="flex flex-col gap-3">
          <p className="text-xs leading-relaxed text-secondary-text">
            Collects pull requests merged into <span className="font-mono font-medium text-foreground">{branch ?? "main"}</span> from the moment the repository
            is added. Earlier PRs can be brought in with Backfill.
          </p>
          <Field label="Repository" htmlFor="add-github-repo-input" required hint="Enter GitHub owner/name (for example, acme/gateway).">
            <Input
              id="add-github-repo-input"
              data-initial=""
              value={repoInput}
              disabled={addMutation.isPending}
              onChange={event => {
                setRepoInput(event.target.value)
                if (inputError) setInputError(null)
              }}
              placeholder="owner/name"
              className="font-mono text-xs"
            />
          </Field>
          <ErrorText>{inputError ?? addMutation.error?.message}</ErrorText>
        </ModalBody>
        <ModalFooter>
          <Button type="button" variant="outline" disabled={addMutation.isPending} onClick={handleClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={addMutation.isPending || !repoInput.trim()}>
            <Plus aria-hidden="true" className="size-3.5" />
            <span>{addMutation.isPending ? "Adding..." : "Add repository"}</span>
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  )
}

function RepositoryRow({
  repo,
  isBusy,
  onInspect,
  onSync,
  onCheckAccess,
  onOpenBackfill,
  onSetEnabled,
  onRestore,
  onRequestArchive,
}: {
  repo: RepositoryView
  isBusy: boolean
  onInspect: (target: RepositoryDrawerTarget) => void
  onSync: (repo: RepositoryView) => void
  onCheckAccess: (repo: RepositoryView) => void
  onOpenBackfill: (repo: RepositoryView) => void
  onSetEnabled: (repo: RepositoryView, enabled: boolean) => void
  onRestore: (repo: RepositoryView) => void
  onRequestArchive: (repo: RepositoryView) => void
}) {
  const can = (action: RepositoryAction) => repo.allowedActions.includes(action)
  const totalPrs = repositoryTotalPrs(repo)
  const attention = repositoryNeedsAttention(repo)

  return (
    <tr className={cn("group border-b border-hairline-subtle transition-colors last:border-b-0 hover:bg-hover/55", attention && "bg-red-bg/25")}>
      {/* Repository */}
      <td className="py-2.5 pr-3 pl-4 align-middle">
        <button
          type="button"
          onClick={() => onInspect({ repository: repo.repository, tab: "prs", prState: "all" })}
          className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
        >
          <GitPullRequest aria-hidden="true" className="size-4 flex-none text-observed" />
          <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
            <span title={repo.repository} className="truncate font-mono text-[13px] font-semibold text-foreground group-hover:text-purple">
              {repo.repository}
            </span>
            <span className="flex-none font-mono text-[11px] text-muted-foreground">{repo.branch}</span>
          </span>
        </button>
      </td>

      {/* Status */}
      <td className="whitespace-nowrap px-2.5 py-2.5 align-middle">
        <RepositoryStatusCell repo={repo} />
      </td>

      {/* Pull requests */}
      <td className="whitespace-nowrap px-2.5 py-2.5 align-middle text-xs tabular-nums">
        <button
          type="button"
          onClick={() =>
            onInspect({
              repository: repo.repository,
              tab: "prs",
              prState: repo.pullRequests.failed > 0 ? IntakeState.Failed : "all",
            })
          }
          className="inline-flex cursor-pointer items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-secondary-text transition-colors hover:bg-inset hover:text-foreground"
        >
          <span className={totalPrs > 0 ? "font-medium text-foreground" : "text-muted-foreground"}>{totalPrs}</span>
          {repo.pullRequests.failed > 0 ? (
            <span className="font-medium text-destructive">· {repo.pullRequests.failed} failed</span>
          ) : repo.pullRequests.pending > 0 ? (
            <span className="text-purple">· {repo.pullRequests.pending} pending</span>
          ) : null}
        </button>
      </td>

      {/* Last synced */}
      <td className="whitespace-nowrap px-2.5 py-2.5 text-right align-middle text-xs text-muted-foreground tabular-nums">
        {repo.lastSyncedAt ? <RelativeTime value={repo.lastSyncedAt} compact /> : "Never"}
      </td>

      {/* Actions */}
      <td className="whitespace-nowrap py-2.5 pr-3 pl-2 text-right align-middle">
        <div className="inline-flex items-center justify-end gap-1">
          {can(RepositoryAction.Restore) ? (
            <Button size="sm" variant="ghost" disabled={isBusy} onClick={() => onRestore(repo)} className="h-7 px-2 text-xs text-purple hover:text-purple">
              <ArchiveRestore aria-hidden="true" className="size-3" />
              <span>Restore</span>
            </Button>
          ) : can(RepositoryAction.Sync) ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={isBusy}
              onClick={() => onSync(repo)}
              className="h-7 px-2 text-xs text-secondary-text hover:text-foreground"
            >
              <RefreshCw aria-hidden="true" className={cn("size-3", isBusy && "animate-spin")} />
              <span>Sync</span>
            </Button>
          ) : can(RepositoryAction.CheckAccess) ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={isBusy}
              onClick={() => onCheckAccess(repo)}
              className="h-7 px-2 text-xs text-secondary-text hover:text-foreground"
            >
              <ShieldCheck aria-hidden="true" className="size-3" />
              <span>Check</span>
            </Button>
          ) : null}

          <Dropdown
            align="end"
            trigger={
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={`Actions for ${repo.repository}`}
                className="size-7 p-0 text-muted-foreground hover:text-foreground"
              >
                <MoreHorizontal aria-hidden="true" className="size-4" />
              </Button>
            }
          >
            <DropdownItem icon={GitPullRequest} onSelect={() => onInspect({ repository: repo.repository, tab: "prs", prState: "all" })}>
              Pull requests ({totalPrs})
            </DropdownItem>
            <DropdownItem icon={History} onSelect={() => onInspect({ repository: repo.repository, tab: "syncs" })}>
              Sync history
            </DropdownItem>
            <DropdownItem asChild>
              <a href={repo.url} target="_blank" rel="noreferrer">
                <ExternalLink aria-hidden="true" className="size-4 flex-none text-muted-foreground" strokeWidth={1.8} />
                <span className="flex min-w-0 flex-1 items-center gap-2">Open on GitHub</span>
              </a>
            </DropdownItem>

            {(can(RepositoryAction.Sync) || can(RepositoryAction.CheckAccess) || can(RepositoryAction.Backfill)) && (
              <>
                <DropdownSeparator />
                {can(RepositoryAction.Sync) && (
                  <DropdownItem icon={RefreshCw} disabled={isBusy} onSelect={() => onSync(repo)}>
                    Sync now
                  </DropdownItem>
                )}
                {can(RepositoryAction.CheckAccess) && (
                  <DropdownItem icon={ShieldCheck} disabled={isBusy} onSelect={() => onCheckAccess(repo)}>
                    Check access
                  </DropdownItem>
                )}
                {can(RepositoryAction.Backfill) && (
                  <DropdownItem icon={History} disabled={isBusy} onSelect={() => onOpenBackfill(repo)}>
                    Backfill pull requests…
                  </DropdownItem>
                )}
              </>
            )}

            {(can(RepositoryAction.Enable) || can(RepositoryAction.Disable) || can(RepositoryAction.Restore) || can(RepositoryAction.Archive)) && (
              <>
                <DropdownSeparator />
                {can(RepositoryAction.Enable) && (
                  <DropdownItem icon={Play} disabled={isBusy} onSelect={() => onSetEnabled(repo, true)}>
                    Enable collection
                  </DropdownItem>
                )}
                {can(RepositoryAction.Disable) && (
                  <DropdownItem icon={Pause} disabled={isBusy} onSelect={() => onSetEnabled(repo, false)}>
                    Disable collection
                  </DropdownItem>
                )}
                {can(RepositoryAction.Restore) && (
                  <DropdownItem icon={ArchiveRestore} disabled={isBusy} onSelect={() => onRestore(repo)}>
                    Restore repository
                  </DropdownItem>
                )}
                {can(RepositoryAction.Archive) && (
                  <DropdownItem icon={Archive} danger disabled={isBusy} onSelect={() => onRequestArchive(repo)}>
                    Archive repository…
                  </DropdownItem>
                )}
              </>
            )}
          </Dropdown>
        </div>
      </td>
    </tr>
  )
}

export function RepositoriesPanel({ canManageSources, capabilities }: { canManageSources: boolean; capabilities?: IntakeCapabilities["github"] }) {
  const showToast = useUiStore(state => state.showToast)

  const [filter, setFilter] = useState<RepositoryFilter>("active")
  const [sort, setSort] = useState<RepositorySort>("attention")
  const [query, setQuery] = useState("")
  const [addOpen, setAddOpen] = useState(false)
  const [drawerTarget, setDrawerTarget] = useState<RepositoryDrawerTarget | null>(null)
  const [backfillRepo, setBackfillRepo] = useState<RepositoryView | null>(null)
  const [sinceDate, setSinceDate] = useState(defaultSinceDate)
  const [todayDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [archiveRepo, setArchiveRepo] = useState<RepositoryView | null>(null)
  const [busyRepo, setBusyRepo] = useState<string | null>(null)

  const activeReposQuery = useApiQuery("listRepositories", { query: { archived: false } })
  const archivedReposQuery = useApiQuery("listRepositories", { query: { archived: true } })

  const setMutation = useApiMutation("setRepository")
  const checkMutation = useApiMutation("checkRepository")
  const syncMutation = useApiMutation("syncRepository")
  const backfillMutation = useApiMutation("backfillRepository")
  const archiveMutation = useApiMutation("archiveRepository")
  const restoreMutation = useApiMutation("restoreRepository")

  const activeRepos = useMemo(() => activeReposQuery.data?.repositories ?? [], [activeReposQuery.data?.repositories])
  const archivedRepos = useMemo(() => archivedReposQuery.data?.repositories ?? [], [archivedReposQuery.data?.repositories])
  const allRepos = useMemo(() => [...activeRepos, ...archivedRepos], [activeRepos, archivedRepos])

  const counts = useMemo(() => repositorySummaryCounts(activeRepos, archivedRepos), [activeRepos, archivedRepos])
  const baseList = filter === "archived" ? archivedRepos : activeRepos
  const visibleRepos = useMemo(
    () => filterAndSortRepositories(baseList, { query, onlyAttention: filter === "attention", sort }),
    [baseList, filter, query, sort],
  )

  const currentQuery = filter === "archived" ? archivedReposQuery : activeReposQuery
  const hasAnyRepo = activeRepos.length > 0 || archivedRepos.length > 0
  const isFiltered = query.trim().length > 0 || filter === "attention"
  const drawerRepo = drawerTarget ? allRepos.find(item => item.repository === drawerTarget.repository) : undefined

  const actionError = setMutation.error ?? checkMutation.error ?? syncMutation.error ?? restoreMutation.error
  const anyRowMutationPending = setMutation.isPending || checkMutation.isPending || syncMutation.isPending || restoreMutation.isPending

  const handleSync = (repo: RepositoryView) => {
    setBusyRepo(repo.repository)
    syncMutation.mutate(
      { params: splitRepository(repo.repository), body: {} },
      {
        onSuccess: () => showToast(`Sync requested for ${repo.repository}`),
        onError: error => showToast(error.message),
        onSettled: () => setBusyRepo(null),
      },
    )
  }

  const handleCheckAccess = (repo: RepositoryView) => {
    setBusyRepo(repo.repository)
    checkMutation.mutate(
      { params: splitRepository(repo.repository), body: {} },
      {
        onSuccess: updated => showToast(`${repo.repository}: ${ACCESS_SHORT_LABELS[updated.access.status]}`),
        onError: error => showToast(error.message),
        onSettled: () => setBusyRepo(null),
      },
    )
  }

  const handleSetEnabled = (repo: RepositoryView, enabled: boolean) => {
    setBusyRepo(repo.repository)
    setMutation.mutate(
      { params: splitRepository(repo.repository), body: { enabled } },
      {
        onSuccess: () => showToast(`${enabled ? "Enabled" : "Disabled"} ${repo.repository}`),
        onError: error => showToast(error.message),
        onSettled: () => setBusyRepo(null),
      },
    )
  }

  const handleRestore = (repo: RepositoryView) => {
    setBusyRepo(repo.repository)
    restoreMutation.mutate(
      { params: splitRepository(repo.repository), body: {} },
      {
        onSuccess: () => showToast(`Restored ${repo.repository} (disabled until enabled)`),
        onError: error => showToast(error.message),
        onSettled: () => setBusyRepo(null),
      },
    )
  }

  const handleBackfillSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (!backfillRepo || !sinceDate) return
    const iso = new Date(`${sinceDate}T00:00:00.000Z`).toISOString()
    backfillMutation.mutate(
      { params: splitRepository(backfillRepo.repository), body: { since: iso } },
      {
        onSuccess: () => {
          showToast(`Backfill queued for ${backfillRepo.repository} since ${sinceDate}`)
          setBackfillRepo(null)
        },
        onError: error => showToast(error.message),
      },
    )
  }

  const handleArchiveConfirm = () => {
    if (!archiveRepo) return
    archiveMutation.mutate(
      { params: splitRepository(archiveRepo.repository), body: {} },
      {
        onSuccess: () => {
          showToast(`Archived ${archiveRepo.repository}`)
          setArchiveRepo(null)
        },
        onError: error => showToast(error.message),
      },
    )
  }

  const clearFilters = () => {
    setQuery("")
    if (filter === "attention") setFilter("active")
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Capabilities & Add action */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-muted-foreground">
          {capabilities ? (
            <span>
              Collects merged PRs into <span className="font-mono font-medium text-foreground">{capabilities.branch}</span> every{" "}
              <strong>{formatSyncInterval(capabilities.syncEverySeconds)}</strong> ·{" "}
              {capabilities.hasToken ? "Public & private repositories." : "Public repositories only (no server token)."}
            </span>
          ) : (
            <span>Connect GitHub repositories to collect merged pull requests as workspace evidence.</span>
          )}
        </div>

        {canManageSources && (
          <Button size="sm" onClick={() => setAddOpen(true)}>
            <Plus aria-hidden="true" className="size-3.5" />
            <span>Add repository</span>
          </Button>
        )}
      </div>

      {currentQuery.error && <ApiErrorBanner error={currentQuery.error} onRetry={() => void currentQuery.refetch()} />}
      {actionError && <ApiErrorBanner error={actionError} />}

      {currentQuery.isLoading && !hasAnyRepo ? (
        <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          <span>Loading repositories...</span>
        </div>
      ) : hasAnyRepo ? (
        <>
          {/* Search / Filter / Sort toolbar */}
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative flex min-h-8 min-w-[200px] flex-1 items-center gap-2 rounded-[var(--radius)] bg-input px-2.5 text-muted-foreground focus-within:outline-2 focus-within:outline-[var(--focus)]">
              <Search aria-hidden="true" className="size-3.5 flex-none" />
              <span className="sr-only">Filter repositories by name</span>
              <input
                type="search"
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder="Filter repositories by name…"
                className="w-full min-w-0 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setQuery("")}
                  className="cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X aria-hidden="true" className="size-3" />
                </button>
              )}
            </label>

            <ToggleGroup
              type="single"
              aria-label="Filter repositories"
              value={filter}
              onValueChange={next => {
                if (next === "active" || next === "attention" || next === "archived") setFilter(next)
              }}
              className="inline-flex items-center gap-0.5 rounded-[7px] bg-inset p-0.5"
            >
              <ToggleGroupItem
                value="active"
                className="cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"
              >
                Active <span className="ml-1 text-[11px] text-muted-foreground tabular-nums">{counts.active}</span>
              </ToggleGroupItem>
              <ToggleGroupItem
                value="attention"
                className={cn(
                  "cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium transition-colors data-[state=on]:bg-card data-[state=on]:shadow-xs",
                  counts.attention > 0
                    ? "text-destructive data-[state=on]:text-destructive"
                    : "text-secondary-text hover:text-foreground data-[state=on]:text-foreground",
                )}
              >
                Needs attention <span className="ml-1 text-[11px] opacity-80 tabular-nums">{counts.attention}</span>
              </ToggleGroupItem>
              <ToggleGroupItem
                value="archived"
                className="cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"
              >
                Archived <span className="ml-1 text-[11px] text-muted-foreground tabular-nums">{counts.archived}</span>
              </ToggleGroupItem>
            </ToggleGroup>

            <Dropdown
              align="end"
              trigger={
                <Button type="button" size="sm" variant="outline" className="h-8 gap-1.5 text-xs font-medium text-secondary-text">
                  <ArrowUpDown aria-hidden="true" className="size-3.5" />
                  <span>{REPOSITORY_SORT_LABELS[sort]}</span>
                </Button>
              }
            >
              <DropdownLabel>Sort by</DropdownLabel>
              <DropdownRadioGroup value={sort} onValueChange={next => setSort(next as RepositorySort)}>
                {(Object.keys(REPOSITORY_SORT_LABELS) as RepositorySort[]).map(key => (
                  <DropdownRadioItem key={key} value={key}>
                    {REPOSITORY_SORT_LABELS[key]}
                  </DropdownRadioItem>
                ))}
              </DropdownRadioGroup>
            </Dropdown>
          </div>

          {isFiltered && (
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span className="tabular-nums">
                Showing {visibleRepos.length} of {baseList.length} repositories
              </span>
              <button type="button" onClick={clearFilters} className="cursor-pointer font-medium text-purple hover:underline">
                Reset filters
              </button>
            </div>
          )}

          {/* High-density repositories table */}
          <div className="overflow-hidden rounded-[10px] border border-hairline bg-card">
            {visibleRepos.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[680px] table-fixed border-collapse text-left">
                  <colgroup>
                    <col />
                    <col className="w-[150px]" />
                    <col className="w-[120px]" />
                    <col className="w-[100px]" />
                    <col className="w-[124px]" />
                  </colgroup>
                  <thead>
                    <tr className="border-b border-hairline-subtle bg-inset/70 text-[11px] font-semibold tracking-[0.02em] text-muted-foreground uppercase">
                      <th scope="col" className="py-2 pr-3 pl-4 whitespace-nowrap">
                        Repository
                      </th>
                      <th scope="col" className="px-2.5 py-2 whitespace-nowrap">
                        Status
                      </th>
                      <th scope="col" className="px-2.5 py-2 whitespace-nowrap">
                        Pull requests
                      </th>
                      <th scope="col" className="px-2.5 py-2 text-right whitespace-nowrap">
                        Last synced
                      </th>
                      <th scope="col" className="py-2 pr-3 pl-2 text-right">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRepos.map(repo => (
                      <RepositoryRow
                        key={repo.repository}
                        repo={repo}
                        isBusy={busyRepo === repo.repository && anyRowMutationPending}
                        onInspect={setDrawerTarget}
                        onSync={handleSync}
                        onCheckAccess={handleCheckAccess}
                        onOpenBackfill={next => {
                          setSinceDate(defaultSinceDate())
                          backfillMutation.reset()
                          setBackfillRepo(next)
                        }}
                        onSetEnabled={handleSetEnabled}
                        onRestore={handleRestore}
                        onRequestArchive={next => {
                          archiveMutation.reset()
                          setArchiveRepo(next)
                        }}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
                <p className="text-sm font-medium text-foreground">
                  {filter === "archived" && !query.trim() ? "No archived repositories" : "No repositories match your filter"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {filter === "archived" && !query.trim()
                    ? "Archived repositories stop collecting while preserving admitted Beliefs and sources."
                    : "Try a different keyword or reset the active filter."}
                </p>
                {isFiltered && (
                  <Button size="sm" variant="outline" onClick={clearFilters} className="mt-1">
                    Reset filters
                  </Button>
                )}
              </div>
            )}
          </div>
        </>
      ) : (
        <EmptyState
          icon={GitPullRequest}
          title="No GitHub repositories connected"
          description={
            canManageSources
              ? "Add a GitHub repository in owner/name format to start collecting merged pull requests."
              : "Ask a workspace Admin to connect a GitHub repository."
          }
        >
          {canManageSources && (
            <Button size="sm" onClick={() => setAddOpen(true)}>
              <Plus aria-hidden="true" className="size-3.5" />
              <span>Add repository</span>
            </Button>
          )}
        </EmptyState>
      )}

      <AddRepositoryModal open={addOpen} branch={capabilities?.branch} onAdded={() => setFilter("active")} onClose={() => setAddOpen(false)} />

      <RepositoryDetailDrawer
        key={
          drawerTarget ? `${drawerTarget.repository}:${drawerTarget.tab ?? "prs"}:${drawerTarget.prState ?? "all"}:${drawerTarget.prNumber ?? ""}` : "closed"
        }
        target={drawerTarget}
        repo={drawerRepo}
        isBusy={Boolean(drawerRepo && busyRepo === drawerRepo.repository && anyRowMutationPending)}
        onSync={handleSync}
        onCheckAccess={handleCheckAccess}
        onOpenBackfill={next => {
          setSinceDate(defaultSinceDate())
          backfillMutation.reset()
          setBackfillRepo(next)
        }}
        onClose={() => setDrawerTarget(null)}
      />

      {/* Backfill modal */}
      <Modal
        open={Boolean(backfillRepo)}
        onOpenChange={open => !open && setBackfillRepo(null)}
        title={backfillRepo ? `Backfill · ${backfillRepo.repository}` : "Backfill repository"}
        description="Collect merged pull requests from an earlier date."
        modalStyle="compact"
        locked={backfillMutation.isPending}
      >
        <form onSubmit={handleBackfillSubmit}>
          <ModalBody className="flex flex-col gap-3">
            <p className="text-xs leading-relaxed text-secondary-text">
              Collects pull requests merged into <span className="font-mono">{backfillRepo?.branch ?? "main"}</span> since the chosen date. Already-known pull
              requests are never re-read.
            </p>
            <Field label="Collect merged PRs since" htmlFor="backfill-since-date" required>
              <Input
                id="backfill-since-date"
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
            <Button type="button" variant="outline" disabled={backfillMutation.isPending} onClick={() => setBackfillRepo(null)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!sinceDate || backfillMutation.isPending}>
              {backfillMutation.isPending ? "Starting backfill..." : "Start backfill"}
            </Button>
          </ModalFooter>
        </form>
      </Modal>

      {/* Archive confirmation dialog */}
      <ConfirmDialog
        open={Boolean(archiveRepo)}
        onOpenChange={open => !open && setArchiveRepo(null)}
        title={archiveRepo ? `Archive ${archiveRepo.repository}?` : "Archive repository?"}
        description={
          <>
            Archiving hides <strong>{archiveRepo?.repository}</strong> from the active list and stops future collection. All extracted Beliefs, sources, and
            findings remain readable, and you can restore the repository later.
          </>
        }
        confirmLabel={archiveMutation.isPending ? "Archiving..." : "Archive repository"}
        destructive
        pending={archiveMutation.isPending}
        onConfirm={handleArchiveConfirm}
      >
        {archiveMutation.error && <ApiErrorBanner error={archiveMutation.error} />}
      </ConfirmDialog>
    </div>
  )
}

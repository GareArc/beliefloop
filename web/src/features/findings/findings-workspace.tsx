import { FindingSort, OperationalState } from "@beliefloop/contracts/http"
import { Link, useNavigate } from "@tanstack/react-router"
import { ArrowUpDown, CheckCheck, Inbox, LayoutList, Loader2, Search, X } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { useApiMutation, useApiQuery, usePagedApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { Button } from "@/components/ui/button"
import { Dropdown, DropdownLabel, DropdownRadioGroup, DropdownRadioItem } from "@/components/ui/dropdown-menu"
import { DetailLogoPlaceholder, EmptyState } from "@/components/ui/empty-state"
import { Toggle } from "@/components/ui/toggle-group"
import { ToolButton, Tooltip } from "@/components/ui/tooltip"
import { FindingDetail } from "@/features/findings/finding-detail"
import { ActiveFilterChips, FindingFilterPopover } from "@/features/findings/finding-filter-popover"
import { DEFAULT_FINDINGS_FILTERS, type FindingsViewFilters, SORT_LABELS, toApiFindingFilters } from "@/features/findings/finding-filters"
import { formatUnreadBadgeCount } from "@/features/shell/shell-helpers"
import { useShell } from "@/features/shell/workbench-layout"
import { useI18n } from "@/i18n"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"
import { FindingListItem } from "./finding-list-item"

const MAX_MARK_BATCH = 200

export function FindingsWorkspace({ mode, selectedTicketId, initialTopicId }: { mode: "inbox" | "all"; selectedTicketId?: string; initialTopicId?: string }) {
  const isInbox = mode === "inbox"
  const navigate = useNavigate()
  const { t } = useI18n()
  const { menuButton, statusIndicator, isNarrow } = useShell()
  const activeModal = useUiStore(state => state.activeModal)
  const showToast = useUiStore(state => state.showToast)

  const [filters, setFilters] = useState<FindingsViewFilters>(() => ({
    ...DEFAULT_FINDINGS_FILTERS,
    ...(initialTopicId ? { topic: initialTopicId } : {}),
  }))

  // Keep URL-driven topic filter in sync when user clicks a pinned topic from the sidebar.
  const effectiveFilters: FindingsViewFilters = {
    ...filters,
    topic: initialTopicId ?? filters.topic,
  }

  const apiFilters = toApiFindingFilters(effectiveFilters, mode)
  const listQuery = usePagedApiQuery("listFindings", { query: { ...apiFilters, sort: effectiveFilters.sort, limit: 30 } }, { keepPrevious: true })
  const countsQuery = useApiQuery("countFindings", { query: apiFilters }, { keepPrevious: true })
  const statusQuery = useApiQuery("getStatus", undefined, { enabled: isInbox })
  const markBatch = useApiMutation("markFindings")

  const items = useMemo(() => listQuery.items ?? [], [listQuery.items])
  const unreadVisibleIds = items
    .filter(item => !item.isRead)
    .map(item => item.id)
    .slice(0, MAX_MARK_BATCH)
  const activeTicketId = selectedTicketId ?? null
  const showDetailOnly = isNarrow && Boolean(activeTicketId)

  const selectTicket = (ticketId: string | undefined) => {
    if (isInbox) {
      if (ticketId) {
        void navigate({ to: "/inbox/$ticketId", params: { ticketId }, search: prev => prev })
      } else {
        void navigate({ to: "/inbox", search: prev => prev })
      }
    } else if (ticketId) {
      void navigate({ to: "/findings/$ticketId", params: { ticketId }, search: prev => prev })
    } else {
      void navigate({ to: "/findings", search: prev => prev })
    }
  }

  const updateFilters = (patch: Partial<FindingsViewFilters>) => {
    setFilters(prev => ({ ...prev, ...patch }))
    if ("topic" in patch && !patch.topic && initialTopicId && !isInbox) {
      if (activeTicketId) {
        void navigate({ to: "/findings/$ticketId", params: { ticketId: activeTicketId }, search: prev => ({ ...prev, topic: undefined }) })
      } else {
        void navigate({ to: "/findings", search: prev => ({ ...prev, topic: undefined }) })
      }
    }
  }

  const clearAllFilters = () => {
    setFilters({ ...DEFAULT_FINDINGS_FILTERS, sort: effectiveFilters.sort })
    if (initialTopicId && !isInbox) {
      if (activeTicketId) {
        void navigate({ to: "/findings/$ticketId", params: { ticketId: activeTicketId }, search: prev => ({ ...prev, topic: undefined }) })
      } else {
        void navigate({ to: "/findings", search: prev => ({ ...prev, topic: undefined }) })
      }
    }
  }

  const handleMarkShownRead = () => {
    if (unreadVisibleIds.length === 0) return
    markBatch.mutate(
      { body: { ticketIds: unreadVisibleIds, read: true } },
      {
        onSuccess: ({ marked }) => showToast(`Marked ${marked.length} finding(s) as read`),
      },
    )
  }

  // Keyboard navigation: J / K or ArrowDown / ArrowUp to move through queue; Escape returns to list on narrow viewports.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || activeModal || document.querySelector("[role='menu'], [role='dialog']")) return
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target?.closest("input, textarea, select, [contenteditable='true']") || event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      if (event.key === "Escape" && showDetailOnly) {
        event.preventDefault()
        if (isInbox) {
          void navigate({ to: "/inbox", search: prev => prev })
        } else {
          void navigate({ to: "/findings", search: prev => prev })
        }
        return
      }
      if (items.length === 0) return
      const delta = event.key === "j" || (!isNarrow && event.key === "ArrowDown") ? 1 : event.key === "k" || (!isNarrow && event.key === "ArrowUp") ? -1 : 0
      if (delta === 0) return

      const currentIdx = activeTicketId ? items.findIndex(item => item.id === activeTicketId) : -1
      const nextItem = currentIdx >= 0 ? items[currentIdx + delta] : delta > 0 ? items[0] : items[items.length - 1]
      if (!nextItem) return
      event.preventDefault()
      if (isInbox) {
        void navigate({ to: "/inbox/$ticketId", params: { ticketId: nextItem.id }, search: prev => prev })
      } else {
        void navigate({ to: "/findings/$ticketId", params: { ticketId: nextItem.id }, search: prev => prev })
      }
      document.getElementById(`finding-item-${nextItem.id}`)?.scrollIntoView({ block: "nearest" })
    }

    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [activeModal, activeTicketId, isInbox, isNarrow, items, navigate, showDetailOnly])

  const hasAnyFilter =
    Boolean(effectiveFilters.text.trim()) ||
    Boolean(effectiveFilters.delivery) ||
    Boolean(effectiveFilters.classification) ||
    Boolean(effectiveFilters.status) ||
    effectiveFilters.unread !== undefined ||
    Boolean(effectiveFilters.topic) ||
    Boolean(effectiveFilters.untagged) ||
    Boolean(effectiveFilters.participant) ||
    Boolean(effectiveFilters.fromDate) ||
    Boolean(effectiveFilters.toDate)

  const investigationRunning = statusQuery.data?.investigation.state === OperationalState.Running
  const inboxUnread = countsQuery.data?.unread ?? 0
  const inboxUnreadBadge = isInbox ? formatUnreadBadgeCount(inboxUnread) : null

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      {/* Left queue pane */}
      {!showDetailOnly && (
        <section
          aria-label={isInbox ? "Inbox queue" : "All findings queue"}
          className={cn("flex min-h-0 flex-none flex-col border-r border-hairline-subtle bg-inset", isNarrow ? "w-full bg-background" : "w-[var(--queue)]")}
        >
          {/* Queue header */}
          <header className="flex min-h-[var(--bar)] flex-none items-center gap-2 px-4 py-2">
            {menuButton}
            <h1 className="truncate text-base font-semibold tracking-[-0.015em] text-foreground">{isInbox ? "Inbox" : "All findings"}</h1>
            {inboxUnreadBadge ? (
              <Tooltip content={t("shell.inboxUnreadTooltip", { count: inboxUnread })} side="bottom">
                <span
                  aria-label={t("shell.inboxUnreadAria", { count: inboxUnread })}
                  className="inline-flex h-[18px] min-w-[20px] flex-none items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-semibold leading-none text-primary-foreground tabular-nums"
                >
                  {inboxUnreadBadge}
                </span>
              </Tooltip>
            ) : (
              countsQuery.data && <span className="text-xs font-medium tabular-nums text-muted-foreground">{countsQuery.data.total}</span>
            )}

            <div className="ml-auto flex items-center gap-0.5">
              {isInbox && (
                <Toggle
                  variant="subtle"
                  pressed={effectiveFilters.unread === true}
                  onPressedChange={pressed => updateFilters({ unread: pressed ? true : undefined })}
                >
                  Unread
                </Toggle>
              )}

              {unreadVisibleIds.length > 0 && (
                <ToolButton
                  icon={CheckCheck}
                  iconSize={16}
                  label={`Mark ${unreadVisibleIds.length} shown as read`}
                  disabled={markBatch.isPending}
                  onClick={handleMarkShownRead}
                />
              )}

              {!isInbox && (
                <FindingFilterPopover
                  filters={effectiveFilters}
                  onChange={updateFilters}
                  onClearDimensions={() =>
                    updateFilters({
                      delivery: undefined,
                      classification: undefined,
                      status: undefined,
                      unread: undefined,
                      untagged: undefined,
                      participant: undefined,
                      fromDate: "",
                      toDate: "",
                    })
                  }
                />
              )}

              <Dropdown
                align="end"
                triggerTooltip="Sort order"
                trigger={
                  <button
                    type="button"
                    aria-label="Sort findings"
                    className={cn(
                      "inline-flex size-[30px] cursor-pointer items-center justify-center rounded-[6px] transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
                      effectiveFilters.sort === FindingSort.Oldest ? "text-purple" : "text-muted-foreground",
                    )}
                  >
                    <ArrowUpDown aria-hidden="true" className="size-4" strokeWidth={1.8} />
                  </button>
                }
              >
                <DropdownLabel>Sort order</DropdownLabel>
                <DropdownRadioGroup value={effectiveFilters.sort} onValueChange={next => updateFilters({ sort: next as FindingSort })}>
                  {([FindingSort.Newest, FindingSort.Oldest] as const).map(sortOption => (
                    <DropdownRadioItem key={sortOption} value={sortOption} icon={ArrowUpDown}>
                      {SORT_LABELS[sortOption]}
                    </DropdownRadioItem>
                  ))}
                </DropdownRadioGroup>
              </Dropdown>

              {isNarrow && statusIndicator}
            </div>
          </header>

          {/* Search box in All Findings */}
          {!isInbox && (
            <div className="px-3.5 pb-2">
              <label className="relative flex min-h-8 items-center gap-2 rounded-[var(--radius)] bg-input px-2.5 text-muted-foreground focus-within:outline-2 focus-within:outline-[var(--focus)]">
                <Search aria-hidden="true" className="size-3.5 flex-none" />
                <span className="sr-only">Filter findings by keyword</span>
                <input
                  type="search"
                  placeholder="Filter by words…"
                  value={effectiveFilters.text}
                  onChange={event => updateFilters({ text: event.target.value })}
                  className="min-w-0 flex-1 bg-transparent py-1 text-xs text-foreground placeholder:text-muted-foreground outline-none"
                />
                {effectiveFilters.text && (
                  <button
                    type="button"
                    aria-label="Clear search text"
                    onClick={() => updateFilters({ text: "" })}
                    className="inline-flex size-4 cursor-pointer items-center justify-center rounded text-muted-foreground hover:text-foreground"
                  >
                    <X aria-hidden="true" className="size-3" />
                  </button>
                )}
              </label>
            </div>
          )}

          {/* Active filter chips */}
          <ActiveFilterChips filters={effectiveFilters} onChange={updateFilters} onClearAll={clearAllFilters} />

          {/* Counts summary strip in All Findings */}
          {!isInbox && countsQuery.data && (
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 border-b border-hairline-subtle px-4 pb-2 text-[11px] tabular-nums text-muted-foreground">
              <span>{countsQuery.data.open} open</span>
              <span>·</span>
              <span>{countsQuery.data.resolved} resolved</span>
              <span>·</span>
              <span>{countsQuery.data.unread} unread</span>
              <span>·</span>
              <span>{countsQuery.data.difference} diff</span>
            </div>
          )}

          {/* Queue list */}
          <div className="bl-scroll flex-1 overflow-y-auto px-2.5 pt-2.5 pb-6" role="listbox" aria-label={isInbox ? "Priority findings" : "All findings"}>
            <ApiErrorBanner error={listQuery.error ?? markBatch.error} onRetry={() => void listQuery.refetch()} className="mb-2" />

            {listQuery.isLoading && items.length === 0 && (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
                <Loader2 aria-hidden="true" className="size-4 animate-spin" />
                <span>Loading findings…</span>
              </div>
            )}

            {items.length > 0 && (
              <div className="flex flex-col gap-0.5">
                {items.map(finding => (
                  <FindingListItem
                    key={finding.id}
                    finding={finding}
                    mode={mode}
                    selected={activeTicketId === finding.id}
                    onSelect={() => selectTicket(finding.id)}
                  />
                ))}
              </div>
            )}

            {listQuery.hasNextPage && (
              <div className="mt-3 flex justify-center">
                <Button variant="ghost" size="sm" disabled={listQuery.isFetchingNextPage} onClick={() => void listQuery.fetchNextPage()}>
                  {listQuery.isFetchingNextPage ? "Loading more…" : "Load more"}
                </Button>
              </div>
            )}

            {!listQuery.isLoading && items.length === 0 && (
              <EmptyState
                icon={isInbox ? Inbox : LayoutList}
                title={
                  isInbox
                    ? effectiveFilters.unread
                      ? "All caught up on unread priority findings"
                      : "No priority findings in Inbox"
                    : hasAnyFilter
                      ? "No findings match these filters"
                      : "No published findings yet"
                }
                description={
                  isInbox
                    ? investigationRunning
                      ? "An investigation is currently running. Neither an empty Inbox nor an idle check proves that everything agrees."
                      : "Neither an empty Inbox nor an idle investigation proves that everything agrees. Private review status is withheld."
                    : undefined
                }
              >
                {hasAnyFilter ? (
                  <Button variant="outline" size="sm" onClick={clearAllFilters}>
                    Clear filters
                  </Button>
                ) : isInbox ? (
                  <Button variant="outline" size="sm" asChild>
                    <Link to="/findings">Browse All findings</Link>
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" asChild>
                    <Link to="/sources">Open Data sources</Link>
                  </Button>
                )}
              </EmptyState>
            )}
          </div>
        </section>
      )}

      {/* Right detail pane */}
      {(!isNarrow || showDetailOnly) &&
        (activeTicketId ? (
          <FindingDetail key={activeTicketId} ticketId={activeTicketId} mode={mode} isNarrow={isNarrow} onBack={() => selectTicket(undefined)} />
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
            <header className="flex min-h-[var(--bar)] flex-none items-center justify-end px-5 py-2">{statusIndicator}</header>
            <DetailLogoPlaceholder />
          </div>
        ))}
    </div>
  )
}

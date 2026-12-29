import { beliefKey } from "@beliefloop/contracts"
import { Permission, type SearchKind } from "@beliefloop/contracts/http"
import { useNavigate } from "@tanstack/react-router"
import {
  Activity,
  BookOpen,
  ChevronRight,
  Compass,
  Database,
  GitCompare,
  Hash,
  Inbox,
  LayoutList,
  Loader2,
  Search,
  SearchX,
  Settings,
  UserCog,
  Users,
  X,
} from "lucide-react"
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useApiQuery, useViewer } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { BELIEF_KIND_META, DeliveryBadge } from "@/components/domain/badges"
import { RelativeTime } from "@/components/domain/relative-time"
import { Button } from "@/components/ui/button"
import { Modal, ModalBody } from "@/components/ui/dialog"
import { EmptyState } from "@/components/ui/empty-state"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

type CommandRow = {
  id: string
  section: "navigation" | "finding" | "belief" | "judgment" | "topic"
  code?: string
  title: string
  caption?: ReactNode
  badge?: ReactNode
  icon: ReactNode
  run: () => void
}

type CategoryTab = {
  id: SearchKind | "all"
  label: string
  count: number
}

function useDebouncedText(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs)
    return () => window.clearTimeout(timer)
  }, [delayMs, value])
  return value.trim() === "" ? "" : debounced.trim()
}

function formatJudgmentOutcome(summary: { ticketIds: string[]; aligned: number; unresolved: number }): string {
  if (summary.ticketIds.length > 0) {
    return summary.ticketIds.length === 1 ? "1 finding" : `${summary.ticketIds.length} findings`
  }
  if (summary.aligned > 0) return "Aligned"
  if (summary.unresolved > 0) return `${summary.unresolved} unresolved`
  return "No finding"
}

export function CommandSearchModal() {
  const navigate = useNavigate()
  const { session } = useViewer()
  const activeModal = useUiStore(state => state.activeModal)
  const setActiveModal = useUiStore(state => state.setActiveModal)
  const replaceInspect = useUiStore(state => state.replaceInspect)

  const open = activeModal === "search"
  const [rawQuery, setRawQuery] = useState("")
  const [kindFilter, setKindFilter] = useState<SearchKind | undefined>(undefined)
  const [cursor, setCursor] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  const queryText = useDebouncedText(rawQuery, 150)
  const limit = kindFilter ? 20 : 5

  const searchQuery = useApiQuery("search", { query: { q: queryText, kind: kindFilter, limit } }, { enabled: open && queryText.length > 0, keepPrevious: true })

  const closeAndReset = useCallback(() => {
    setRawQuery("")
    setKindFilter(undefined)
    setCursor(0)
    setActiveModal(null)
  }, [setActiveModal])

  const handleOpenChange = (next: boolean) => {
    if (!next) closeAndReset()
  }

  const quickNavRows = useMemo<CommandRow[]>(() => {
    const go = (to: "/inbox" | "/findings" | "/knowledge" | "/activity" | "/sources" | "/members" | "/settings" | "/workspace-setup" | "/account") => () => {
      closeAndReset()
      void navigate({ to })
    }
    const items: CommandRow[] = [
      {
        id: "nav-inbox",
        section: "navigation",
        title: "Inbox",
        caption: "Priority findings waiting for review",
        icon: <Inbox className="size-4 text-icon" />,
        run: go("/inbox"),
      },
      {
        id: "nav-findings",
        section: "navigation",
        title: "All findings",
        caption: "Browse and filter every workspace finding",
        icon: <LayoutList className="size-4 text-icon" />,
        run: go("/findings"),
      },
      {
        id: "nav-knowledge",
        section: "navigation",
        title: "Knowledge",
        caption: "Active and retired team Beliefs",
        icon: <BookOpen className="size-4 text-icon" />,
        run: go("/knowledge"),
      },
      {
        id: "nav-activity",
        section: "navigation",
        title: "Activity",
        caption: "Recent investigations, publications, syncs, and resolutions",
        icon: <Activity className="size-4 text-icon" />,
        run: go("/activity"),
      },
      {
        id: "nav-sources",
        section: "navigation",
        title: "Data sources",
        caption: "GitHub repositories and team documents",
        icon: <Database className="size-4 text-icon" />,
        run: go("/sources"),
      },
    ]
    if (session?.permissions.includes(Permission.ManageMembers)) {
      items.push({
        id: "nav-members",
        section: "navigation",
        title: "Members",
        caption: "Manage workspace roles and member status",
        icon: <Users className="size-4 text-icon" />,
        run: go("/members"),
      })
    }
    if (session?.permissions.includes(Permission.ManageWorkspace)) {
      items.push({
        id: "nav-settings",
        section: "navigation",
        title: "Settings",
        caption: "Configure models, GitHub token, sign-in, runtime, and workspace",
        icon: <Settings className="size-4 text-icon" />,
        run: go("/settings"),
      })
    }
    if (session && (session.permissions.includes(Permission.ManageWorkspace) || session.setupCompletedAt === null)) {
      items.push({
        id: "nav-setup",
        section: "navigation",
        title: "Workspace setup",
        caption: "Review readiness checks and shared setup steps",
        icon: <Compass className="size-4 text-icon" />,
        run: go("/workspace-setup"),
      })
    }
    items.push({
      id: "nav-account",
      section: "navigation",
      title: "Account & preferences",
      caption: "Language, time zone, notification preferences, and active sessions",
      icon: <UserCog className="size-4 text-icon" />,
      run: go("/account"),
    })
    return items
  }, [closeAndReset, navigate, session])

  const sections = useMemo(() => {
    if (queryText.length === 0) {
      return [{ id: "navigation" as const, label: "Quick navigation", total: quickNavRows.length, rows: quickNavRows }]
    }
    const data = searchQuery.data
    if (!data) return []

    const findingRows: CommandRow[] = data.findings.items.map(item => {
      const topicNames = item.topics.map(t => `#${t.name}`).join(" · ")
      const statusPart = item.status === "resolved" ? "Resolved" : item.isRead ? "Read" : "Unread"
      return {
        id: `finding:${item.id}`,
        section: "finding",
        code: item.displayId,
        title: item.question,
        caption: `${topicNames || "No topic"} · ${item.delivery === "notify" ? "Priority" : "Ordinary"} · ${statusPart}`,
        icon: <DeliveryBadge delivery={item.delivery} iconOnly />,
        run: () => {
          closeAndReset()
          void navigate({ to: "/findings/$ticketId", params: { ticketId: item.id } })
        },
      }
    })

    const beliefRows: CommandRow[] = data.beliefs.items.map(item => {
      const meta = BELIEF_KIND_META[item.kind]
      const KindIcon = meta.icon
      return {
        id: `belief:${beliefKey(item.ref)}`,
        section: "belief",
        code: item.displayId,
        title: item.claim,
        caption: `${item.subject} · ${item.aspect}`,
        badge: item.state === "retired" ? <span className="rounded bg-inset px-1.5 py-0.5 text-[10px] font-medium text-retired">Retired</span> : undefined,
        icon: <KindIcon aria-hidden="true" className={cn("size-4", meta.colorClass)} strokeWidth={1.8} />,
        run: () => {
          closeAndReset()
          replaceInspect({ type: "belief", ref: item.ref })
        },
      }
    })

    const judgmentRows: CommandRow[] = data.judgments.items.map(item => ({
      id: `judgment:${item.operationId}`,
      section: "judgment",
      code: item.displayId,
      title: item.headline ?? `Analysis ${item.displayId}`,
      caption: (
        <span className="inline-flex items-center gap-1.5">
          <span>{formatJudgmentOutcome(item)}</span>
          <span aria-hidden="true" className="opacity-55">
            ·
          </span>
          <RelativeTime value={item.recordedAt} compact inButton />
        </span>
      ),
      icon: <GitCompare aria-hidden="true" className="size-4 text-purple" strokeWidth={1.8} />,
      run: () => {
        closeAndReset()
        replaceInspect({ type: "analysis", operationId: item.operationId, ticketId: item.ticketIds[0] })
      },
    }))

    const topicRows: CommandRow[] = data.topics.items.map(item => ({
      id: `topic:${item.id}`,
      section: "topic",
      title: item.name,
      caption: `${item.findings} ${item.findings === 1 ? "finding" : "findings"} · ${item.beliefs.active} active ${item.beliefs.active === 1 ? "belief" : "beliefs"}${item.unreadPriority > 0 ? ` · ${item.unreadPriority} unread` : ""}`,
      icon: <Hash aria-hidden="true" className="size-4 text-icon" strokeWidth={1.8} />,
      run: () => {
        closeAndReset()
        void navigate({ to: "/findings", search: { topic: item.id } })
      },
    }))

    return [
      { id: "finding" as const, label: "Findings", total: data.findings.total, rows: findingRows },
      { id: "belief" as const, label: "Beliefs", total: data.beliefs.total, rows: beliefRows },
      { id: "judgment" as const, label: "Analyses", total: data.judgments.total, rows: judgmentRows },
      { id: "topic" as const, label: "Topics", total: data.topics.total, rows: topicRows },
    ].filter(section => section.rows.length > 0)
  }, [closeAndReset, navigate, queryText, quickNavRows, replaceInspect, searchQuery.data])

  const flatRows = useMemo(() => sections.flatMap(section => section.rows), [sections])
  const activeIndex = flatRows.length > 0 ? Math.min(cursor, flatRows.length - 1) : -1
  const activeRowId = activeIndex >= 0 ? `cmd-row-${activeIndex}` : undefined

  const categoryTabs = useMemo<CategoryTab[]>(() => {
    const data = searchQuery.data
    if (!data || queryText.length === 0) return []
    const allTotal = data.findings.total + data.beliefs.total + data.judgments.total + data.topics.total
    return [
      { id: "all", label: "All", count: allTotal },
      { id: "finding", label: "Findings", count: data.findings.total },
      { id: "belief", label: "Beliefs", count: data.beliefs.total },
      { id: "judgment", label: "Analyses", count: data.judgments.total },
      { id: "topic", label: "Topics", count: data.topics.total },
    ]
  }, [queryText.length, searchQuery.data])

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || flatRows.length === 0) return
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      const delta = event.key === "ArrowDown" ? 1 : -1
      const next = (Math.max(0, activeIndex) + flatRows.length + delta) % flatRows.length
      setCursor(next)
      const target = listRef.current?.querySelector<HTMLElement>(`#cmd-row-${next}`)
      target?.scrollIntoView({ block: "nearest" })
    } else if (event.key === "Enter" && activeIndex >= 0) {
      event.preventDefault()
      flatRows[activeIndex]?.run()
    }
  }

  // Precompute flat index offsets for each section
  const sectionOffsets = useMemo(() => {
    const offsets: number[] = []
    let acc = 0
    for (const section of sections) {
      offsets.push(acc)
      acc += section.rows.length
    }
    return offsets
  }, [sections])

  const isSearching = queryText.length > 0 && (searchQuery.isLoading || (searchQuery.isFetching && !searchQuery.data))

  return (
    <Modal
      open={open}
      onOpenChange={handleOpenChange}
      title="Global search"
      description="Search across findings, Beliefs, analyses, and topics, or jump directly to a workspace section."
      modalStyle="command"
    >
      {/* Search input */}
      <div className="flex-none border-b border-hairline-subtle px-5 pt-2 pb-3">
        <div className="relative flex items-center">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 size-4 text-icon" />
          <input
            data-initial=""
            type="search"
            role="combobox"
            aria-expanded="true"
            aria-controls="cmd-search-results"
            aria-activedescendant={activeRowId}
            value={rawQuery}
            onChange={event => {
              setRawQuery(event.target.value)
              setCursor(0)
            }}
            onKeyDown={handleKeyDown}
            placeholder="Search findings, Beliefs, analyses, or topics..."
            aria-label="Search findings, Beliefs, analyses, or topics"
            className="w-full rounded-[var(--radius)] bg-input py-2.5 pr-9 pl-9 text-sm text-foreground placeholder:text-muted-foreground outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
          />
          {rawQuery && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setRawQuery("")
                setKindFilter(undefined)
                setCursor(0)
              }}
              className="absolute right-2 inline-flex size-6 cursor-pointer items-center justify-center rounded text-icon hover:bg-hover hover:text-foreground"
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          )}
        </div>

        {/* Category pills with live totals */}
        {categoryTabs.length > 0 && (
          <div className="mt-2.5 flex flex-wrap items-center gap-1">
            <ToggleGroup
              type="single"
              aria-label="Filter search results by type"
              value={kindFilter ?? "all"}
              onValueChange={next => {
                if (!next) return
                setKindFilter(next === "all" ? undefined : (next as SearchKind))
                setCursor(0)
              }}
            >
              {categoryTabs.map(tab => {
                const selected = (tab.id === "all" && kindFilter === undefined) || kindFilter === tab.id
                return (
                  <ToggleGroupItem key={tab.id} value={tab.id} variant="pill">
                    <span>{tab.label}</span>
                    <span className={cn("text-[11px] tabular-nums", selected ? "text-purple" : "text-muted-foreground")}>{tab.count}</span>
                  </ToggleGroupItem>
                )
              })}
            </ToggleGroup>
            {searchQuery.isFetching && <Loader2 aria-hidden="true" className="ml-auto size-3.5 animate-spin text-muted-foreground" />}
          </div>
        )}
      </div>

      {/* Results list */}
      <ModalBody className="px-3 py-3">
        <div ref={listRef} id="cmd-search-results" role="listbox" aria-label="Search results" className="flex flex-col gap-3">
          {searchQuery.error && (
            <div className="px-2">
              <ApiErrorBanner error={searchQuery.error} onRetry={() => void searchQuery.refetch()} />
            </div>
          )}

          {isSearching ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              <span>Searching workspace...</span>
            </div>
          ) : sections.length > 0 ? (
            sections.map((section, sectionIdx) => {
              const offset = sectionOffsets[sectionIdx] ?? 0
              const canExpand = section.id !== "navigation" && kindFilter === undefined && section.total > section.rows.length
              return (
                <div key={section.id} className="flex flex-col gap-0.5">
                  <div className="flex items-center justify-between px-2.5 py-1 text-[11px] font-semibold tracking-[0.02em] text-muted-foreground uppercase">
                    <span>
                      {section.label}
                      {section.id !== "navigation" && <span className="ml-1.5 font-normal tabular-nums">({section.total})</span>}
                    </span>
                    {canExpand && (
                      <button
                        type="button"
                        onClick={() => {
                          setKindFilter(section.id)
                          setCursor(0)
                        }}
                        className="cursor-pointer text-[11px] font-medium tracking-normal text-purple normal-case hover:underline"
                      >
                        Show all {section.total}
                      </button>
                    )}
                  </div>

                  {section.rows.map((row, rowIdx) => {
                    const flatIdx = offset + rowIdx
                    const isPicked = flatIdx === activeIndex
                    return (
                      <button
                        key={row.id}
                        id={`cmd-row-${flatIdx}`}
                        type="button"
                        role="option"
                        aria-selected={isPicked}
                        onPointerMove={() => setCursor(flatIdx)}
                        onClick={row.run}
                        className={cn(
                          "flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)]",
                          isPicked ? "bg-selected text-foreground" : "hover:bg-[var(--item-hover)]",
                        )}
                      >
                        <span className="inline-flex size-5 flex-none items-center justify-center">{row.icon}</span>
                        {row.code && <span className="flex-none font-mono text-[11px] text-muted-foreground">{row.code}</span>}
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="flex items-center gap-1.5">
                            <strong className="truncate text-sm font-medium text-foreground">{row.title}</strong>
                            {row.badge}
                          </span>
                          {row.caption && <span className="truncate text-xs text-muted-foreground">{row.caption}</span>}
                        </span>
                        <ChevronRight aria-hidden="true" className="size-3.5 flex-none text-icon" />
                      </button>
                    )
                  })}
                </div>
              )
            })
          ) : (
            <EmptyState
              icon={SearchX}
              title="No matching results"
              description={`No findings, Beliefs, analyses, or topics matched "${queryText}". Every keyword must appear in the record.`}
            >
              {kindFilter ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setKindFilter(undefined)
                    setCursor(0)
                  }}
                >
                  Search all types
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setRawQuery("")
                    setCursor(0)
                  }}
                >
                  Clear search
                </Button>
              )}
            </EmptyState>
          )}
        </div>
      </ModalBody>

      {/* Footer keyboard hints */}
      <footer className="flex flex-none items-center justify-between border-t border-hairline-subtle px-5 py-2.5 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-3">
          <span>
            <kbd className="rounded bg-inset px-1 py-0.5 font-sans font-medium text-secondary-text">↑</kbd>{" "}
            <kbd className="rounded bg-inset px-1 py-0.5 font-sans font-medium text-secondary-text">↓</kbd> navigate
          </span>
          <span>
            <kbd className="rounded bg-inset px-1 py-0.5 font-sans font-medium text-secondary-text">↵</kbd> open
          </span>
          <span>
            <kbd className="rounded bg-inset px-1 py-0.5 font-sans font-medium text-secondary-text">Esc</kbd> close
          </span>
        </span>
        {queryText.length === 0 && <span>All words must match</span>}
      </footer>
    </Modal>
  )
}

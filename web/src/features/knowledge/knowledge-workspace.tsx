import { BeliefKind, beliefKey, type BeliefRef, BeliefState } from "@contracts"
import { BeliefKeyParam, type BeliefSummary } from "@contracts/http"
import { useNavigate } from "@tanstack/react-router"
import { BookOpen, Box, List, Loader2, Search, X } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { usePagedApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { BELIEF_KIND_META } from "@/components/domain/badges"
import { RelativeTime } from "@/components/domain/relative-time"
import { Button } from "@/components/ui/button"
import { DetailLogoPlaceholder, EmptyState } from "@/components/ui/empty-state"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { formatSourceLocation } from "@/features/findings/evidence-tree"
import { BeliefGraphExplorer } from "@/features/graph/belief-graph-explorer"
import { BeliefDetailView } from "@/features/knowledge/belief-detail-view"
import { useShell } from "@/features/shell/workbench-layout"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

type KnowledgeTab = "all" | "asserted" | "observed" | "inferred" | "retired"

const TABS: Array<{ id: KnowledgeTab; label: string }> = [
  { id: "all", label: "All active" },
  { id: "asserted", label: "Asserted" },
  { id: "observed", label: "Observed" },
  { id: "inferred", label: "Inferred" },
  { id: "retired", label: "Retired" },
]

function formatOriginAnchor(origins: string[]): string {
  const first = origins[0]
  if (!first) return "Derived from Beliefs"
  const base = formatSourceLocation(first, first)
  return origins.length > 1 ? `${base} +${origins.length - 1}` : base
}

function BeliefRowItem({ belief, selected, onSelect }: { belief: BeliefSummary; selected: boolean; onSelect: () => void }) {
  const key = beliefKey(belief.ref)
  const meta = BELIEF_KIND_META[belief.kind]
  const KindIcon = meta.icon
  const showConf = belief.confidence === "low" || belief.confidence === "medium"

  return (
    <button
      id={`belief-row-${key}`}
      type="button"
      role="option"
      aria-selected={selected}
      onClick={onSelect}
      className={cn(
        "flex w-full min-w-0 cursor-pointer flex-col gap-1.5 rounded-[6px] px-3 py-[11px] text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)]",
        selected ? "bg-[var(--item-selected)]" : "hover:bg-[var(--item-hover)]",
      )}
    >
      <span className="flex w-full min-w-0 items-start gap-2">
        <span
          className={cn("mt-0.5 inline-flex flex-none items-center justify-center", selected ? "text-secondary-text" : "text-muted-foreground")}
          title={meta.label}
        >
          <KindIcon aria-hidden="true" className="size-[15px]" strokeWidth={1.8} />
        </span>
        <span className={cn("line-clamp-2 min-w-0 flex-1 text-sm leading-snug tracking-[-0.01em] text-foreground", selected ? "font-semibold" : "font-medium")}>
          {belief.claim}
        </span>
        {showConf && (
          <span className={cn("flex-none whitespace-nowrap text-[11px] font-medium", belief.confidence === "low" ? "text-warning" : "text-muted-foreground")}>
            {belief.confidence === "low" ? "Low confidence" : "Medium"}
          </span>
        )}
      </span>

      <span className="flex w-full min-w-0 items-center gap-2.5 pl-[23px] text-xs leading-snug text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">
          <span>{belief.subject}</span>
          <span aria-hidden="true" className="mx-1.5 opacity-55">
            ·
          </span>
          <span className="text-secondary-text">{formatOriginAnchor(belief.origins)}</span>
        </span>
        <span className="ml-auto flex-none tabular-nums">
          <RelativeTime value={belief.retiredAt ?? belief.createdAt} mode="calendar" compact inButton />
        </span>
      </span>
    </button>
  )
}

export function KnowledgeWorkspace({ selectedBeliefKey }: { selectedBeliefKey?: string }) {
  const navigate = useNavigate()
  const { menuButton, isNarrow } = useShell()
  const pushInspect = useUiStore(state => state.pushInspect)
  const activeModal = useUiStore(state => state.activeModal)

  const [tab, setTab] = useState<KnowledgeTab>("all")
  const [viewMode, setViewMode] = useState<"list" | "graph">("list")
  const [searchText, setSearchText] = useState("")

  const stateParam = tab === "retired" ? BeliefState.Retired : BeliefState.Active
  const kindParam: BeliefKind | undefined =
    tab === "asserted" ? BeliefKind.Asserted : tab === "observed" ? BeliefKind.Observed : tab === "inferred" ? BeliefKind.Inferred : undefined

  const listQuery = usePagedApiQuery(
    "listBeliefs",
    { query: { state: stateParam, kind: kindParam, text: searchText.trim() || undefined, limit: 30 } },
    { keepPrevious: true },
  )

  const items = useMemo(() => listQuery.items ?? [], [listQuery.items])
  const counts = listQuery.first?.counts

  const parsedSelected = useMemo<BeliefRef | null>(() => {
    if (!selectedBeliefKey) return null
    const result = BeliefKeyParam.safeParse(selectedBeliefKey)
    return result.success ? result.data : null
  }, [selectedBeliefKey])

  const selectBelief = (ref: BeliefRef | undefined) => {
    if (!ref) {
      void navigate({ to: "/knowledge", search: prev => ({ ...prev, belief: undefined }) })
      return
    }
    if (isNarrow) {
      pushInspect({ type: "belief", ref })
      return
    }
    void navigate({ to: "/knowledge", search: prev => ({ ...prev, belief: beliefKey(ref) }) })
  }

  const countForTab = (t: KnowledgeTab): number | null => {
    if (!counts) return null
    if (t === "all") return counts.active.asserted + counts.active.observed + counts.active.inferred
    if (t === "retired") return counts.retired.asserted + counts.retired.observed + counts.retired.inferred
    return counts.active[t]
  }

  // Keyboard J / K / ArrowUp / ArrowDown navigation in desktop split mode
  useEffect(() => {
    if (viewMode !== "list" || isNarrow || items.length === 0) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || activeModal || document.querySelector("[role='menu'], [role='dialog']")) return
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target?.closest("input, textarea, select, [contenteditable='true']") || event.metaKey || event.ctrlKey || event.altKey) {
        return
      }
      const delta = event.key === "j" || event.key === "ArrowDown" ? 1 : event.key === "k" || event.key === "ArrowUp" ? -1 : 0
      if (delta === 0) return
      const currentIdx = parsedSelected ? items.findIndex(item => beliefKey(item.ref) === beliefKey(parsedSelected)) : -1
      const nextItem = currentIdx >= 0 ? items[currentIdx + delta] : delta > 0 ? items[0] : items[items.length - 1]
      if (!nextItem) return
      event.preventDefault()
      const nextKey = beliefKey(nextItem.ref)
      void navigate({ to: "/knowledge", search: prev => ({ ...prev, belief: nextKey }) })
      document.getElementById(`belief-row-${nextKey}`)?.scrollIntoView({ block: "nearest" })
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [activeModal, isNarrow, items, navigate, parsedSelected, viewMode])

  const graphRoot: BeliefRef | null = parsedSelected ?? items.find(item => item.kind === BeliefKind.Inferred)?.ref ?? items[0]?.ref ?? null

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      {/* Top header */}
      <header className="flex min-h-[var(--bar)] flex-none items-center gap-3 border-b border-hairline-subtle px-6 py-2">
        {menuButton}
        <h1 className="text-base font-semibold tracking-[-0.015em] text-foreground">Knowledge</h1>
        <div className="ml-auto flex min-w-0 items-center gap-2.5">
          {viewMode === "list" && (
            <div className="w-[200px] min-w-[140px] sm:w-[240px]">
              <label className="relative flex min-h-8 items-center gap-2 rounded-[var(--radius)] bg-input px-2.5 text-muted-foreground focus-within:outline-2 focus-within:outline-[var(--focus)]">
                <Search aria-hidden="true" className="size-3.5 flex-none" />
                <span className="sr-only">Filter Beliefs by keyword</span>
                <input
                  type="search"
                  placeholder="Filter Beliefs…"
                  value={searchText}
                  onChange={event => setSearchText(event.target.value)}
                  className="min-w-0 flex-1 bg-transparent py-1 text-xs text-foreground placeholder:text-muted-foreground outline-none"
                />
                {searchText && (
                  <button
                    type="button"
                    aria-label="Clear filter"
                    onClick={() => setSearchText("")}
                    className="inline-flex size-4 cursor-pointer items-center justify-center rounded text-muted-foreground hover:text-foreground"
                  >
                    <X aria-hidden="true" className="size-3" />
                  </button>
                )}
              </label>
            </div>
          )}

          <ToggleGroup
            type="single"
            aria-label="Knowledge view mode"
            value={viewMode}
            onValueChange={next => {
              if (next === "list" || next === "graph") setViewMode(next)
            }}
            className="inline-flex shrink-0 flex-nowrap items-center gap-0.5 rounded-[7px] bg-inset p-0.5"
          >
            <ToggleGroupItem value="list" variant="segmented">
              <List aria-hidden="true" className="size-3.5" />
              <span>List</span>
            </ToggleGroupItem>
            <ToggleGroupItem value="graph" variant="segmented">
              <Box aria-hidden="true" className="size-3.5" />
              <span>3D Graph</span>
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </header>

      {viewMode === "graph" ? (
        graphRoot ? (
          <BeliefGraphExplorer
            rootBelief={graphRoot}
            availableBeliefs={items}
            onSelectRootBelief={ref => void navigate({ to: "/knowledge", search: prev => ({ ...prev, belief: beliefKey(ref) }) })}
          />
        ) : listQuery.isLoading ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            <span>Loading Beliefs…</span>
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center p-6">
            <EmptyState
              icon={Box}
              title="No Beliefs to visualize yet"
              description="Connect a repository or upload a team document to build the 3D Evidence Space."
            />
          </div>
        )
      ) : (
        <>
          {/* Kind / State tabs */}
          <Tabs
            value={tab}
            onValueChange={next => {
              setTab(next as KnowledgeTab)
              selectBelief(undefined)
            }}
            className="flex flex-none items-center gap-3 border-b border-hairline-subtle px-6"
          >
            <TabsList aria-label="Filter Beliefs by kind and state" className="flex-1 gap-5">
              {TABS.map(item => {
                const selected = tab === item.id
                const count = countForTab(item.id)
                return (
                  <TabsTrigger key={item.id} value={item.id} className="px-0.5 py-2.5">
                    <span>{item.label}</span>
                    {count !== null && (
                      <span className={cn("text-xs font-normal tabular-nums", selected ? "text-purple/80" : "text-muted-foreground")}>{count}</span>
                    )}
                  </TabsTrigger>
                )
              })}
            </TabsList>
          </Tabs>

          {/* Dual-pane library */}
          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* Left Belief list */}
            <div
              role="listbox"
              aria-label="Belief records"
              className={cn(
                "bl-scroll flex-none overflow-y-auto px-2.5 pt-3 pb-6",
                isNarrow ? "w-full bg-background" : "w-[clamp(312px,34%,424px)] border-r border-hairline-subtle bg-inset",
              )}
            >
              <ApiErrorBanner error={listQuery.error} onRetry={() => void listQuery.refetch()} className="mb-2" />

              {listQuery.isLoading && items.length === 0 && (
                <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
                  <Loader2 aria-hidden="true" className="size-4 animate-spin" />
                  <span>Loading Beliefs…</span>
                </div>
              )}

              {items.length > 0 && (
                <div className="flex flex-col gap-0.5">
                  {items.map(item => {
                    const key = beliefKey(item.ref)
                    const isSelected = Boolean(parsedSelected && beliefKey(parsedSelected) === key)
                    return <BeliefRowItem key={key} belief={item} selected={isSelected} onSelect={() => selectBelief(item.ref)} />
                  })}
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
                  icon={BookOpen}
                  title={searchText.trim() ? "No Beliefs match this query" : tab === "retired" ? "No retired Beliefs" : "No Beliefs in this category"}
                >
                  {(searchText.trim() || tab !== "all") && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setSearchText("")
                        setTab("all")
                      }}
                    >
                      Show all active Beliefs
                    </Button>
                  )}
                </EmptyState>
              )}
            </div>

            {/* Right Belief detail pane */}
            {!isNarrow &&
              (parsedSelected ? (
                <section className="bl-scroll min-w-0 flex-1 overflow-y-auto bg-background px-[clamp(24px,4vw,56px)] pt-6 pb-14">
                  <div className="mx-auto max-w-[680px]">
                    <BeliefDetailView key={beliefKey(parsedSelected)} beliefRef={parsedSelected} onSelectBelief={ref => selectBelief(ref)} />
                  </div>
                </section>
              ) : (
                <DetailLogoPlaceholder />
              ))}
          </div>
        </>
      )}
    </div>
  )
}

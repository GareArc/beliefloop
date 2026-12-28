import { BeliefKind, beliefKey, type BeliefRef, BeliefState } from "@beliefloop/contracts"
import { type BeliefSummary, type EntityKey, EntityKind } from "@beliefloop/contracts/http"
import { Check, ChevronDown, Crosshair, Loader2, Search, Sparkles, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { usePagedApiQuery } from "@/api/hooks"
import { BELIEF_KIND_META } from "@/components/domain/badges"
import { RelativeTime } from "@/components/domain/relative-time"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { formatSourceLocation } from "@/features/findings/evidence-tree"
import { GRAPH_LAYERS, type PositionedNode, type VisualNodeKind } from "@/features/graph/graph-layout"
import { cn } from "@/lib/utils"

type PickerMode = "all" | "scene"
type BeliefFilter = "all" | "inferred" | "asserted" | "observed" | "retired"

const KIND_DOT_COLOR: Record<VisualNodeKind, string> = {
  source: "#38bdf8",
  asserted: "#9b8cff",
  observed: "#60a5fa",
  inferred: "#2dd4bf",
  ticket: "#f59e0b",
  judgment: "#c084fc",
  gap: "#94a3b8",
}

const FILTER_TABS: ReadonlyArray<{ id: BeliefFilter; label: string }> = [
  { id: "all", label: "All active" },
  { id: "inferred", label: "Inferred" },
  { id: "asserted", label: "Asserted" },
  { id: "observed", label: "Observed" },
  { id: "retired", label: "Retired" },
]

function formatOriginLabel(origins: readonly string[]): string {
  const first = origins[0]
  if (!first) return "Derived from Beliefs"
  const formatted = formatSourceLocation(first, first)
  return origins.length > 1 ? `${formatted} +${origins.length - 1}` : formatted
}

function matchesBeliefQuery(item: BeliefSummary, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return true
  return (
    item.displayId.toLowerCase().includes(q) ||
    item.ref.belief_id.toLowerCase().includes(q) ||
    item.claim.toLowerCase().includes(q) ||
    item.subject.toLowerCase().includes(q) ||
    item.aspect.toLowerCase().includes(q) ||
    item.scope.toLowerCase().includes(q) ||
    item.origins.some(origin => origin.toLowerCase().includes(q))
  )
}

function matchesSceneNodeQuery(node: PositionedNode, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return true
  return (
    node.displayId.toLowerCase().includes(q) ||
    node.label.toLowerCase().includes(q) ||
    node.subtitle.toLowerCase().includes(q) ||
    node.visualKind.toLowerCase().includes(q)
  )
}

export function BeliefGraphPicker({
  rootBelief,
  fallbackBeliefs,
  layoutNodes,
  selectedNodeId,
  hudPanelClass,
  onSelectRootBelief,
  onFocusGraphNode,
}: {
  rootBelief: BeliefRef
  fallbackBeliefs: readonly BeliefSummary[]
  layoutNodes: readonly PositionedNode[]
  selectedNodeId: EntityKey | null
  hudPanelClass: string
  onSelectRootBelief: (ref: BeliefRef) => void
  onFocusGraphNode: (node: PositionedNode) => void
}) {
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<PickerMode>("all")
  const [filter, setFilter] = useState<BeliefFilter>("all")
  const [query, setQuery] = useState("")
  const [activeIndex, setActiveIndex] = useState(0)

  const searchInputRef = useRef<HTMLInputElement>(null)
  const listContainerRef = useRef<HTMLDivElement>(null)

  const stateParam = filter === "retired" ? BeliefState.Retired : BeliefState.Active
  const kindParam: BeliefKind | undefined =
    filter === "asserted" ? BeliefKind.Asserted : filter === "observed" ? BeliefKind.Observed : filter === "inferred" ? BeliefKind.Inferred : undefined

  const trimmedQuery = query.trim()
  const beliefsQuery = usePagedApiQuery(
    "listBeliefs",
    { query: { state: stateParam, kind: kindParam, text: trimmedQuery || undefined, limit: 30 } },
    { enabled: open && mode === "all", keepPrevious: true },
  )

  const rootKey = beliefKey(rootBelief)

  // Resolve rich summary for the trigger pill from the 3D scene, live query, or workspace fallback.
  const rootSummary = useMemo<BeliefSummary | null>(() => {
    const inScene = layoutNodes.find(item => item.node?.kind === EntityKind.Belief && beliefKey(item.node.ref) === rootKey)
    if (inScene?.node?.kind === EntityKind.Belief) return inScene.node.belief
    const fromQuery = beliefsQuery.items?.find(item => beliefKey(item.ref) === rootKey)
    if (fromQuery) return fromQuery
    return fallbackBeliefs.find(item => beliefKey(item.ref) === rootKey) ?? null
  }, [beliefsQuery.items, fallbackBeliefs, layoutNodes, rootKey])

  // Track which Belief IDs are already rendered inside the current 3D graph.
  const sceneBeliefKeys = useMemo(() => {
    const set = new Set<string>()
    for (const item of layoutNodes) {
      if (item.node?.kind === EntityKind.Belief) set.add(beliefKey(item.node.ref))
    }
    return set
  }, [layoutNodes])

  const filteredBeliefs = useMemo(() => {
    const raw = beliefsQuery.items ?? fallbackBeliefs
    const byStateKind = beliefsQuery.items ? raw : raw.filter(item => item.state === stateParam && (kindParam === undefined || item.kind === kindParam))
    return byStateKind.filter(item => matchesBeliefQuery(item, trimmedQuery))
  }, [beliefsQuery.items, fallbackBeliefs, kindParam, stateParam, trimmedQuery])

  // Scene nodes grouped from top layer (Findings & Judgments) down to Sources.
  const filteredSceneNodes = useMemo(() => {
    const matching = layoutNodes.filter(node => node.visualKind !== "gap" && matchesSceneNodeQuery(node, trimmedQuery))
    const byLayer = GRAPH_LAYERS.toReversed().map(layer => ({
      layer,
      nodes: matching.filter(node => node.layer === layer.index),
    }))
    return byLayer.filter(group => group.nodes.length > 0)
  }, [layoutNodes, trimmedQuery])

  const flatSceneNodes = useMemo(() => filteredSceneNodes.flatMap(group => group.nodes), [filteredSceneNodes])
  const totalSelectable = mode === "all" ? filteredBeliefs.length : flatSceneNodes.length
  const clampedActiveIndex = totalSelectable === 0 ? -1 : Math.min(activeIndex, totalSelectable - 1)

  const counts = beliefsQuery.first?.counts
  const countForFilter = (id: BeliefFilter): number | null => {
    if (!counts) return null
    if (id === "all") return counts.active.asserted + counts.active.observed + counts.active.inferred
    if (id === "retired") return counts.retired.asserted + counts.retired.observed + counts.retired.inferred
    return counts.active[id]
  }

  // Global "/" shortcut to open the Belief picker while exploring the 3D canvas.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return
      if (document.querySelector("[role='dialog']")) return
      event.preventDefault()
      setOpen(true)
    }
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [])

  // Scroll keyboard-highlighted option into view.
  useEffect(() => {
    if (!open || clampedActiveIndex < 0) return
    const item = listContainerRef.current?.querySelector<HTMLElement>(`[data-picker-index="${clampedActiveIndex}"]`)
    item?.scrollIntoView({ block: "nearest" })
  }, [clampedActiveIndex, open])

  const commitSelectionAt = (index: number) => {
    if (mode === "all") {
      const belief = filteredBeliefs[index]
      if (!belief) return
      onSelectRootBelief(belief.ref)
      setOpen(false)
      return
    }
    const sceneNode = flatSceneNodes[index]
    if (!sceneNode) return
    onFocusGraphNode(sceneNode)
    setOpen(false)
  }

  const rootKindColor = rootSummary ? KIND_DOT_COLOR[rootSummary.kind] : "#2dd4bf"
  const rootKindLabel = rootSummary ? BELIEF_KIND_META[rootSummary.kind].label : "Belief"
  const sceneCount = layoutNodes.filter(node => node.visualKind !== "gap").length

  return (
    <Popover
      open={open}
      onOpenChange={nextOpen => {
        setOpen(nextOpen)
        if (nextOpen) {
          setActiveIndex(0)
          requestAnimationFrame(() => searchInputRef.current?.focus())
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Switch graph root Belief or locate node"
          className={cn(
            "pointer-events-auto flex h-9 max-w-[250px] cursor-pointer items-center gap-2 px-2.5 text-left text-xs transition-colors hover:border-hairline-strong focus-visible:outline-2 focus-visible:outline-[var(--focus)]",
            hudPanelClass,
          )}
        >
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: rootKindColor }} />
          <span className="shrink-0 whitespace-nowrap font-mono text-[11px] font-semibold text-foreground">
            {rootSummary?.displayId ?? rootBelief.belief_id}
          </span>
          <span className="hidden shrink-0 rounded bg-inset px-1.5 py-0.5 text-[10px] font-medium text-secondary-text sm:inline">{rootKindLabel}</span>
          <span className="hidden min-w-0 flex-1 truncate text-secondary-text 2xl:inline">{rootSummary?.claim ?? "Select Belief"}</span>
          <kbd
            aria-hidden="true"
            className="hidden shrink-0 rounded border border-hairline bg-inset px-1 py-0.5 font-mono text-[9.5px] leading-none text-muted-foreground lg:inline"
          >
            /
          </kbd>
          <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="start"
        sideOffset={8}
        className="flex w-[min(460px,calc(100vw-32px))] flex-col p-0"
        onOpenAutoFocus={event => {
          event.preventDefault()
          searchInputRef.current?.focus()
        }}
      >
        {/* Search header */}
        <div className="flex items-center gap-2 border-b border-hairline-subtle px-3 py-2.5">
          <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <input
            ref={searchInputRef}
            type="text"
            value={query}
            onChange={event => {
              setQuery(event.target.value)
              setActiveIndex(0)
            }}
            onKeyDown={event => {
              if (event.key === "ArrowDown") {
                event.preventDefault()
                if (totalSelectable > 0) setActiveIndex(prev => (prev + 1) % totalSelectable)
              } else if (event.key === "ArrowUp") {
                event.preventDefault()
                if (totalSelectable > 0) setActiveIndex(prev => (prev - 1 + totalSelectable) % totalSelectable)
              } else if (event.key === "Enter" && clampedActiveIndex >= 0) {
                event.preventDefault()
                commitSelectionAt(clampedActiveIndex)
              }
            }}
            placeholder={mode === "all" ? "Search Beliefs by ID, claim, scope, or source…" : "Filter nodes in this 3D scene…"}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground outline-none"
          />
          {beliefsQuery.isFetching && mode === "all" && <Loader2 aria-hidden="true" className="size-3.5 shrink-0 animate-spin text-muted-foreground" />}
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setQuery("")
                setActiveIndex(0)
                searchInputRef.current?.focus()
              }}
              className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-hover hover:text-foreground"
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          )}
        </div>

        {/* Mode switch: Workspace Beliefs vs In this graph */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline-subtle bg-inset/50 px-3 py-2">
          <div className="inline-flex items-center gap-0.5 rounded-[7px] bg-inset p-0.5">
            <button
              type="button"
              onClick={() => {
                setMode("all")
                setActiveIndex(0)
              }}
              className={cn(
                "cursor-pointer rounded-[5px] px-2 py-1 text-[11px] font-medium transition-colors",
                mode === "all" ? "bg-card text-foreground shadow-xs" : "text-secondary-text hover:text-foreground",
              )}
            >
              All Beliefs
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("scene")
                setActiveIndex(0)
              }}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1 rounded-[5px] px-2 py-1 text-[11px] font-medium transition-colors",
                mode === "scene" ? "bg-card text-foreground shadow-xs" : "text-secondary-text hover:text-foreground",
              )}
            >
              <span>In this graph</span>
              <span className="font-mono text-[10px] opacity-75">{sceneCount}</span>
            </button>
          </div>

          <span className="text-[11px] text-muted-foreground">{mode === "all" ? "Set as 3D root" : "Fly camera to node"}</span>
        </div>

        {/* Kind/state filter chips in All Beliefs mode */}
        {mode === "all" && (
          <div className="flex items-center gap-1 overflow-x-auto border-b border-hairline-subtle px-3 py-1.5">
            {FILTER_TABS.map(tab => {
              const active = filter === tab.id
              const count = countForFilter(tab.id)
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setFilter(tab.id)
                    setActiveIndex(0)
                  }}
                  className={cn(
                    "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors",
                    active ? "bg-accent text-purple" : "text-secondary-text hover:bg-hover hover:text-foreground",
                  )}
                >
                  <span>{tab.label}</span>
                  {count !== null && <span className="font-mono text-[10px] opacity-75">{count}</span>}
                </button>
              )
            })}
          </div>
        )}

        {/* Scrollable results list */}
        <div
          ref={listContainerRef}
          role="listbox"
          aria-label={mode === "all" ? "Beliefs" : "Nodes in current graph"}
          className="max-h-[360px] overflow-y-auto p-1.5"
        >
          {mode === "all" ? (
            filteredBeliefs.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-1.5 px-4 py-10 text-center">
                <p className="text-xs font-medium text-foreground">No matching Beliefs</p>
                <p className="text-[11px] text-muted-foreground">Try a different keyword or switch the kind filter above.</p>
              </div>
            ) : (
              <div className="flex flex-col gap-0.5">
                {filteredBeliefs.map((belief, index) => {
                  const key = beliefKey(belief.ref)
                  const isRoot = key === rootKey
                  const isHighlighted = index === clampedActiveIndex
                  const inScene = sceneBeliefKeys.has(key)
                  const meta = BELIEF_KIND_META[belief.kind]
                  const KindIcon = meta.icon

                  return (
                    <button
                      key={key}
                      type="button"
                      role="option"
                      aria-selected={isRoot}
                      data-picker-index={index}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => commitSelectionAt(index)}
                      className={cn(
                        "flex w-full cursor-pointer flex-col gap-1 rounded-[7px] px-2.5 py-2 text-left transition-colors",
                        isHighlighted ? "bg-[var(--item-hover)]" : "hover:bg-[var(--item-hover)]",
                        isRoot && "bg-[var(--item-selected)]",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5 text-[11px]">
                          <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: KIND_DOT_COLOR[belief.kind] }} />
                          <span className="whitespace-nowrap font-mono font-semibold text-foreground">{belief.displayId}</span>
                          <span className="inline-flex items-center gap-1 text-secondary-text">
                            <KindIcon aria-hidden="true" className="size-3" />
                            <span>{meta.label}</span>
                          </span>
                          {belief.state === BeliefState.Retired ? (
                            <span className="rounded bg-inset px-1.5 py-0.5 text-[10px] text-muted-foreground">Retired</span>
                          ) : (
                            <span className="rounded bg-inset px-1.5 py-0.5 text-[10px] capitalize text-muted-foreground">{belief.confidence}</span>
                          )}
                          {inScene && !isRoot && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-accent/70 px-1.5 py-0.5 text-[10px] font-medium text-purple">
                              <Sparkles aria-hidden="true" className="size-2.5" />
                              In graph
                            </span>
                          )}
                        </div>
                        {isRoot && (
                          <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] font-semibold text-purple">
                            <Check aria-hidden="true" className="size-3" />
                            Root
                          </span>
                        )}
                      </div>

                      <p className="line-clamp-2 text-[12.5px] leading-snug font-medium text-foreground">{belief.claim}</p>

                      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                        <span className="min-w-0 truncate">
                          {belief.subject}
                          {belief.scope ? ` · ${belief.scope}` : ""}
                          {` · ${formatOriginLabel(belief.origins)}`}
                        </span>
                        <RelativeTime value={belief.createdAt} inButton className="shrink-0" />
                      </div>
                    </button>
                  )
                })}

                {beliefsQuery.hasNextPage && (
                  <button
                    type="button"
                    onClick={() => void beliefsQuery.fetchNextPage()}
                    disabled={beliefsQuery.isFetchingNextPage}
                    className="mt-1 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-[6px] py-1.5 text-xs font-medium text-secondary-text hover:bg-hover hover:text-foreground disabled:opacity-50"
                  >
                    {beliefsQuery.isFetchingNextPage && <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />}
                    <span>Load more Beliefs</span>
                  </button>
                )}
              </div>
            )
          ) : filteredSceneNodes.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1.5 px-4 py-10 text-center">
              <p className="text-xs font-medium text-foreground">No matching nodes in this graph</p>
              <p className="text-[11px] text-muted-foreground">Switch to “All Beliefs” to search the full workspace.</p>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {filteredSceneNodes.map(group => (
                <div key={group.layer.index} className="flex flex-col gap-0.5">
                  <div className="px-2 py-1 font-mono text-[10px] font-semibold tracking-[0.06em] text-muted-foreground">
                    {group.layer.code} · {group.layer.label}
                  </div>
                  {group.nodes.map(node => {
                    const flatIndex = flatSceneNodes.indexOf(node)
                    const isSelected = selectedNodeId === node.id
                    const isHighlighted = flatIndex === clampedActiveIndex
                    const beliefRef = node.node?.kind === EntityKind.Belief ? node.node.ref : null

                    return (
                      <div
                        key={node.id}
                        data-picker-index={flatIndex}
                        onMouseEnter={() => setActiveIndex(flatIndex)}
                        className={cn(
                          "group flex items-start gap-2 rounded-[7px] px-2.5 py-2 transition-colors",
                          isHighlighted ? "bg-[var(--item-hover)]" : "hover:bg-[var(--item-hover)]",
                          isSelected && "bg-[var(--item-selected)]",
                        )}
                      >
                        <button
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => commitSelectionAt(flatIndex)}
                          className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 text-left"
                        >
                          <div className="flex items-center gap-1.5 text-[11px]">
                            <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: KIND_DOT_COLOR[node.visualKind] }} />
                            <span className="whitespace-nowrap font-mono font-semibold text-foreground">{node.displayId}</span>
                            <span className="capitalize text-secondary-text">{node.visualKind}</span>
                            {node.isRoot && <span className="rounded bg-accent px-1 py-0.5 text-[9.5px] font-semibold text-purple">Root</span>}
                            {node.isRetired && <span className="rounded bg-inset px-1 py-0.5 text-[9.5px] text-muted-foreground">Retired</span>}
                          </div>
                          <p className="line-clamp-1 text-xs font-medium text-foreground">{node.label}</p>
                          <p className="truncate text-[10.5px] text-muted-foreground">{node.subtitle}</p>
                        </button>

                        {beliefRef && !node.isRoot && (
                          <button
                            type="button"
                            title="Set as graph root"
                            onClick={event => {
                              event.stopPropagation()
                              onSelectRootBelief(beliefRef)
                              setOpen(false)
                            }}
                            className="mt-0.5 inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-[5px] border border-hairline bg-card px-1.5 py-1 text-[10.5px] font-medium text-secondary-text opacity-80 transition-colors hover:border-hairline-strong hover:text-foreground group-hover:opacity-100"
                          >
                            <Crosshair aria-hidden="true" className="size-3" />
                            <span>Root</span>
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Keyboard footer hint */}
        <div className="flex items-center justify-between border-t border-hairline-subtle bg-inset/40 px-3 py-1.5 text-[10.5px] text-muted-foreground">
          <span>↑↓ navigate · ↵ {mode === "all" ? "set root" : "focus node"}</span>
          <span>/ search · Esc close</span>
        </div>
      </PopoverContent>
    </Popover>
  )
}

import { beliefKey, type BeliefRef } from "@beliefloop/contracts"
import { type BeliefSummary, type EntityKey, EntityKind, GraphDirection } from "@beliefloop/contracts/http"
import { useNavigate } from "@tanstack/react-router"
import { ArrowUpRight, Compass, Crosshair, Eye, GitBranch, Layers, Loader2, Radar, RotateCcw, Tag, X } from "lucide-react"
import { lazy, Suspense, useCallback, useMemo, useState } from "react"
import { useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type { CameraPreset } from "@/features/graph/belief-graph-canvas"
import { BeliefGraphPicker } from "@/features/graph/belief-graph-picker"
import { computeLayeredGraphLayout, type PositionedNode } from "@/features/graph/graph-layout"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

const BeliefGraphCanvas = lazy(() => import("@/features/graph/belief-graph-canvas"))

const LEGEND_ITEMS = [
  { label: "Source", color: "#38bdf8" },
  { label: "Asserted", color: "#9b8cff" },
  { label: "Observed", color: "#60a5fa" },
  { label: "Inferred", color: "#2dd4bf" },
  { label: "Finding", color: "#f59e0b" },
  { label: "Judgment", color: "#c084fc" },
] as const

function resolveFocusedBelief({
  selectedNodeId,
  graphNodes,
  replacements,
  availableBeliefs,
  rootBelief,
  rootKey,
}: {
  selectedNodeId: EntityKey | null
  graphNodes: readonly { id: EntityKey; kind: EntityKind; ref?: BeliefRef; belief?: BeliefSummary }[] | undefined
  replacements: { steps: readonly { retired: BeliefSummary; replacedBy: { ref: BeliefRef; belief: BeliefSummary | null } | null }[] } | undefined
  availableBeliefs: readonly BeliefSummary[]
  rootBelief: BeliefRef
  rootKey: string
}): { ref: BeliefRef; displayId: string } {
  if (selectedNodeId) {
    const graphMatch = graphNodes?.find(item => item.id === selectedNodeId)
    if (graphMatch?.kind === EntityKind.Belief && graphMatch.ref && graphMatch.belief) {
      return { ref: graphMatch.ref, displayId: graphMatch.belief.displayId }
    }
    if (replacements) {
      for (const step of replacements.steps) {
        if (`belief:${step.retired.ref.belief_id}` === selectedNodeId) {
          return { ref: step.retired.ref, displayId: step.retired.displayId }
        }
        if (step.replacedBy?.belief && `belief:${step.replacedBy.ref.belief_id}` === selectedNodeId) {
          return { ref: step.replacedBy.ref, displayId: step.replacedBy.belief.displayId }
        }
      }
    }
  }
  const rootSummary = availableBeliefs.find(item => beliefKey(item.ref) === rootKey)
  return { ref: rootBelief, displayId: rootSummary?.displayId ?? rootBelief.belief_id }
}

export function BeliefGraphExplorer({
  rootBelief,
  availableBeliefs,
  onSelectRootBelief,
}: {
  rootBelief: BeliefRef
  availableBeliefs: readonly BeliefSummary[]
  onSelectRootBelief: (ref: BeliefRef) => void
}) {
  const navigate = useNavigate()
  const theme = useUiStore(state => state.theme)
  const pushInspect = useUiStore(state => state.pushInspect)

  const [direction, setDirection] = useState<GraphDirection>(GraphDirection.Both)
  const [depth, setDepth] = useState<number>(3)
  const [impactMode, setImpactMode] = useState(false)
  const [showReplacements, setShowReplacements] = useState(true)
  const [showLayers, setShowLayers] = useState(true)
  const [showLabels, setShowLabels] = useState(true)
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>("perspective")
  const [presetVersion, setPresetVersion] = useState(0)
  const [selectedNodeId, setSelectedNodeId] = useState<EntityKey | null>(`belief:${rootBelief.belief_id}`)
  const [lineageTarget, setLineageTarget] = useState<{ rootKey: string; ref: BeliefRef } | null>(null)

  const rootKey = beliefKey(rootBelief)

  const graphQuery = useApiQuery("getBeliefGraph", {
    params: { beliefId: rootBelief },
    query: { direction, depth, nodes: 120 },
  })

  // Keep the replacement query anchored to a primary graph Belief so clicking a merged retired node
  // does not drop the lineage chain that rendered it.
  const lineageBeliefRef = lineageTarget && lineageTarget.rootKey === rootKey ? lineageTarget.ref : rootBelief

  const replacementsQuery = useApiQuery("getBeliefReplacements", { params: { beliefId: lineageBeliefRef } }, { enabled: showReplacements })

  // Resolve the currently selected Belief (including merged retired lineage Beliefs) for impact inspection.
  const focusedBelief = resolveFocusedBelief({
    selectedNodeId,
    graphNodes: graphQuery.data?.graph.nodes,
    replacements: replacementsQuery.data,
    availableBeliefs,
    rootBelief,
    rootKey,
  })

  const impactQuery = useApiQuery("getBeliefImpact", { params: { beliefId: focusedBelief.ref }, query: { nodes: 80 } }, { enabled: impactMode })

  const layout = useMemo(() => {
    if (!graphQuery.data) return null
    return computeLayeredGraphLayout({
      graph: graphQuery.data.graph,
      rootId: graphQuery.data.root,
      impact: impactMode ? impactQuery.data : undefined,
      replacements: showReplacements ? replacementsQuery.data : undefined,
      showReplacements,
    })
  }, [graphQuery.data, impactMode, impactQuery.data, replacementsQuery.data, showReplacements])

  const selectedNode: PositionedNode | null = useMemo(() => {
    if (!layout || !selectedNodeId) return null
    return layout.nodeById.get(selectedNodeId) ?? null
  }, [layout, selectedNodeId])

  const handleSelectNode = useCallback(
    (node: PositionedNode | null) => {
      if (!node) {
        setSelectedNodeId(null)
        return
      }
      if (node.visualKind === "gap" && node.gapBeliefId) {
        onSelectRootBelief({ belief_id: node.gapBeliefId })
        setSelectedNodeId(`belief:${node.gapBeliefId}`)
        return
      }
      // Only re-anchor lineage queries when clicking a Belief that belongs to the base graph;
      // clicking a merged retired replacement node keeps its lineage chain mounted and inspectable.
      if (node.node?.kind === EntityKind.Belief) {
        const inBaseGraph = graphQuery.data?.graph.nodes.some(item => item.id === node.id) ?? false
        if (inBaseGraph) {
          setLineageTarget({ rootKey, ref: node.node.ref })
        }
      }
      setSelectedNodeId(node.id)
    },
    [graphQuery.data, onSelectRootBelief, rootKey],
  )

  const handleInspectSelected = () => {
    if (!selectedNode?.node) return
    const record = selectedNode.node
    switch (record.kind) {
      case EntityKind.Belief:
        pushInspect({ type: "belief", ref: record.ref })
        return
      case EntityKind.Source: {
        // Pick the first cited locator if any edge cites this source.
        const citingEdge = layout?.edges.find(e => e.toId === record.id && e.citationLabel)
        const locator = citingEdge?.citationLabel?.split(",")[0]?.trim()
        pushInspect({ type: "source", ref: { source_id: record.source.id, ...(locator ? { locator } : {}) } })
        return
      }
      case EntityKind.Ticket:
        void navigate({ to: "/findings/$ticketId", params: { ticketId: record.finding.id } })
        return
      case EntityKind.Judgment:
        pushInspect({ type: "analysis", operationId: record.judgment.operationId, ticketId: record.judgment.ticketIds[0] })
    }
  }

  const isDark = theme === "dark"
  const hudPanelClass = cn(
    "rounded-[10px] border backdrop-blur-md shadow-[var(--shadow-float)]",
    isDark ? "border-white/12 bg-[#121420]/84 text-[#edf0f7]" : "border-black/10 bg-white/88 text-[#1b1e2b]",
  )

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Main 3D WebGL stage */}
      {graphQuery.error ? (
        <div className="flex flex-1 items-center justify-center p-8">
          <div className="w-full max-w-md">
            <ApiErrorBanner error={graphQuery.error} onRetry={() => void graphQuery.refetch()} />
          </div>
        </div>
      ) : layout ? (
        <Suspense
          fallback={
            <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 aria-hidden="true" className="size-4 animate-spin text-purple" />
              <span>Initializing 3D Evidence Space…</span>
            </div>
          }
        >
          <BeliefGraphCanvas
            layout={layout}
            theme={theme}
            selectedNodeId={selectedNodeId}
            showLayers={showLayers}
            showLabels={showLabels}
            impactMode={impactMode}
            cameraPreset={cameraPreset}
            presetVersion={presetVersion}
            onSelectNode={handleSelectNode}
          />
        </Suspense>
      ) : (
        <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Loader2 aria-hidden="true" className="size-4 animate-spin text-purple" />
          <span>Loading evidence graph…</span>
        </div>
      )}

      {/* Unified Top HUD: root picker, traversal controls, camera & scene toggles + impact status */}
      <div className="pointer-events-none absolute inset-x-4 top-4 z-10 flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <BeliefGraphPicker
              rootBelief={rootBelief}
              fallbackBeliefs={availableBeliefs}
              layoutNodes={layout?.nodes ?? []}
              selectedNodeId={selectedNodeId}
              hudPanelClass={hudPanelClass}
              onSelectRootBelief={nextRef => {
                onSelectRootBelief(nextRef)
                setSelectedNodeId(`belief:${nextRef.belief_id}`)
              }}
              onFocusGraphNode={node => handleSelectNode(node)}
            />

            <div className={cn("pointer-events-auto flex flex-wrap items-center gap-1 p-1", hudPanelClass)}>
              <ToggleGroup
                type="single"
                aria-label="Graph traversal direction"
                value={direction}
                onValueChange={next => {
                  if (next === GraphDirection.Both || next === GraphDirection.Upstream || next === GraphDirection.Downstream) {
                    setDirection(next)
                  }
                }}
                className="inline-flex shrink-0 flex-nowrap items-center gap-0.5"
              >
                <ToggleGroupItem
                  value={GraphDirection.Both}
                  className="cursor-pointer rounded-[6px] px-2 py-1 text-xs font-medium text-secondary-text hover:text-foreground data-[state=on]:bg-accent data-[state=on]:text-purple"
                >
                  Both
                </ToggleGroupItem>
                <ToggleGroupItem
                  value={GraphDirection.Upstream}
                  className="cursor-pointer rounded-[6px] px-2 py-1 text-xs font-medium text-secondary-text hover:text-foreground data-[state=on]:bg-accent data-[state=on]:text-purple"
                >
                  Upstream
                </ToggleGroupItem>
                <ToggleGroupItem
                  value={GraphDirection.Downstream}
                  className="cursor-pointer rounded-[6px] px-2 py-1 text-xs font-medium text-secondary-text hover:text-foreground data-[state=on]:bg-accent data-[state=on]:text-purple"
                >
                  Downstream
                </ToggleGroupItem>
              </ToggleGroup>

              <span aria-hidden="true" className="h-4 w-px bg-hairline" />

              <Select value={String(depth)} onValueChange={next => setDepth(Number(next))}>
                <SelectTrigger aria-label="Graph depth" className="h-7 w-[82px] border-none bg-transparent px-1.5 text-xs shadow-none">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">Depth 1</SelectItem>
                  <SelectItem value="2">Depth 2</SelectItem>
                  <SelectItem value="3">Depth 3</SelectItem>
                  <SelectItem value="5">Depth 5</SelectItem>
                </SelectContent>
              </Select>

              <span aria-hidden="true" className="h-4 w-px bg-hairline" />

              <button
                type="button"
                onClick={() => setImpactMode(prev => !prev)}
                aria-pressed={impactMode}
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[6px] px-2 text-xs font-medium transition-colors",
                  impactMode ? "bg-[#fb7185]/20 text-[#fb7185]" : "text-secondary-text hover:bg-hover hover:text-foreground",
                )}
              >
                <Radar aria-hidden="true" className="size-3.5" />
                <span>Impact</span>
              </button>

              <button
                type="button"
                onClick={() => setShowReplacements(prev => !prev)}
                aria-pressed={showReplacements}
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[6px] px-2 text-xs font-medium transition-colors",
                  showReplacements ? "bg-accent text-purple" : "text-secondary-text hover:bg-hover hover:text-foreground",
                )}
              >
                <GitBranch aria-hidden="true" className="size-3.5" />
                <span>Lineage</span>
              </button>
            </div>
          </div>

          <div className={cn("pointer-events-auto flex items-center gap-1 p-1", hudPanelClass)}>
            <button
              type="button"
              onClick={() => setShowLayers(prev => !prev)}
              aria-pressed={showLayers}
              className={cn(
                "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[6px] px-2 text-xs font-medium transition-colors",
                showLayers ? "bg-accent text-purple" : "text-secondary-text hover:bg-hover hover:text-foreground",
              )}
            >
              <Layers aria-hidden="true" className="size-3.5" />
              <span>Layers</span>
            </button>

            <button
              type="button"
              onClick={() => setShowLabels(prev => !prev)}
              aria-pressed={showLabels}
              className={cn(
                "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[6px] px-2 text-xs font-medium transition-colors",
                showLabels ? "bg-accent text-purple" : "text-secondary-text hover:bg-hover hover:text-foreground",
              )}
            >
              <Tag aria-hidden="true" className="size-3.5" />
              <span>Labels</span>
            </button>

            <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-hairline" />

            <button
              type="button"
              onClick={() => {
                setCameraPreset(prev => (prev === "perspective" ? "top" : "perspective"))
                setPresetVersion(v => v + 1)
              }}
              className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[6px] px-2 text-xs font-medium text-secondary-text transition-colors hover:bg-hover hover:text-foreground"
            >
              <Compass aria-hidden="true" className="size-3.5" />
              <span>{cameraPreset === "perspective" ? "Top view" : "3D view"}</span>
            </button>

            <button
              type="button"
              aria-label="Reset camera"
              onClick={() => {
                setSelectedNodeId(null)
                setCameraPreset("perspective")
                setPresetVersion(v => v + 1)
              }}
              className="inline-flex size-7 cursor-pointer items-center justify-center rounded-[6px] text-secondary-text transition-colors hover:bg-hover hover:text-foreground"
            >
              <RotateCcw aria-hidden="true" className="size-3.5" />
            </button>
          </div>
        </div>

        {/* Impact summary banner */}
        {impactMode && (
          <div className="flex">
            {impactQuery.data ? (
              <div
                className={cn(
                  "pointer-events-auto flex items-center gap-2 rounded-[8px] border border-[#fb7185]/35 px-3 py-1.5 text-xs backdrop-blur-md",
                  isDark ? "bg-[#2a121b]/88 text-[#fda4af]" : "bg-[#fff1f2]/92 text-[#be123c]",
                )}
              >
                <Radar aria-hidden="true" className="size-3.5 flex-none" />
                <span className="tabular-nums">
                  Blast radius for <strong className="font-mono">{focusedBelief.displayId}</strong>: <strong>{impactQuery.data.counts.beliefs.active}</strong>{" "}
                  active {impactQuery.data.counts.beliefs.active === 1 ? "Belief" : "Beliefs"} ·{" "}
                  <strong>{impactQuery.data.counts.tickets.open + impactQuery.data.counts.tickets.resolved}</strong>{" "}
                  {impactQuery.data.counts.tickets.open + impactQuery.data.counts.tickets.resolved === 1 ? "finding" : "findings"}
                </span>
              </div>
            ) : impactQuery.isLoading && impactQuery.errorUpdateCount === 0 ? (
              <div className={cn("pointer-events-auto flex items-center gap-2 px-3 py-1.5 text-xs text-secondary-text", hudPanelClass)}>
                <Loader2 aria-hidden="true" className="size-3.5 animate-spin text-[#fb7185]" />
                <span>Calculating blast radius for {focusedBelief.displayId}…</span>
              </div>
            ) : (
              <div className={cn("pointer-events-auto flex items-center gap-2 px-3 py-1.5 text-xs text-secondary-text", hudPanelClass)}>
                <Radar aria-hidden="true" className="size-3.5 flex-none text-[#fb7185]" />
                <span>No downstream impact recorded for {focusedBelief.displayId} — click a factual Belief to inspect its blast radius.</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Unified Bottom HUD: legend + floating selection inspector card */}
      <div className="pointer-events-none absolute inset-x-4 bottom-4 z-10 flex flex-wrap items-end justify-between gap-3">
        <div className={cn("pointer-events-auto flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[11px]", hudPanelClass)}>
          {LEGEND_ITEMS.map(item => (
            <span key={item.label} className="inline-flex items-center gap-1.5 text-secondary-text">
              <span aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: item.color }} />
              <span>{item.label}</span>
            </span>
          ))}
          {!selectedNode && (
            <>
              <span aria-hidden="true" className="hidden text-muted-foreground opacity-45 xl:inline">
                ·
              </span>
              <span className="hidden text-muted-foreground xl:inline">Drag to orbit · Scroll to zoom · Click node to focus</span>
            </>
          )}
        </div>

        {selectedNode && (
          <aside className={cn("pointer-events-auto flex w-[min(340px,100%)] shrink-0 flex-col gap-3 p-4", hudPanelClass)}>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="whitespace-nowrap font-mono font-semibold text-purple">{selectedNode.displayId}</span>
                  <span className="text-muted-foreground capitalize">{selectedNode.visualKind}</span>
                  {selectedNode.isRoot && <span className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-semibold text-purple">Root</span>}
                  {selectedNode.isRetired && <span className="rounded bg-inset px-1.5 py-0.5 text-[10px] text-muted-foreground">Retired</span>}
                  {impactMode && selectedNode.impactDistance !== null && (
                    <span className="rounded bg-[#fb7185]/20 px-1.5 py-0.5 text-[10px] font-semibold text-[#fb7185]">Hop +{selectedNode.impactDistance}</span>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">{selectedNode.subtitle}</p>
              </div>
              <button
                type="button"
                aria-label="Close selection panel"
                onClick={() => setSelectedNodeId(null)}
                className="inline-flex size-6 flex-none cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-hover hover:text-foreground"
              >
                <X aria-hidden="true" className="size-3.5" />
              </button>
            </div>

            <p className="text-sm leading-snug font-medium text-foreground">{selectedNode.label}</p>

            <div className="flex items-center gap-2 pt-0.5">
              {selectedNode.node?.kind === EntityKind.Belief && !selectedNode.isRoot && (
                <Button
                  size="sm"
                  variant="outline"
                  className="flex-1 justify-center whitespace-nowrap"
                  onClick={() => {
                    const nextRef = selectedNode.node?.kind === EntityKind.Belief ? selectedNode.node.ref : null
                    if (nextRef) {
                      onSelectRootBelief(nextRef)
                      setSelectedNodeId(`belief:${nextRef.belief_id}`)
                    }
                  }}
                >
                  <Crosshair aria-hidden="true" className="size-3.5" />
                  <span>Set as root</span>
                </Button>
              )}
              {selectedNode.node && (
                <Button size="sm" className="flex-1 justify-center whitespace-nowrap" onClick={handleInspectSelected}>
                  <Eye aria-hidden="true" className="size-3.5" />
                  <span>Inspect details</span>
                  <ArrowUpRight aria-hidden="true" className="size-3.5" />
                </Button>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  )
}

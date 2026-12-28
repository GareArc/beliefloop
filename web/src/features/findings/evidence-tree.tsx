import { type BeliefRef, beliefKey, Classification, type SourceRef } from "@beliefloop/contracts"
import { type CitedBeliefView, displayId, type EvidenceNode, type TicketDetail, type TicketTrace } from "@beliefloop/contracts/http"
import { ArrowRight, ArrowUpRight, ChevronRight, EqualNot, FileCode2, FileText, GitPullRequest, Info, MessageSquareText, TriangleAlert } from "lucide-react"
import { useState } from "react"
import { ConfidenceBadge, KindBadge } from "@/components/domain/badges"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Tooltip } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

export function formatLocator(locator?: string): string {
  if (!locator) return ""
  const match = /^L(\d+)(?:-L?(\d+))?$/i.exec(locator)
  if (!match) return locator
  const start = match[1]
  const end = match[2]
  if (!start) return locator
  return end && end !== start ? `Lines ${start}–${end}` : `Line ${start}`
}

export function formatSourceLocation(location: string | null | undefined, fallbackId: string): string {
  if (!location) return displayId("S", fallbackId)
  const prMatch = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/i.exec(location)
  if (prMatch) return `${prMatch[1]} #${prMatch[2]}`
  if (location.startsWith("document:")) return location.slice("document:".length)
  if (location.startsWith("human:")) return "Resolution transcript"
  const parts = location.split("/").filter(Boolean)
  return parts[parts.length - 1] ?? location
}

function SourceIcon({ location }: { location: string | null | undefined }) {
  const cls = "size-3.5 flex-none text-muted-foreground"
  if (!location) return <FileText aria-hidden="true" className={cls} strokeWidth={1.8} />
  if (location.includes("/pull/")) return <GitPullRequest aria-hidden="true" className={cls} strokeWidth={1.8} />
  if (location.startsWith("human:")) return <MessageSquareText aria-hidden="true" className={cls} strokeWidth={1.8} />
  if (/\.(ts|tsx|js|jsx|py|go|rs|conf|yaml|yml|json)$/i.test(location)) {
    return <FileCode2 aria-hidden="true" className={cls} strokeWidth={1.8} />
  }
  return <FileText aria-hidden="true" className={cls} strokeWidth={1.8} />
}

export function SourceLinkChip({ sourceRef, location, compact = false }: { sourceRef: SourceRef; location: string | null | undefined; compact?: boolean }) {
  const pushInspect = useUiStore(state => state.pushInspect)
  const baseLabel = formatSourceLocation(location, sourceRef.source_id)
  const locText = formatLocator(sourceRef.locator)
  const fullLabel = locText ? `${baseLabel} · ${locText}` : baseLabel

  const tooltipLabel = location ? `${location}${sourceRef.locator ? ` (${sourceRef.locator})` : ""}` : sourceRef.source_id

  return (
    <Tooltip content={tooltipLabel}>
      <button
        type="button"
        onClick={() => pushInspect({ type: "source", ref: sourceRef })}
        className={cn(
          "inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-[6px] text-left transition-colors duration-150 hover:text-purple hover:underline underline-offset-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
          compact ? "py-0.5 text-xs text-muted-foreground" : "py-1 text-[0.8125rem] text-secondary-text",
        )}
      >
        {!compact && <SourceIcon location={location} />}
        <span className="min-w-0 truncate">{fullLabel}</span>
        <ArrowUpRight aria-hidden="true" className="size-3 flex-none" strokeWidth={1.8} />
      </button>
    </Tooltip>
  )
}

export function ComparisonSides({ ticket }: { ticket: TicketDetail }) {
  const pushInspect = useUiStore(state => state.pushInspect)

  if (ticket.finding.classification !== Classification.Difference) return null

  const premiseSides = ticket.cited.filter(item => item.roles.includes("premise") && item.belief !== null)
  const sides = premiseSides.length >= 2 ? premiseSides.slice(0, 2) : ticket.cited.filter(item => item.belief !== null).slice(0, 2)
  if (sides.length < 2) return null

  const left = sides[0]
  const right = sides[1]
  if (!left || !right || !left.belief || !right.belief) return null

  return (
    <section aria-label="Comparing cited sides" className="@container mt-6">
      <div className="mb-2.5 flex items-center gap-2 text-[0.8125rem] font-semibold text-difference">
        <EqualNot aria-hidden="true" className="size-4" strokeWidth={2.1} />
        <span>Cited records show a difference</span>
      </div>

      <div className="grid grid-cols-1 items-stretch gap-3 @[560px]:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
        <ComparisonCard item={left} tone="left" onOpen={() => pushInspect({ type: "belief", ref: left.ref })} />
        <div
          aria-hidden="true"
          className="hidden size-7 self-center justify-self-center place-items-center rounded-full bg-difference-soft text-difference @[560px]:grid"
        >
          <EqualNot className="size-3.5" strokeWidth={2.2} />
        </div>
        <ComparisonCard item={right} tone="right" onOpen={() => pushInspect({ type: "belief", ref: right.ref })} />
      </div>
    </section>
  )
}

function ComparisonCard({ item, tone, onOpen }: { item: CitedBeliefView; tone: "left" | "right"; onOpen: () => void }) {
  const belief = item.belief
  if (!belief) return null
  const primarySource = item.sources[0]

  return (
    <div
      className={cn(
        "flex min-w-0 flex-col justify-between gap-3 overflow-hidden rounded-[var(--radius-panel)] px-5 py-4 transition-colors",
        tone === "left" ? "bg-compare-left" : "bg-compare-right",
      )}
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <KindBadge kind={belief.kind} />
        {primarySource && <SourceLinkChip sourceRef={primarySource.ref} location={primarySource.location} compact />}
      </div>

      <button
        type="button"
        onClick={onOpen}
        className="block w-full cursor-pointer text-left text-[1.0625rem] font-semibold leading-snug tracking-[-0.015em] text-foreground transition-colors hover:text-purple focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
      >
        {belief.claim}
      </button>

      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 truncate">
          {belief.subject} · {belief.scope}
        </span>
        <span className="inline-flex flex-none items-center gap-1.5 font-mono">
          <span>{item.displayId}</span>
          {!item.isActive && <span className="font-sans text-[11px] font-medium text-retired">· Retired</span>}
        </span>
      </div>
    </div>
  )
}

type EvidenceLookup = {
  nodesByKey: Map<string, EvidenceNode>
  citedByKey: Map<string, CitedBeliefView>
  sourceLocationById: Map<string, string | null>
}

function collectDescendantSourceIds(premiseRefs: BeliefRef[], lookup: EvidenceLookup, visited = new Set<string>()): Set<string> {
  const ids = new Set<string>()
  for (const ref of premiseRefs) {
    const key = beliefKey(ref)
    if (visited.has(key)) continue
    visited.add(key)
    const node = lookup.nodesByKey.get(key)
    if (!node) continue
    for (const sref of node.sources) ids.add(sref.source_id)
    for (const nested of collectDescendantSourceIds(node.premises, lookup, visited)) ids.add(nested)
  }
  return ids
}

function EvidenceTreeNode({ beliefRef, depth, branchPath, lookup }: { beliefRef: BeliefRef; depth: number; branchPath: Set<string>; lookup: EvidenceLookup }) {
  const pushInspect = useUiStore(state => state.pushInspect)
  const [expandedDeep, setExpandedDeep] = useState(false)

  const key = beliefKey(beliefRef)
  const node = lookup.nodesByKey.get(key)
  const cited = lookup.citedByKey.get(key)
  const summary = node?.belief ?? cited?.belief ?? null
  const labelId = cited?.displayId ?? node?.belief?.displayId ?? displayId("B", beliefRef.belief_id)

  if (!summary) {
    return (
      <li className={cn("flex flex-col gap-1.5", depth === 0 ? "bg-[color-mix(in_srgb,var(--conflict)_6%,transparent)] px-4 py-3" : "relative py-1")}>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <TriangleAlert aria-hidden="true" className="size-3.5 text-destructive" />
          <span className="font-mono text-secondary-text">{labelId}</span>
          <span className="text-destructive">This cited record is currently unavailable.</span>
        </div>
      </li>
    )
  }

  const premises = node?.premises ?? cited?.belief?.basis.premise_refs ?? []
  const rawSources = node?.sources ?? cited?.sources.map(s => s.ref) ?? []
  const hasPremises = premises.length > 0
  const nextPath = new Set(branchPath)
  nextPath.add(key)

  const descendantSourceIds = hasPremises && rawSources.length > 0 ? collectDescendantSourceIds(premises, lookup) : new Set<string>()
  const visibleSources = rawSources.filter(sref => !descendantSourceIds.has(sref.source_id))

  const isRetired = cited ? !cited.isActive || cited.belief?.state === "retired" : summary.state === "retired"
  const replacedByRef = cited?.belief?.retirement?.replaced_by ?? null
  const showConfidence = summary.confidence === "low" || summary.confidence === "medium"
  const shouldCollapseChildren = hasPremises && depth >= 1 && !expandedDeep

  return (
    <li
      className={cn(
        "flex min-w-0 flex-col gap-1.5",
        depth === 0
          ? "px-4 py-3.5 transition-colors hover:bg-[var(--item-hover)]"
          : "relative py-0.5 before:absolute before:top-3 before:-left-4 before:h-px before:w-2.5 before:bg-hairline-strong",
      )}
    >
      <button
        type="button"
        onClick={() => pushInspect({ type: "belief", ref: beliefRef })}
        className="group flex w-full cursor-pointer items-start gap-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
      >
        <KindBadge kind={summary.kind} pill className="mt-0.5" />
        <span
          className={cn(
            "min-w-0 flex-1 text-sm leading-relaxed text-foreground transition-colors group-hover:text-purple",
            depth === 0 ? "font-medium" : "font-normal",
          )}
        >
          {summary.claim}
        </span>
      </button>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span className="font-mono">{labelId}</span>
        {showConfidence && (
          <>
            <span aria-hidden="true" className="opacity-55">
              ·
            </span>
            <ConfidenceBadge confidence={summary.confidence} />
          </>
        )}
        {hasPremises && !shouldCollapseChildren && (
          <>
            <span aria-hidden="true" className="opacity-55">
              ·
            </span>
            <span>
              Rests on {premises.length} {premises.length === 1 ? "premise" : "premises"}
            </span>
          </>
        )}
        {isRetired && (
          <span className="inline-flex items-center gap-1.5">
            <span className="rounded-[4px] bg-accent px-1.5 py-0.5 text-[11px] font-semibold text-muted-foreground">Retired since</span>
            {replacedByRef && (
              <button
                type="button"
                onClick={() => pushInspect({ type: "belief", ref: replacedByRef })}
                className="cursor-pointer font-mono text-xs text-purple underline-offset-2 hover:underline"
              >
                Replaced by {displayId("B", replacedByRef.belief_id)}
              </button>
            )}
          </span>
        )}
        {visibleSources.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            {visibleSources.map(sref => {
              const loc = lookup.sourceLocationById.get(sref.source_id) ?? cited?.sources.find(s => s.ref.source_id === sref.source_id)?.location ?? null
              return <SourceLinkChip key={`${sref.source_id}:${sref.locator ?? ""}`} sourceRef={sref} location={loc} compact />
            })}
          </div>
        )}
      </div>

      {hasPremises &&
        (depth >= 1 ? (
          <Collapsible open={expandedDeep} onOpenChange={setExpandedDeep} className="mt-1">
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className="inline-flex cursor-pointer items-center gap-1 rounded-[5px] bg-[color-mix(in_srgb,var(--selected)_60%,transparent)] px-2 py-0.5 text-xs font-medium text-purple transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] [&[data-state=open]>svg]:rotate-90"
              >
                <ChevronRight aria-hidden="true" className="size-3.5 transition-transform duration-150" />
                <span>{expandedDeep ? "Hide supporting evidence" : `Show supporting evidence (${premises.length})`}</span>
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul
                aria-label={`Supporting evidence for ${labelId}`}
                className="mt-2 ml-2 flex list-none flex-col gap-2.5 border-l-[1.5px] border-hairline-strong py-0.5 pl-4"
              >
                {premises.map(premiseRef => {
                  const pk = beliefKey(premiseRef)
                  if (nextPath.has(pk)) {
                    return (
                      <li key={pk} className="text-xs text-muted-foreground">
                        Already cited: {displayId("B", premiseRef.belief_id)}
                      </li>
                    )
                  }
                  return <EvidenceTreeNode key={pk} beliefRef={premiseRef} depth={depth + 1} branchPath={nextPath} lookup={lookup} />
                })}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        ) : (
          <ul
            aria-label={`Supporting evidence for ${labelId}`}
            className="mt-2 ml-2 flex list-none flex-col gap-2.5 border-l-[1.5px] border-hairline-strong py-0.5 pl-4"
          >
            {premises.map(premiseRef => {
              const pk = beliefKey(premiseRef)
              if (nextPath.has(pk)) {
                return (
                  <li key={pk} className="text-xs text-muted-foreground">
                    Already cited: {displayId("B", premiseRef.belief_id)}
                  </li>
                )
              }
              return <EvidenceTreeNode key={pk} beliefRef={premiseRef} depth={depth + 1} branchPath={nextPath} lookup={lookup} />
            })}
          </ul>
        ))}
    </li>
  )
}

export function EvidenceSection({ ticket, trace }: { ticket: TicketDetail; trace?: TicketTrace }) {
  const pushInspect = useUiStore(state => state.pushInspect)

  const nodesByKey = new Map<string, EvidenceNode>()
  for (const node of trace?.nodes ?? []) {
    nodesByKey.set(beliefKey(node.ref), node)
  }

  const citedByKey = new Map<string, CitedBeliefView>()
  for (const item of ticket.cited) {
    citedByKey.set(beliefKey(item.ref), item)
  }

  const sourceLocationById = new Map<string, string | null>()
  for (const s of trace?.sources ?? []) {
    sourceLocationById.set(s.ref.source_id, s.source?.origin.location ?? null)
  }
  for (const item of ticket.cited) {
    for (const s of item.sources) {
      if (!sourceLocationById.has(s.ref.source_id)) {
        sourceLocationById.set(s.ref.source_id, s.location)
      }
    }
  }

  const lookup: EvidenceLookup = { nodesByKey, citedByKey, sourceLocationById }

  // Root refs: prefer trace roots, fall back to ticket target + premises, deduplicated while keeping target first.
  const rawRoots: BeliefRef[] = trace && trace.roots.length > 0 ? trace.roots : [ticket.target, ...ticket.premises]
  const seenRoots = new Set<string>()
  const rootRefs = rawRoots.filter(ref => {
    const key = beliefKey(ref)
    if (seenRoots.has(key)) return false
    seenRoots.add(key)
    return true
  })

  // Avoid listing premises at depth 0 if they are already children of the target root node.
  const childOfRootKeys = new Set<string>()
  for (const ref of rootRefs) {
    const node = nodesByKey.get(beliefKey(ref))
    const premises = node?.premises ?? citedByKey.get(beliefKey(ref))?.belief?.basis.premise_refs ?? []
    for (const p of premises) childOfRootKeys.add(beliefKey(p))
  }
  const topLevelRoots = rootRefs.filter(ref => !childOfRootKeys.has(beliefKey(ref)))
  const displayRoots = topLevelRoots.length > 0 ? topLevelRoots : rootRefs

  const totalCount = Math.max(nodesByKey.size, citedByKey.size)

  return (
    <section aria-label="Evidence" className="mt-7">
      <div className="mb-2.5 flex min-h-7 items-center gap-2">
        <h2 className="text-base font-semibold text-foreground">Evidence</h2>
        {totalCount > 0 && <span className="text-[0.8125rem] font-medium tabular-nums text-muted-foreground">{totalCount}</span>}
        <button
          type="button"
          onClick={() => pushInspect({ type: "analysis", operationId: ticket.judgment.operationId, ticketId: ticket.finding.id })}
          className="ml-auto inline-flex cursor-pointer items-center gap-1 text-[0.8125rem] font-medium text-muted-foreground transition-colors hover:text-purple hover:underline underline-offset-3"
        >
          <span>Analysis</span>
          <ArrowRight aria-hidden="true" className="size-3.5" />
        </button>
      </div>

      {displayRoots.length > 0 ? (
        <ul className="divide-y divide-hairline-subtle overflow-hidden rounded-[8px] border border-hairline bg-background">
          {displayRoots.map(ref => (
            <EvidenceTreeNode key={beliefKey(ref)} beliefRef={ref} depth={0} branchPath={new Set()} lookup={lookup} />
          ))}
        </ul>
      ) : (
        <div className="rounded-[8px] border border-hairline bg-background px-4 py-3.5 text-[0.8125rem] text-muted-foreground">
          No cited Beliefs recorded. Open Analysis to inspect the underlying judgment run.
        </div>
      )}

      {trace && trace.missing.length > 0 && (
        <p role="alert" className="mt-2.5 flex items-start gap-2 text-xs text-warning">
          <Info aria-hidden="true" className="mt-0.5 size-3.5 flex-none" />
          <span>Missing records in trace: {trace.missing.map(m => `${m.what} ${m.id}`).join(", ")}</span>
        </p>
      )}
    </section>
  )
}

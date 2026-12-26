import { beliefKey } from "@contracts"
import { type ActivityEvent, ActivityType, displayId, type JudgmentSummary } from "@contracts/http"
import { useNavigate } from "@tanstack/react-router"
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Archive,
  ArrowRight,
  BellRing,
  BookmarkCheck,
  ChevronRight,
  CircleCheck,
  Clock3,
  Database,
  FileText,
  GitCompare,
  GitPullRequest,
  History,
  Info,
  Layers,
  LayoutList,
  Loader2,
  type LucideIcon,
} from "lucide-react"
import { useMemo, useState } from "react"
import { usePagedApiQuery } from "@/api/hooks"
import { ActorLabel } from "@/components/domain/actor-label"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { RelativeTime } from "@/components/domain/relative-time"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/ui/empty-state"
import { useShell } from "@/features/shell/workbench-layout"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

export type ActivityTab = "all" | "judgments" | "publication" | "intake" | "feedback" | "maintenance"
type JudgmentOutcomeFilter = "all" | "finding" | "aligned" | "none"

const ACTIVITY_TABS: Array<{ id: ActivityTab; label: string }> = [
  { id: "all", label: "All activity" },
  { id: "judgments", label: "Judgments" },
  { id: "publication", label: "Publications" },
  { id: "intake", label: "Data sync" },
  { id: "feedback", label: "Resolutions" },
  { id: "maintenance", label: "Maintenance" },
]

const JUDGMENT_OUTCOME_FILTERS: Array<{ id: JudgmentOutcomeFilter; label: string }> = [
  { id: "all", label: "All outcomes" },
  { id: "finding", label: "Findings" },
  { id: "aligned", label: "Aligned" },
  { id: "none", label: "No finding" },
]

const ACTIVITY_TYPE_META: Record<ActivityType, { label: string; icon: LucideIcon; iconSurface: string }> = {
  investigation: {
    label: "Investigation",
    icon: GitCompare,
    iconSurface: "bg-[color-mix(in_srgb,var(--purple)_12%,transparent)] text-purple",
  },
  publication: {
    label: "Publication",
    icon: BellRing,
    iconSurface: "bg-[color-mix(in_srgb,var(--difference)_12%,transparent)] text-difference",
  },
  intake: {
    label: "Data sync",
    icon: Database,
    iconSurface: "bg-[color-mix(in_srgb,var(--observed)_12%,transparent)] text-observed",
  },
  feedback: {
    label: "Resolution",
    icon: BookmarkCheck,
    iconSurface: "bg-[color-mix(in_srgb,var(--asserted)_12%,transparent)] text-asserted",
  },
  maintenance: {
    label: "Maintenance",
    icon: Layers,
    iconSurface: "bg-[color-mix(in_srgb,var(--inferred)_12%,transparent)] text-inferred",
  },
}

type OutcomeStyle = {
  label: string
  icon: LucideIcon
  className: string
}

function getActivityOutcomeStyle(outcome: string): OutcomeStyle {
  switch (outcome) {
    case "aligned":
      return { label: "Aligned", icon: CircleCheck, className: "bg-match-soft text-green" }
    case "finding":
      return { label: "Finding", icon: BellRing, className: "bg-difference-soft text-difference" }
    case "unresolved":
      return { label: "Unresolved", icon: AlertTriangle, className: "bg-difference-soft text-warning" }
    case "none":
      return { label: "No finding", icon: Info, className: "bg-inset text-secondary-text" }
    case "published":
      return { label: "Published", icon: LayoutList, className: "bg-accent text-purple" }
    case "admitted":
      return { label: "Admitted", icon: CircleCheck, className: "bg-match-soft text-green" }
    case "pending":
      return { label: "Processing", icon: Clock3, className: "bg-accent text-purple" }
    case "empty":
      return { label: "No new belief", icon: Info, className: "bg-inset text-secondary-text" }
    case "failed":
      return { label: "Failed", icon: AlertCircle, className: "bg-conflict-soft text-conflict" }
    case "retired":
      return { label: "Retired", icon: Archive, className: "bg-inset text-retired" }
    case "consolidated":
      return {
        label: "Consolidated",
        icon: Layers,
        className: "bg-[color-mix(in_srgb,var(--inferred)_12%,transparent)] text-inferred",
      }
    case "inferred":
      return {
        label: "Inferred",
        icon: GitCompare,
        className: "bg-[color-mix(in_srgb,var(--inferred)_12%,transparent)] text-inferred",
      }
    case "checked":
      return { label: "Checked", icon: CircleCheck, className: "bg-match-soft text-green" }
    default:
      return { label: outcome, icon: Info, className: "bg-inset text-secondary-text" }
  }
}

function getJudgmentPrimaryOutcome(summary: JudgmentSummary): OutcomeStyle & { tone: "finding" | "aligned" | "unresolved" | "none" } {
  if (summary.ticketIds.length > 0) {
    const count = summary.ticketIds.length
    return {
      tone: "finding",
      label: count === 1 ? "1 finding" : `${count} findings`,
      icon: BellRing,
      className: "bg-difference-soft text-difference",
    }
  }
  if (summary.aligned > 0) {
    return {
      tone: "aligned",
      label: "Aligned",
      icon: CircleCheck,
      className: "bg-match-soft text-green",
    }
  }
  if (summary.unresolved > 0) {
    return {
      tone: "unresolved",
      label: "Unresolved",
      icon: AlertTriangle,
      className: "bg-difference-soft text-warning",
    }
  }
  return {
    tone: "none",
    label: "No finding",
    icon: Info,
    className: "bg-inset text-secondary-text",
  }
}

function OutcomePill({ style }: { style: OutcomeStyle }) {
  const Icon = style.icon
  return (
    <span className={cn("inline-flex flex-none items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold", style.className)}>
      <Icon aria-hidden="true" className="size-3 flex-none" strokeWidth={1.9} />
      <span>{style.label}</span>
    </span>
  )
}

function JudgmentCard({
  summary,
  onInspectAnalysis,
  onOpenFinding,
}: {
  summary: JudgmentSummary
  onInspectAnalysis: (operationId: string, ticketId?: string) => void
  onOpenFinding: (ticketId: string) => void
}) {
  const outcome = getJudgmentPrimaryOutcome(summary)

  return (
    <article
      className={cn(
        "flex flex-col gap-3 rounded-[10px] border bg-card p-4 transition-colors",
        outcome.tone === "aligned"
          ? "border-[color-mix(in_srgb,var(--green)_28%,var(--hairline))] bg-[color-mix(in_srgb,var(--compare-match)_45%,var(--card))]"
          : outcome.tone === "unresolved"
            ? "border-[color-mix(in_srgb,var(--warning)_32%,var(--hairline))]"
            : "border-hairline",
      )}
    >
      {/* Top status & identity bar */}
      <div className="flex flex-wrap items-center gap-2">
        <OutcomePill style={outcome} />
        {summary.aligned > 0 && outcome.tone !== "aligned" && (
          <OutcomePill style={{ label: `${summary.aligned} aligned`, icon: CircleCheck, className: "bg-match-soft text-green" }} />
        )}
        {summary.unresolved > 0 && outcome.tone !== "unresolved" && (
          <OutcomePill style={{ label: `${summary.unresolved} unresolved`, icon: AlertTriangle, className: "bg-difference-soft text-warning" }} />
        )}
        {summary.inferences > 0 && (
          <span className="inline-flex items-center gap-1 rounded-full bg-[color-mix(in_srgb,var(--inferred)_12%,transparent)] px-2 py-0.5 text-[11px] font-medium text-inferred">
            {summary.inferences} {summary.inferences === 1 ? "inference" : "inferences"}
          </span>
        )}
        <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
          <span className="font-mono text-[11px]">{summary.displayId}</span>
          <span aria-hidden="true" className="opacity-55">
            ·
          </span>
          <RelativeTime value={summary.recordedAt} compact />
        </span>
      </div>

      {/* Headline */}
      <div className="space-y-1">
        <button
          type="button"
          onClick={() => onInspectAnalysis(summary.operationId, summary.ticketIds[0])}
          className="cursor-pointer text-left text-[0.9375rem] leading-snug font-semibold tracking-[-0.01em] text-foreground transition-colors hover:text-purple focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
        >
          {summary.headline ?? `Analysis ${summary.displayId}`}
        </button>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <ActorLabel actor={summary.actor} size="xs" />
          <span aria-hidden="true" className="opacity-55">
            ·
          </span>
          <span className="tabular-nums">
            {summary.seeds} {summary.seeds === 1 ? "seed checked" : "seeds checked"}
          </span>
          {outcome.tone === "none" && (
            <>
              <span aria-hidden="true" className="opacity-55">
                ·
              </span>
              <span>No finding published and no explicit rule alignment recorded</span>
            </>
          )}
        </div>
      </div>

      {/* Actions */}
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <Button size="sm" variant="outline" onClick={() => onInspectAnalysis(summary.operationId, summary.ticketIds[0])}>
          <Clock3 aria-hidden="true" className="size-3.5" />
          <span>Inspect analysis</span>
        </Button>
        {summary.ticketIds.map(ticketId => (
          <Button key={ticketId} size="sm" variant="ghost" onClick={() => onOpenFinding(ticketId)}>
            <span className="font-mono text-xs">{displayId("F", ticketId)}</span>
            <ArrowRight aria-hidden="true" className="size-3.5" />
          </Button>
        ))}
      </div>
    </article>
  )
}

function ActivityRow({
  event,
  onInspectAnalysis,
  onInspectBelief,
  onOpenFinding,
  onOpenSources,
}: {
  event: ActivityEvent
  onInspectAnalysis: (operationId: string, ticketId?: string) => void
  onInspectBelief: (ref: ActivityEvent["beliefs"][number]) => void
  onOpenFinding: (ticketId: string) => void
  onOpenSources: (tab?: "github" | "documents") => void
}) {
  const typeMeta = ACTIVITY_TYPE_META[event.type]
  const TypeIcon = typeMeta.icon
  const outcomeStyle = getActivityOutcomeStyle(event.outcome)

  const intakeTab = event.intake && "document" in event.intake ? "documents" : "github"

  const handlePrimaryOpen = () => {
    if (event.ticketIds.length > 0) {
      onOpenFinding(event.ticketIds[0]!)
    } else if (event.judgmentId) {
      onInspectAnalysis(event.judgmentId)
    } else if (event.beliefs.length > 0) {
      onInspectBelief(event.beliefs[0]!)
    } else if (event.intake) {
      onOpenSources(intakeTab)
    }
  }

  const hasPrimaryTarget = Boolean(event.ticketIds.length > 0 || event.judgmentId || event.beliefs.length > 0 || event.intake)

  return (
    <div className="group flex items-start gap-3 rounded-[10px] border border-hairline-subtle bg-card px-4 py-3.5 transition-colors hover:border-hairline hover:bg-[color-mix(in_srgb,var(--inset)_55%,var(--card))]">
      <span className={cn("mt-0.5 inline-flex size-8 flex-none items-center justify-center rounded-[8px]", typeMeta.iconSurface)}>
        <TypeIcon aria-hidden="true" className="size-4" strokeWidth={1.8} />
      </span>

      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-semibold text-secondary-text">{typeMeta.label}</span>
          <OutcomePill style={outcomeStyle} />
          <span aria-hidden="true" className="text-muted-foreground opacity-55">
            ·
          </span>
          <ActorLabel actor={event.actor} size="xs" />
          <span className="ml-auto flex-none text-muted-foreground tabular-nums">
            <RelativeTime value={event.at} compact />
          </span>
        </div>

        {hasPrimaryTarget ? (
          <button
            type="button"
            onClick={handlePrimaryOpen}
            className="block w-full cursor-pointer text-left text-sm leading-snug font-medium text-foreground transition-colors hover:text-purple focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
          >
            {event.headline}
          </button>
        ) : (
          <p className="text-sm leading-snug font-medium text-foreground">{event.headline}</p>
        )}

        {/* Linked references */}
        {(event.judgmentId || event.ticketIds.length > 0 || event.beliefs.length > 0 || event.intake) && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {event.judgmentId && (
              <button
                type="button"
                onClick={() => onInspectAnalysis(event.judgmentId!, event.ticketIds[0])}
                className="inline-flex cursor-pointer items-center gap-1 rounded-[5px] border border-hairline bg-background px-2 py-0.5 text-xs font-medium text-secondary-text transition-colors hover:border-hairline-strong hover:text-foreground"
              >
                <Clock3 aria-hidden="true" className="size-3 text-icon" />
                <span>Analysis</span>
                <span className="font-mono text-[11px] text-muted-foreground">{displayId("J", event.judgmentId)}</span>
              </button>
            )}
            {event.ticketIds.map(ticketId => (
              <button
                key={ticketId}
                type="button"
                onClick={() => onOpenFinding(ticketId)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-[5px] border border-hairline bg-background px-2 py-0.5 font-mono text-[11px] font-medium text-purple transition-colors hover:border-hairline-strong hover:bg-accent"
              >
                <span>{displayId("F", ticketId)}</span>
                <ArrowRight aria-hidden="true" className="size-3" />
              </button>
            ))}
            {event.beliefs.map(ref => (
              <button
                key={beliefKey(ref)}
                type="button"
                onClick={() => onInspectBelief(ref)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-[5px] border border-hairline bg-background px-2 py-0.5 font-mono text-[11px] font-medium text-secondary-text transition-colors hover:border-hairline-strong hover:text-foreground"
              >
                <span>{displayId("B", ref.belief_id)}</span>
              </button>
            ))}
            {event.intake && (
              <button
                type="button"
                onClick={() => onOpenSources(intakeTab)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-[5px] border border-hairline bg-background px-2 py-0.5 text-xs font-medium text-secondary-text transition-colors hover:border-hairline-strong hover:text-foreground"
              >
                {"repository" in event.intake ? (
                  <>
                    <GitPullRequest aria-hidden="true" className="size-3 text-observed" />
                    <span className="font-mono text-[11px]">
                      {event.intake.repository}#{event.intake.number}
                    </span>
                  </>
                ) : (
                  <>
                    <FileText aria-hidden="true" className="size-3 text-asserted" />
                    <span>
                      {event.intake.document} v{event.intake.version}
                    </span>
                  </>
                )}
              </button>
            )}
          </div>
        )}
      </div>

      {hasPrimaryTarget && (
        <button
          type="button"
          aria-label="Open event details"
          onClick={handlePrimaryOpen}
          className="mt-1 inline-flex size-7 flex-none cursor-pointer items-center justify-center rounded-[var(--radius)] text-icon transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
        >
          <ChevronRight aria-hidden="true" className="size-4" />
        </button>
      )}
    </div>
  )
}

export function ActivityWorkspace({ activeTab = "all" }: { activeTab?: ActivityTab }) {
  const navigate = useNavigate()
  const { menuButton } = useShell()
  const pushInspect = useUiStore(state => state.pushInspect)
  const [outcomeFilter, setOutcomeFilter] = useState<JudgmentOutcomeFilter>("all")

  const activityTypeParam: ActivityType | undefined =
    activeTab === "publication"
      ? ActivityType.Publication
      : activeTab === "intake"
        ? ActivityType.Intake
        : activeTab === "feedback"
          ? ActivityType.Feedback
          : activeTab === "maintenance"
            ? ActivityType.Maintenance
            : undefined

  // Always keep activity counts loaded so all tab counters stay accurate
  const activityQuery = usePagedApiQuery("listActivity", { query: { type: activityTypeParam, limit: 30 } }, { keepPrevious: true })

  const judgmentsQuery = usePagedApiQuery(
    "listJudgments",
    { query: { outcome: outcomeFilter === "all" ? undefined : outcomeFilter, limit: 30 } },
    { enabled: activeTab === "judgments", keepPrevious: true },
  )

  const counts = activityQuery.first?.counts
  const totalActivityCount = useMemo(() => {
    if (!counts) return undefined
    return counts.investigation + counts.publication + counts.intake + counts.feedback + counts.maintenance
  }, [counts])

  const countForTab = (tabId: ActivityTab): number | undefined => {
    if (!counts) return undefined
    switch (tabId) {
      case "all":
        return totalActivityCount
      case "judgments":
        return counts.investigation
      case "publication":
        return counts.publication
      case "intake":
        return counts.intake
      case "feedback":
        return counts.feedback
      case "maintenance":
        return counts.maintenance
    }
  }

  const setTab = (next: ActivityTab) => {
    void navigate({ to: "/activity", search: next === "all" ? {} : { tab: next } })
  }

  const handleInspectAnalysis = (operationId: string, ticketId?: string) => {
    pushInspect({ type: "analysis", operationId, ticketId })
  }

  const handleInspectBelief = (ref: ActivityEvent["beliefs"][number]) => {
    pushInspect({ type: "belief", ref })
  }

  const handleOpenFinding = (ticketId: string) => {
    void navigate({ to: "/findings", search: { ticket: ticketId } })
  }

  const handleOpenSources = (tab?: "github" | "documents") => {
    void navigate({ to: "/sources", search: tab === "documents" ? { tab: "documents" } : {} })
  }

  const isJudgments = activeTab === "judgments"
  const activeQuery = isJudgments ? judgmentsQuery : activityQuery
  const activityItems = activityQuery.items ?? []
  const judgmentItems = judgmentsQuery.items ?? []

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {/* Header bar */}
      <header className="flex h-[var(--bar)] flex-none items-center gap-2 border-b border-hairline-subtle px-5">
        {menuButton}
        <h1 className="text-[0.9375rem] font-semibold tracking-[-0.015em] text-foreground">Activity</h1>
        {totalActivityCount !== undefined && (
          <span className="rounded-full bg-inset px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">{totalActivityCount}</span>
        )}
      </header>

      {/* Subbar tabs */}
      <div className="flex flex-none flex-wrap items-center gap-2 border-b border-hairline-subtle px-5">
        <div role="tablist" aria-label="Filter activity by category" className="-mb-px flex items-center gap-1 overflow-x-auto">
          {ACTIVITY_TABS.map(tab => {
            const selected = activeTab === tab.id
            const count = countForTab(tab.id)
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setTab(tab.id)}
                className={cn(
                  "inline-flex flex-none cursor-pointer items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-[0.8125rem] font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)]",
                  selected ? "border-purple font-semibold text-purple" : "border-transparent text-secondary-text hover:text-foreground",
                )}
              >
                <span>{tab.label}</span>
                {count !== undefined && (
                  <span
                    className={cn("rounded-full px-1.5 py-0.2 text-[11px] tabular-nums", selected ? "bg-accent text-purple" : "bg-inset text-muted-foreground")}
                  >
                    {count}
                  </span>
                )}
              </button>
            )
          })}
        </div>

        {/* Outcome filter pills when viewing Judgments */}
        {isJudgments && (
          <div className="ml-auto flex items-center gap-1 py-1.5" role="group" aria-label="Filter judgments by outcome">
            {JUDGMENT_OUTCOME_FILTERS.map(filter => {
              const active = outcomeFilter === filter.id
              return (
                <button
                  key={filter.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setOutcomeFilter(filter.id)}
                  className={cn(
                    "cursor-pointer rounded-full px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
                    active ? "bg-accent text-purple" : "text-secondary-text hover:bg-hover hover:text-foreground",
                  )}
                >
                  {filter.label}
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* Main scroll body */}
      <div className="bl-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-3 px-6 py-6">
          {activeQuery.error && <ApiErrorBanner error={activeQuery.error} onRetry={() => void activeQuery.refetch()} />}

          {activeQuery.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              <span>{isJudgments ? "Loading judgments..." : "Loading activity..."}</span>
            </div>
          ) : isJudgments ? (
            judgmentItems.length > 0 ? (
              <>
                <div className="flex flex-col gap-3">
                  {judgmentItems.map(summary => (
                    <JudgmentCard key={summary.operationId} summary={summary} onInspectAnalysis={handleInspectAnalysis} onOpenFinding={handleOpenFinding} />
                  ))}
                </div>
                {judgmentsQuery.hasNextPage && (
                  <div className="flex justify-center pt-2">
                    <Button variant="outline" size="sm" disabled={judgmentsQuery.isFetchingNextPage} onClick={() => void judgmentsQuery.fetchNextPage()}>
                      {judgmentsQuery.isFetchingNextPage ? "Loading more..." : "Load more judgments"}
                    </Button>
                  </div>
                )}
              </>
            ) : (
              <EmptyState
                icon={Activity}
                title={outcomeFilter === "all" ? "No recorded judgments yet" : "No judgments match this outcome"}
                description={
                  outcomeFilter === "all"
                    ? "Connect a repository or upload a document to trigger investigations."
                    : "Try switching the outcome filter to see all recorded judgments."
                }
              >
                {outcomeFilter !== "all" ? (
                  <Button variant="outline" size="sm" onClick={() => setOutcomeFilter("all")}>
                    Show all outcomes
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" onClick={() => handleOpenSources()}>
                    Go to Data sources
                  </Button>
                )}
              </EmptyState>
            )
          ) : activityItems.length > 0 ? (
            <>
              <div className="flex flex-col gap-2.5">
                {activityItems.map(event => (
                  <ActivityRow
                    key={event.id}
                    event={event}
                    onInspectAnalysis={handleInspectAnalysis}
                    onInspectBelief={handleInspectBelief}
                    onOpenFinding={handleOpenFinding}
                    onOpenSources={handleOpenSources}
                  />
                ))}
              </div>
              {activityQuery.hasNextPage && (
                <div className="flex justify-center pt-2">
                  <Button variant="outline" size="sm" disabled={activityQuery.isFetchingNextPage} onClick={() => void activityQuery.fetchNextPage()}>
                    {activityQuery.isFetchingNextPage ? "Loading more..." : "Load more activity"}
                  </Button>
                </div>
              )}
            </>
          ) : (
            <EmptyState
              icon={History}
              title="No activity in this category yet"
              description="Workspace events appear here as sources are synced, investigations run, and findings are resolved."
            >
              {activeTab !== "all" ? (
                <Button variant="outline" size="sm" onClick={() => setTab("all")}>
                  View all activity
                </Button>
              ) : (
                <Button variant="outline" size="sm" onClick={() => handleOpenSources()}>
                  Go to Data sources
                </Button>
              )}
            </EmptyState>
          )}
        </div>
      </div>
    </div>
  )
}

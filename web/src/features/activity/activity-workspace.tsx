import { beliefKey } from "@beliefloop/contracts"
import { type ActivityEvent, ActivityType, displayId, type JudgmentSummary } from "@beliefloop/contracts/http"
import { useNavigate } from "@tanstack/react-router"
import {
  Activity,
  ArrowRight,
  BellRing,
  BookmarkCheck,
  ChevronRight,
  Clock3,
  Database,
  FileText,
  GitCompare,
  GitPullRequest,
  History,
  Info,
  Layers,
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
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip } from "@/components/ui/tooltip"
import { groupActivityByDay } from "@/features/activity/activity-utils"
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

const ACTIVITY_TYPE_META: Record<ActivityType, { label: string; icon: LucideIcon; iconClass: string }> = {
  investigation: { label: "Investigation", icon: GitCompare, iconClass: "text-purple" },
  publication: { label: "Publication", icon: BellRing, iconClass: "text-difference" },
  intake: { label: "Data sync", icon: Database, iconClass: "text-observed" },
  feedback: { label: "Resolution", icon: BookmarkCheck, iconClass: "text-asserted" },
  maintenance: { label: "Maintenance", icon: Layers, iconClass: "text-inferred" },
}

type StatusDotStyle = {
  label: string
  textClass: string
  dotClass: string
}

function getActivityOutcomeDot(outcome: string): StatusDotStyle {
  switch (outcome) {
    case "aligned":
      return { label: "Aligned", textClass: "text-green font-medium", dotClass: "bg-green" }
    case "finding":
      return { label: "Finding", textClass: "text-difference font-medium", dotClass: "bg-difference" }
    case "unresolved":
      return { label: "Unresolved", textClass: "text-warning font-medium", dotClass: "bg-warning" }
    case "none":
      return { label: "No finding", textClass: "text-muted-foreground", dotClass: "bg-muted-foreground/50" }
    case "published":
      return { label: "Published", textClass: "text-purple font-medium", dotClass: "bg-purple" }
    case "admitted":
      return { label: "Recorded", textClass: "text-secondary-text", dotClass: "bg-green" }
    case "pending":
      return { label: "Processing", textClass: "text-purple font-medium", dotClass: "bg-purple" }
    case "empty":
      return { label: "No new belief", textClass: "text-muted-foreground", dotClass: "bg-muted-foreground/50" }
    case "failed":
      return { label: "Failed", textClass: "text-destructive font-medium", dotClass: "bg-destructive" }
    case "retired":
      return { label: "Retired", textClass: "text-muted-foreground", dotClass: "bg-retired" }
    case "consolidated":
      return { label: "Consolidated", textClass: "text-inferred font-medium", dotClass: "bg-inferred" }
    case "inferred":
      return { label: "Inferred", textClass: "text-inferred font-medium", dotClass: "bg-inferred" }
    case "checked":
      return { label: "Checked", textClass: "text-secondary-text", dotClass: "bg-green" }
    default:
      return { label: outcome, textClass: "text-secondary-text", dotClass: "bg-muted-foreground/50" }
  }
}

function getJudgmentOutcome(summary: JudgmentSummary): StatusDotStyle & { detail?: string } {
  if (summary.ticketIds.length > 0) {
    const count = summary.ticketIds.length
    const extras: string[] = []
    if (summary.unresolved > 0) extras.push(`${summary.unresolved} unresolved`)
    if (summary.aligned > 0) extras.push(`${summary.aligned} aligned`)
    return {
      label: count === 1 ? "1 finding" : `${count} findings`,
      textClass: "text-difference font-medium",
      dotClass: "bg-difference",
      detail: extras.length > 0 ? `Also recorded: ${extras.join(" · ")}` : undefined,
    }
  }
  if (summary.aligned > 0) {
    return {
      label: "Aligned",
      textClass: "text-green font-medium",
      dotClass: "bg-green",
      detail: summary.unresolved > 0 ? `${summary.unresolved} item(s) remained unresolved` : undefined,
    }
  }
  if (summary.unresolved > 0) {
    return {
      label: "Unresolved",
      textClass: "text-warning font-medium",
      dotClass: "bg-warning",
      detail: `${summary.unresolved} item(s) could not be resolved with available evidence`,
    }
  }
  return {
    label: "No finding",
    textClass: "text-muted-foreground",
    dotClass: "bg-muted-foreground/50",
    detail: "No finding published and no explicit rule alignment recorded.",
  }
}

function AnalysisTitleCell({ title, displayCode, onInspect }: { title: string; displayCode: string; onInspect: () => void }) {
  return (
    <button
      type="button"
      onClick={onInspect}
      className="flex w-full min-w-0 cursor-pointer items-center gap-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
    >
      <span title={title} className="min-w-0 flex-1 truncate text-sm font-medium text-foreground group-hover:text-purple">
        {title}
      </span>
      <span className="flex-none font-mono text-[11px] text-muted-foreground">{displayCode}</span>
    </button>
  )
}

function JudgmentTableRow({
  summary,
  onInspectAnalysis,
  onOpenFinding,
}: {
  summary: JudgmentSummary
  onInspectAnalysis: (operationId: string, ticketId?: string) => void
  onOpenFinding: (ticketId: string) => void
}) {
  const outcome = getJudgmentOutcome(summary)
  const title = summary.headline ?? `Analysis ${summary.displayId}`
  const extraScope: string[] = [`${summary.seeds} ${summary.seeds === 1 ? "item" : "items"} checked`]
  if (summary.aligned > 0) extraScope.push(`${summary.aligned} aligned`)
  if (summary.inferences > 0) extraScope.push(`${summary.inferences} ${summary.inferences === 1 ? "inference" : "inferences"}`)
  if (summary.unresolved > 0) extraScope.push(`${summary.unresolved} unresolved`)
  const hasScopeTooltip = extraScope.length > 1

  return (
    <tr className="group border-b border-hairline-subtle transition-colors last:border-b-0 hover:bg-hover/55">
      {/* Analysis headline + display ID */}
      <td className="py-2.5 pr-3 pl-4 align-middle">
        <AnalysisTitleCell title={title} displayCode={summary.displayId} onInspect={() => onInspectAnalysis(summary.operationId, summary.ticketIds[0])} />
      </td>

      {/* Outcome */}
      <td className="whitespace-nowrap px-2.5 py-2.5 align-middle">
        <span className={cn("flex w-full min-w-0 items-center gap-1.5 text-xs", outcome.textClass)}>
          <span aria-hidden="true" className={cn("size-1.5 flex-none rounded-full", outcome.dotClass)} />
          <span className="truncate">{outcome.label}</span>
          {outcome.detail && (
            <Tooltip
              delayDuration={120}
              content={outcome.detail}
              className="max-w-[260px] whitespace-normal border border-hairline bg-card px-3 py-2 leading-relaxed text-foreground"
            >
              <button
                type="button"
                aria-label={`Outcome details for ${summary.displayId}`}
                className="inline-flex flex-none cursor-help items-center justify-center rounded-full p-0.5 text-current opacity-75 transition-opacity hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
              >
                <Info aria-hidden="true" className="size-3.5" />
              </button>
            </Tooltip>
          )}
        </span>
      </td>

      {/* Actor */}
      <td className="whitespace-nowrap px-2.5 py-2.5 align-middle">
        <div className="min-w-0 overflow-hidden">
          <ActorLabel actor={summary.actor} size="xs" />
        </div>
      </td>

      {/* Checked scope */}
      <td className="whitespace-nowrap px-2.5 py-2.5 align-middle text-xs text-secondary-text tabular-nums">
        <span className="inline-flex items-center gap-1">
          <span>
            {summary.seeds} {summary.seeds === 1 ? "item" : "items"}
          </span>
          {hasScopeTooltip && (
            <Tooltip
              delayDuration={120}
              content={extraScope.join(" · ")}
              className="max-w-[260px] whitespace-normal border border-hairline bg-card px-3 py-2 leading-relaxed text-foreground"
            >
              <button
                type="button"
                aria-label={`Scope breakdown for ${summary.displayId}`}
                className="inline-flex flex-none cursor-help items-center justify-center rounded-full p-0.5 text-muted-foreground opacity-80 transition-opacity hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
              >
                <Info aria-hidden="true" className="size-3.5" />
              </button>
            </Tooltip>
          )}
        </span>
      </td>

      {/* Findings */}
      <td className="whitespace-nowrap px-2.5 py-2.5 align-middle text-xs">
        {summary.ticketIds.length > 0 ? (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onOpenFinding(summary.ticketIds[0]!)}
              className="inline-flex cursor-pointer items-center gap-0.5 font-mono text-[11px] font-medium text-purple underline-offset-2 hover:underline"
            >
              <span>{displayId("F", summary.ticketIds[0]!)}</span>
              <ArrowRight aria-hidden="true" className="size-3" />
            </button>
            {summary.ticketIds.length > 1 && <span className="text-[11px] text-muted-foreground tabular-nums">+{summary.ticketIds.length - 1}</span>}
          </div>
        ) : (
          <span className="text-muted-foreground/60">—</span>
        )}
      </td>

      {/* Recorded */}
      <td className="whitespace-nowrap py-2.5 pr-4 pl-2.5 text-right align-middle text-xs text-muted-foreground tabular-nums">
        <RelativeTime value={summary.recordedAt} compact />
      </td>
    </tr>
  )
}

function ActivityFeedRow({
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
  const outcomeDot = getActivityOutcomeDot(event.outcome)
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
  const hasLinks = Boolean(event.judgmentId || event.ticketIds.length > 0 || event.beliefs.length > 0 || event.intake)

  return (
    <div className="group flex items-start gap-3 px-4 py-3 transition-colors hover:bg-hover/55">
      <TypeIcon aria-hidden="true" className={cn("mt-0.5 size-4 flex-none", typeMeta.iconClass)} strokeWidth={1.85} />

      <div className="min-w-0 flex-1 space-y-1">
        {/* Line 1: Headline + timestamp */}
        <div className="flex items-start gap-3">
          {hasPrimaryTarget ? (
            <button
              type="button"
              onClick={handlePrimaryOpen}
              className="min-w-0 flex-1 cursor-pointer text-left text-sm leading-snug font-medium text-foreground transition-colors hover:text-purple focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
            >
              {event.headline}
            </button>
          ) : (
            <p className="min-w-0 flex-1 text-sm leading-snug font-medium text-foreground">{event.headline}</p>
          )}

          <div className="flex flex-none items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
            <RelativeTime value={event.at} compact />
            {hasPrimaryTarget && (
              <button
                type="button"
                aria-label="Open event details"
                onClick={handlePrimaryOpen}
                className="inline-flex size-5 cursor-pointer items-center justify-center rounded text-icon opacity-0 transition-opacity group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
              >
                <ChevronRight aria-hidden="true" className="size-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Line 2: Category, outcome dot, actor, and inline record links */}
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
          <span className="font-medium text-secondary-text">{typeMeta.label}</span>
          <span className={cn("inline-flex items-center gap-1.5", outcomeDot.textClass)}>
            <span aria-hidden="true" className={cn("size-1.5 rounded-full", outcomeDot.dotClass)} />
            <span>{outcomeDot.label}</span>
          </span>
          <span aria-hidden="true" className="opacity-55">
            ·
          </span>
          <ActorLabel actor={event.actor} size="xs" />

          {hasLinks && (
            <>
              <span aria-hidden="true" className="opacity-55">
                ·
              </span>
              {event.judgmentId && (
                <button
                  type="button"
                  onClick={() => onInspectAnalysis(event.judgmentId!, event.ticketIds[0])}
                  className="inline-flex cursor-pointer items-center gap-1 text-secondary-text underline-offset-2 hover:text-purple hover:underline"
                >
                  <Clock3 aria-hidden="true" className="size-3 text-icon" />
                  <span className="font-mono text-[11px]">{displayId("J", event.judgmentId)}</span>
                </button>
              )}
              {event.ticketIds.map(ticketId => (
                <button
                  key={ticketId}
                  type="button"
                  onClick={() => onOpenFinding(ticketId)}
                  className="inline-flex cursor-pointer items-center gap-0.5 font-mono text-[11px] font-medium text-purple underline-offset-2 hover:underline"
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
                  className="inline-flex cursor-pointer items-center font-mono text-[11px] text-secondary-text underline-offset-2 hover:text-purple hover:underline"
                >
                  {displayId("B", ref.belief_id)}
                </button>
              ))}
              {event.intake && (
                <button
                  type="button"
                  onClick={() => onOpenSources(intakeTab)}
                  className="inline-flex cursor-pointer items-center gap-1 text-secondary-text underline-offset-2 hover:text-purple hover:underline"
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
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export function ActivityWorkspace({ activeTab = "all" }: { activeTab?: ActivityTab }) {
  const navigate = useNavigate()
  const { menuButton, statusIndicator } = useShell()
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
    if (next === "all") {
      void navigate({ to: "/activity" })
    } else {
      void navigate({ to: "/activity/$tab", params: { tab: next } })
    }
  }

  const handleInspectAnalysis = (operationId: string, ticketId?: string) => {
    pushInspect({ type: "analysis", operationId, ticketId })
  }

  const handleInspectBelief = (ref: ActivityEvent["beliefs"][number]) => {
    pushInspect({ type: "belief", ref })
  }

  const handleOpenFinding = (ticketId: string) => {
    void navigate({ to: "/findings/$ticketId", params: { ticketId } })
  }

  const handleOpenSources = (tab?: "github" | "documents") => {
    void navigate({ to: "/sources/$tab", params: { tab: tab ?? "github" } })
  }

  const isJudgments = activeTab === "judgments"
  const activeQuery = isJudgments ? judgmentsQuery : activityQuery
  const activityItems = useMemo(() => activityQuery.items ?? [], [activityQuery.items])
  const judgmentItems = judgmentsQuery.items ?? []
  const dayGroups = useMemo(() => groupActivityByDay(activityItems), [activityItems])

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {/* Header bar */}
      <header className="flex h-[var(--bar)] flex-none items-center gap-2 border-b border-hairline-subtle px-5">
        {menuButton}
        <h1 className="text-[0.9375rem] font-semibold tracking-[-0.015em] text-foreground">Activity</h1>
        {totalActivityCount !== undefined && <span className="text-xs text-muted-foreground tabular-nums">{totalActivityCount}</span>}
        <div className="ml-auto flex items-center">{statusIndicator}</div>
      </header>

      {/* Subbar tabs */}
      <div className="flex flex-none flex-wrap items-center gap-2 border-b border-hairline-subtle px-5">
        <Tabs value={activeTab} onValueChange={next => setTab(next as ActivityTab)}>
          <TabsList aria-label="Filter activity by category">
            {ACTIVITY_TABS.map(tab => {
              const selected = activeTab === tab.id
              const count = countForTab(tab.id)
              return (
                <TabsTrigger key={tab.id} value={tab.id}>
                  <span>{tab.label}</span>
                  {count !== undefined && (
                    <span className={cn("text-xs font-normal tabular-nums", selected ? "text-purple/80" : "text-muted-foreground")}>{count}</span>
                  )}
                </TabsTrigger>
              )
            })}
          </TabsList>
        </Tabs>
      </div>

      {/* Main scroll body */}
      <div className="bl-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-6 py-6">
          {isJudgments && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">Recorded Investigator and Skeptic analyses. Select a row to inspect its trace and evidence.</p>
              <ToggleGroup
                type="single"
                value={outcomeFilter}
                onValueChange={next => {
                  if (next) setOutcomeFilter(next as JudgmentOutcomeFilter)
                }}
                aria-label="Filter judgments by outcome"
                className="inline-flex items-center gap-0.5 rounded-[7px] bg-inset p-0.5"
              >
                {JUDGMENT_OUTCOME_FILTERS.map(item => (
                  <ToggleGroupItem
                    key={item.id}
                    value={item.id}
                    className="cursor-pointer rounded-[5px] px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-xs"
                  >
                    {item.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
          )}

          {activeQuery.error && <ApiErrorBanner error={activeQuery.error} onRetry={() => void activeQuery.refetch()} />}

          {activeQuery.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              <span>{isJudgments ? "Loading judgments..." : "Loading activity..."}</span>
            </div>
          ) : isJudgments ? (
            judgmentItems.length > 0 ? (
              <>
                <div className="overflow-hidden rounded-[10px] border border-hairline bg-card">
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[680px] table-fixed border-collapse text-left">
                      <colgroup>
                        <col />
                        <col className="w-[122px]" />
                        <col className="w-[142px]" />
                        <col className="w-[100px]" />
                        <col className="w-[96px]" />
                        <col className="w-[80px]" />
                      </colgroup>
                      <thead>
                        <tr className="border-b border-hairline-subtle bg-inset/70 text-[11px] font-semibold tracking-[0.02em] text-muted-foreground uppercase">
                          <th scope="col" className="py-2 pr-3 pl-4 whitespace-nowrap">
                            Analysis
                          </th>
                          <th scope="col" className="px-2.5 py-2 whitespace-nowrap">
                            Outcome
                          </th>
                          <th scope="col" className="px-2.5 py-2 whitespace-nowrap">
                            Actor
                          </th>
                          <th scope="col" className="px-2.5 py-2 whitespace-nowrap">
                            Checked
                          </th>
                          <th scope="col" className="px-2.5 py-2 whitespace-nowrap">
                            Findings
                          </th>
                          <th scope="col" className="py-2 pr-4 pl-2.5 text-right whitespace-nowrap">
                            Recorded
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {judgmentItems.map(summary => (
                          <JudgmentTableRow
                            key={summary.operationId}
                            summary={summary}
                            onInspectAnalysis={handleInspectAnalysis}
                            onOpenFinding={handleOpenFinding}
                          />
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {judgmentsQuery.hasNextPage && (
                  <div className="flex justify-center pt-1">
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
          ) : dayGroups.length > 0 ? (
            <>
              <div className="flex flex-col gap-5">
                {dayGroups.map(group => (
                  <section key={group.key} className="space-y-2">
                    <h2 className="px-1 text-[11px] font-semibold tracking-[0.02em] text-muted-foreground uppercase">{group.label}</h2>
                    <div className="divide-y divide-hairline-subtle overflow-hidden rounded-[10px] border border-hairline bg-card">
                      {group.events.map(event => (
                        <ActivityFeedRow
                          key={event.id}
                          event={event}
                          onInspectAnalysis={handleInspectAnalysis}
                          onInspectBelief={handleInspectBelief}
                          onOpenFinding={handleOpenFinding}
                          onOpenSources={handleOpenSources}
                        />
                      ))}
                    </div>
                  </section>
                ))}
              </div>
              {activityQuery.hasNextPage && (
                <div className="flex justify-center pt-1">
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

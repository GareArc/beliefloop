import { type ActionBy, OperationalState, Permission, type SystemStatus } from "@contracts/http"
import { Link } from "@tanstack/react-router"
import { AlertCircle, AlertTriangle, ChevronDown, ChevronUp, Loader2, SlidersHorizontal } from "lucide-react"
import { useState } from "react"
import { useApiQuery } from "@/api/hooks"
import { OperationalStateBadge } from "@/components/domain/badges"
import { RelativeTime } from "@/components/domain/relative-time"
import { ACTION_BY_LABELS, NEXT_ACTION_LABELS, routeForOperation, STATUS_REASON_LABELS } from "@/features/shell/status-translations"
import { cn } from "@/lib/utils"

type StatusItem = {
  id: string
  label: string
  state: OperationalState
  reason: string
  actionText: string | null
  actionBy: ActionBy | null
  actionRoute: "/sources" | "/findings" | null
  until: string | null
  detail?: string
}

function isAttentionState(state: OperationalState): boolean {
  return (
    state === OperationalState.Failed ||
    state === OperationalState.Unconfigured ||
    state === OperationalState.Degraded ||
    state === OperationalState.Paused ||
    state === OperationalState.Running ||
    state === OperationalState.Waiting
  )
}

function collectStatusItems(status: SystemStatus, canManageSources: boolean): StatusItem[] {
  const items: StatusItem[] = []
  const push = (
    id: string,
    label: string,
    part: { state: OperationalState; reason: keyof typeof STATUS_REASON_LABELS; action: SystemStatus["model"]["action"] },
    extra: { until?: string | null; detail?: string } = {},
  ) => {
    const route = routeForOperation(part.action?.operation ?? null)
    const allowedRoute = route === "/sources" && !canManageSources ? null : route
    items.push({
      id,
      label,
      state: part.state,
      reason: STATUS_REASON_LABELS[part.reason],
      actionText: part.action ? NEXT_ACTION_LABELS[part.action.code] : null,
      actionBy: part.action?.by ?? null,
      actionRoute: allowedRoute,
      until: extra.until ?? null,
      detail: extra.detail,
    })
  }

  if (status.database.core.state !== OperationalState.Idle) push("db-core", "Core database", status.database.core)
  if (status.database.memory.state !== OperationalState.Idle) push("db-memory", "Memory index", status.database.memory)
  if (isAttentionState(status.model.state)) {
    const missing = status.model.missingSettings.length > 0 ? `Missing: ${status.model.missingSettings.join(", ")}` : undefined
    push("model", "Model", status.model, { detail: missing })
  }
  if (isAttentionState(status.github.state)) {
    push("github", "GitHub sync", status.github, { until: status.github.until })
  }
  if (isAttentionState(status.documents.state)) {
    const detail = status.documents.counts.failed > 0 ? `${status.documents.counts.failed} failed` : undefined
    push("documents", "Documents", status.documents, { until: status.documents.until, detail })
  }
  if (isAttentionState(status.pullRequests.state)) {
    const detail = status.pullRequests.counts.failed > 0 ? `${status.pullRequests.counts.failed} failed` : undefined
    push("pull-requests", "Pull requests", status.pullRequests, { until: status.pullRequests.until, detail })
  }
  if (isAttentionState(status.conclusions.state)) {
    const detail = status.conclusions.counts.failed > 0 ? `${status.conclusions.counts.failed} failed` : undefined
    push("conclusions", "Conclusions", status.conclusions, { until: status.conclusions.until, detail })
  }
  if (isAttentionState(status.investigation.state)) {
    const counts = status.investigation.counts
    const detail = counts.running > 0 ? `${counts.running} running` : counts.waiting > 0 ? `${counts.waiting} queued` : undefined
    push("investigation", "Investigation", status.investigation, { until: status.investigation.until, detail })
  }

  return items
}

export function SystemStatusBar() {
  const [expanded, setExpanded] = useState(false)
  const { data: session } = useApiQuery("getSession")
  const { data: status } = useApiQuery("getStatus", undefined, { enabled: Boolean(session) })

  if (!status || !session) return null

  const canManageSources = session.permissions.includes(Permission.ManageSources)
  const items = collectStatusItems(status, canManageSources)
  if (items.length === 0) return null

  const severity: "failed" | "degraded" | "running" = items.some(item => item.state === OperationalState.Failed)
    ? "failed"
    : items.some(item => item.state === OperationalState.Unconfigured || item.state === OperationalState.Degraded)
      ? "degraded"
      : "running"

  const LeadIcon =
    severity === "failed"
      ? AlertCircle
      : severity === "degraded"
        ? AlertTriangle
        : items.some(i => i.state === OperationalState.Running)
          ? Loader2
          : SlidersHorizontal
  const primary = items[0]

  return (
    <section
      aria-label="System status"
      className={cn(
        "flex-none border-b border-hairline text-xs",
        severity === "failed"
          ? "bg-[color-mix(in_srgb,var(--red-bg)_50%,var(--background))]"
          : severity === "degraded"
            ? "bg-[color-mix(in_srgb,var(--difference-soft)_42%,var(--background))]"
            : "bg-inset",
      )}
    >
      <div className="flex min-h-9 items-center gap-2.5 px-4 py-1.5">
        <LeadIcon
          aria-hidden="true"
          className={cn(
            "size-3.5 flex-none",
            severity === "failed" && "text-destructive",
            severity === "degraded" && "text-warning",
            severity === "running" && "text-purple",
            severity === "running" && items.some(i => i.state === OperationalState.Running) && "animate-spin",
          )}
        />
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
          {primary && (
            <>
              <span className="font-medium text-foreground">{primary.label}:</span>
              <span className="text-secondary-text">{primary.reason}</span>
              {primary.detail && <span className="text-muted-foreground">({primary.detail})</span>}
              {primary.until && (
                <span className="text-muted-foreground">
                  · resumes <RelativeTime value={primary.until} compact />
                </span>
              )}
            </>
          )}
          {items.length > 1 && <span className="text-muted-foreground">+{items.length - 1} more</span>}
        </div>

        <button
          type="button"
          onClick={() => setExpanded(prev => !prev)}
          aria-expanded={expanded}
          className="inline-flex flex-none cursor-pointer items-center gap-1 rounded-[5px] px-2 py-0.5 font-medium text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          <span>{expanded ? "Hide details" : "Details"}</span>
          {expanded ? <ChevronUp aria-hidden="true" className="size-3.5" /> : <ChevronDown aria-hidden="true" className="size-3.5" />}
        </button>
      </div>

      {expanded && (
        <div className="border-t border-hairline-subtle bg-background/80 px-4 py-2.5">
          <ul className="divide-y divide-hairline-subtle">
            {items.map(item => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="font-medium text-foreground">{item.label}</span>
                  <OperationalStateBadge state={item.state} />
                  <span className="text-secondary-text">{item.reason}</span>
                  {item.detail && <span className="text-muted-foreground">· {item.detail}</span>}
                  {item.until && (
                    <span className="text-muted-foreground">
                      · resumes <RelativeTime value={item.until} compact />
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {item.actionText && (
                    <span className="text-muted-foreground">
                      {item.actionBy ? `${ACTION_BY_LABELS[item.actionBy]}: ` : ""}
                      {item.actionText}
                    </span>
                  )}
                  {item.actionRoute && (
                    <Link to={item.actionRoute} className="font-medium text-purple underline-offset-2 hover:underline" onClick={() => setExpanded(false)}>
                      Open
                    </Link>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-2 border-t border-hairline-subtle pt-2 text-[0.7rem] text-muted-foreground">
            Status reflects recorded server operations only. Private review disposition is withheld, and an idle system does not prove agreement.
          </p>
        </div>
      )}
    </section>
  )
}

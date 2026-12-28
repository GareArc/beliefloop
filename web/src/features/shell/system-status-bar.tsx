import { type ActionBy, OperationalState, Permission, type SystemStatus } from "@beliefloop/contracts/http"
import { Link } from "@tanstack/react-router"
import { AlertCircle, AlertTriangle, ArrowRight, Loader2, SlidersHorizontal } from "lucide-react"
import { useState } from "react"
import { useApiQuery } from "@/api/hooks"
import { OperationalStateBadge } from "@/components/domain/badges"
import { RelativeTime } from "@/components/domain/relative-time"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Tooltip } from "@/components/ui/tooltip"
import { ACTION_BY_LABELS, NEXT_ACTION_LABELS, type OperationRoute, routeForOperation, STATUS_REASON_LABELS } from "@/features/shell/status-translations"
import { cn } from "@/lib/utils"

type StatusItem = {
  id: string
  label: string
  state: OperationalState
  reason: string
  actionText: string | null
  actionBy: ActionBy | null
  actionRoute: OperationRoute | null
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

function collectStatusItems(status: SystemStatus, canManageSources: boolean, canManageWorkspace: boolean): StatusItem[] {
  const items: StatusItem[] = []
  const push = (
    id: string,
    label: string,
    part: { state: OperationalState; reason: keyof typeof STATUS_REASON_LABELS; action: SystemStatus["model"]["action"] },
    extra: { until?: string | null; detail?: string } = {},
  ) => {
    const route = routeForOperation(part.action?.operation ?? null)
    const allowedRoute = route?.to === "/sources" && !canManageSources ? null : route?.to === "/settings/$section" && !canManageWorkspace ? null : route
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
    const detail = status.model.providersWithoutKey.length > 0 ? `No API key for ${status.model.providersWithoutKey.join(", ")}` : undefined
    push("model", "Model", status.model, { detail })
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

export function SystemStatusPill({
  compact = false,
  side = "top",
  align = "start",
  onNavigate,
}: {
  compact?: boolean
  side?: "top" | "bottom"
  align?: "start" | "end"
  onNavigate?: () => void
}) {
  const [open, setOpen] = useState(false)
  const { data: session } = useApiQuery("getSession")
  const { data: status } = useApiQuery("getStatus", undefined, { enabled: Boolean(session) })

  if (!status || !session) return null

  const canManageSources = session.permissions.includes(Permission.ManageSources)
  const canManageWorkspace = session.permissions.includes(Permission.ManageWorkspace)
  const items = collectStatusItems(status, canManageSources, canManageWorkspace)
  if (items.length === 0) return null

  const hasFailed = items.some(item => item.state === OperationalState.Failed)
  const hasDegraded = items.some(item => item.state === OperationalState.Unconfigured || item.state === OperationalState.Degraded)
  const hasRunning = items.some(item => item.state === OperationalState.Running)

  const severity: "failed" | "degraded" | "running" = hasFailed ? "failed" : hasDegraded ? "degraded" : "running"
  const LeadIcon = severity === "failed" ? AlertCircle : severity === "degraded" ? AlertTriangle : hasRunning ? Loader2 : SlidersHorizontal

  const pillLabel = severity === "failed" ? "Failed" : severity === "degraded" ? "Degraded" : hasRunning ? "Running" : "Waiting"
  const ariaLabel = `System status: ${pillLabel} (${items.length} ${items.length === 1 ? "item" : "items"})`

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip content={compact ? ariaLabel : "View system status"} side={side}>
        <PopoverTrigger asChild>
          {compact ? (
            <button
              type="button"
              aria-label={ariaLabel}
              className={cn(
                "relative inline-flex size-8 flex-none cursor-pointer items-center justify-center rounded-[var(--radius)] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
                severity === "failed" && "text-destructive hover:bg-red-bg/60",
                severity === "degraded" && "text-warning hover:bg-difference-soft/70",
                severity === "running" && "text-purple hover:bg-hover",
              )}
            >
              <LeadIcon aria-hidden="true" className={cn("size-4", severity === "running" && hasRunning && "animate-spin")} strokeWidth={1.9} />
              <span
                aria-hidden="true"
                className={cn(
                  "absolute top-1.5 right-1.5 size-1.5 rounded-full",
                  severity === "failed" && "bg-destructive",
                  severity === "degraded" && "bg-warning",
                  severity === "running" && "bg-purple",
                )}
              />
            </button>
          ) : (
            <button
              type="button"
              aria-label={ariaLabel}
              className={cn(
                "inline-flex min-h-8 max-w-full flex-none cursor-pointer items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
                severity === "failed" && "bg-[color-mix(in_srgb,var(--red-bg)_85%,transparent)] text-destructive hover:bg-red-bg data-[state=open]:bg-red-bg",
                severity === "degraded" &&
                  "bg-[color-mix(in_srgb,var(--difference-soft)_85%,transparent)] text-warning hover:bg-difference-soft data-[state=open]:bg-difference-soft",
                severity === "running" && "bg-navhover text-secondary-text hover:bg-selected hover:text-purple data-[state=open]:bg-selected",
              )}
            >
              <LeadIcon aria-hidden="true" className={cn("size-3.5 flex-none", severity === "running" && hasRunning && "animate-spin")} strokeWidth={1.9} />
              <span className="truncate">{pillLabel}</span>
              {items.length > 1 && <span className="rounded-full bg-background/70 px-1.5 py-0.2 text-[11px] font-semibold tabular-nums">{items.length}</span>}
            </button>
          )}
        </PopoverTrigger>
      </Tooltip>

      <PopoverContent side={side} align={align} sideOffset={8} collisionPadding={12} className="flex w-[min(368px,calc(100vw-24px))] flex-col rounded-[12px]">
        <div className="flex items-center justify-between gap-2 border-b border-hairline-subtle px-4 py-2.5">
          <span className="text-xs font-semibold text-foreground">System status</span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {items.length} active {items.length === 1 ? "item" : "items"}
          </span>
        </div>

        <ul className="bl-scroll max-h-[min(360px,55dvh)] divide-y divide-hairline-subtle overflow-y-auto px-4">
          {items.map(item => (
            <li key={item.id} className="flex flex-col gap-1.5 py-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">{item.label}</span>
                <OperationalStateBadge state={item.state} />
              </div>
              <p className="text-xs leading-relaxed text-secondary-text">
                {item.reason}
                {item.detail && <span className="text-muted-foreground"> · {item.detail}</span>}
                {item.until && (
                  <span className="text-muted-foreground">
                    {" "}
                    · resumes <RelativeTime value={item.until} compact />
                  </span>
                )}
              </p>
              {(item.actionText || item.actionRoute) && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px]">
                  {item.actionText && (
                    <span className="text-muted-foreground">
                      {item.actionBy ? `${ACTION_BY_LABELS[item.actionBy]}: ` : ""}
                      {item.actionText}
                    </span>
                  )}
                  {item.actionRoute && (
                    <Link
                      {...item.actionRoute}
                      onClick={() => {
                        setOpen(false)
                        onNavigate?.()
                      }}
                      className="ml-auto inline-flex items-center gap-1 font-medium text-purple hover:underline"
                    >
                      <span>Open</span>
                      <ArrowRight aria-hidden="true" className="size-3" />
                    </Link>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>

        <p className="border-t border-hairline-subtle bg-inset px-4 py-2 text-[11px] leading-relaxed text-muted-foreground">
          Reflects recorded server tasks only. Pending internal reviews are not shown here, and an idle system does not prove agreement.
        </p>
      </PopoverContent>
    </Popover>
  )
}

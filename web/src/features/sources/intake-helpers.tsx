import { type BeliefKind, beliefKey } from "@beliefloop/contracts"
import { type AdmittedView, displayId, type ProcessingReason, type RepositoryReason } from "@beliefloop/contracts/http"
import { ArrowRight, CheckCircle2, FileCode2, FileText } from "lucide-react"
import { BELIEF_KIND_META } from "@/components/domain/badges"
import { cn } from "@/lib/utils"

export const REPOSITORY_REASON_LABELS: Record<RepositoryReason, string> = {
  archived: "Archived",
  disabled: "Collection disabled",
  syncing: "Reading GitHub now",
  access_refused: "GitHub access refused or repository not found",
  rate_limited: "GitHub rate limit reached",
  sync_failed: "Last sync failed",
  processing: "Reading pull requests",
  model_unconfigured: "Model credentials not configured",
  paid_calls_paused: "Paid model calls are paused",
  awaiting_start: "Waiting for paid model calls to be started",
  processing_queued: "Pull requests queued",
  sync_due: "Next sync starting soon",
  pull_requests_failed: "Some pull requests failed",
  nothing_collected: "No merged PRs collected yet",
  up_to_date: "Up to date",
  sync_off: "Not synced continuously",
}

export const PROCESSING_REASON_LABELS: Record<ProcessingReason, string> = {
  admitted: "Recorded",
  empty: "Read, without Beliefs",
  failed: "Failed",
  processing: "Reading now",
  archived: "Repository archived",
  disabled: "Repository disabled",
  model_unconfigured: "Waiting for a model",
  paid_calls_paused: "Waiting, paid calls are paused",
  awaiting_start: "Waiting for paid-call authorization",
  access_refused: "GitHub access refused",
  rate_limited: "GitHub rate limited",
  retry_scheduled: "Retry scheduled",
  queued: "Queued",
}

export function splitRepository(repository: string): { owner: string; name: string } {
  const [owner = "", name = ""] = repository.split("/")
  return { owner, name }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export function formatSyncInterval(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  if (seconds % 3600 === 0) {
    const hours = seconds / 3600
    return hours === 1 ? "1 hour" : `${hours} hours`
  }
  if (seconds % 60 === 0) {
    const mins = seconds / 60
    return mins === 1 ? "1 min" : `${mins} min`
  }
  return `${seconds}s`
}

export function AdmittedPanel({
  admitted,
  onInspectSource,
  onInspectBelief,
  onOpenFinding,
}: {
  admitted: AdmittedView
  onInspectSource: (ref: AdmittedView["sources"][number]) => void
  onInspectBelief: (ref: AdmittedView["beliefs"][number]["ref"]) => void
  onOpenFinding: (ticketId: string) => void
}) {
  const hasAnything = admitted.sources.length > 0 || admitted.beliefs.length > 0 || admitted.linkedFindings.length > 0

  if (!hasAnything) {
    return (
      <div className="rounded-[8px] border border-hairline-subtle bg-inset px-3.5 py-3 text-xs text-muted-foreground">
        No records have been extracted from this source yet.
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Captured sources */}
      {admitted.sources.length > 0 && (
        <section className="space-y-2">
          <h4 className="text-xs font-semibold tracking-[0.02em] text-muted-foreground uppercase">Captured sources ({admitted.sources.length})</h4>
          <div className="flex flex-wrap gap-1.5">
            {admitted.sources.map(source => (
              <button
                key={`${source.source_id}:${source.locator ?? ""}`}
                type="button"
                onClick={() => onInspectSource(source)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-[6px] border border-hairline bg-card px-2.5 py-1 text-xs font-medium text-secondary-text transition-colors hover:border-hairline-strong hover:text-foreground"
              >
                <FileCode2 aria-hidden="true" className="size-3.5 text-observed" />
                <span className="font-mono text-[11px]">{displayId("S", source.source_id)}</span>
                {source.locator && <span className="text-muted-foreground">{source.locator}</span>}
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Extracted Beliefs */}
      {admitted.beliefs.length > 0 && (
        <section className="space-y-2">
          <h4 className="text-xs font-semibold tracking-[0.02em] text-muted-foreground uppercase">Extracted Beliefs ({admitted.beliefs.length})</h4>
          <div className="flex flex-col gap-1.5">
            {admitted.beliefs.map(item => {
              const kindMeta = BELIEF_KIND_META[item.kind as BeliefKind]
              const KindIcon = kindMeta?.icon ?? FileText
              return (
                <button
                  key={beliefKey(item.ref)}
                  type="button"
                  onClick={() => onInspectBelief(item.ref)}
                  className="flex w-full cursor-pointer items-start gap-2.5 rounded-[8px] border border-hairline-subtle bg-card px-3 py-2.5 text-left transition-colors hover:border-hairline hover:bg-[var(--item-hover)]"
                >
                  <KindIcon aria-hidden="true" className={cn("mt-0.5 size-4 flex-none", kindMeta?.colorClass ?? "text-icon")} strokeWidth={1.8} />
                  <span className="min-w-0 flex-1 space-y-1">
                    <span className="block text-sm leading-snug font-medium text-foreground">{item.claim}</span>
                    <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      <span className="font-mono text-[11px]">{displayId("B", item.ref.belief_id)}</span>
                      <span aria-hidden="true" className="opacity-55">
                        ·
                      </span>
                      <span>{kindMeta?.label ?? item.kind}</span>
                      {item.locators.length > 0 && (
                        <>
                          <span aria-hidden="true" className="opacity-55">
                            ·
                          </span>
                          <span className="font-mono text-[11px]">{item.locators.join(", ")}</span>
                        </>
                      )}
                      {!item.isActive && (
                        <>
                          <span aria-hidden="true" className="opacity-55">
                            ·
                          </span>
                          <span className="font-medium text-retired">Retired since</span>
                        </>
                      )}
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
        </section>
      )}

      {/* Linked findings (a link does not say there is a conflict now) */}
      {admitted.linkedFindings.length > 0 && (
        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold tracking-[0.02em] text-muted-foreground uppercase">Linked findings ({admitted.linkedFindings.length})</h4>
            <span className="text-[11px] text-muted-foreground">Findings citing these Beliefs</span>
          </div>
          <div className="flex flex-col gap-1.5">
            {admitted.linkedFindings.map(finding => (
              <button
                key={finding.ticketId}
                type="button"
                onClick={() => onOpenFinding(finding.ticketId)}
                className="flex w-full cursor-pointer items-center gap-2 rounded-[8px] border border-hairline-subtle bg-card px-3 py-2 text-left transition-colors hover:border-hairline hover:bg-[var(--item-hover)]"
              >
                <span className="flex-none font-mono text-xs font-medium text-purple">{finding.displayId}</span>
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">{finding.question}</span>
                <span className={cn("inline-flex flex-none items-center gap-1 text-xs font-medium", finding.isResolved ? "text-green" : "text-purple")}>
                  {finding.isResolved && <CheckCircle2 aria-hidden="true" className="size-3" />}
                  <span>{finding.isResolved ? "Resolved" : "Open"}</span>
                </span>
                <ArrowRight aria-hidden="true" className="size-3.5 flex-none text-icon" />
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}

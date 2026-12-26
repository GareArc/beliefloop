import { type BeliefRef, beliefKey } from "@contracts"
import { displayId, ProcessingState, type TicketDetail, type TicketTrace } from "@contracts/http"
import { AlertCircle, BookmarkCheck, CircleCheck, Clock3, GitCompare, Info, Lock, RefreshCw, ShieldCheck } from "lucide-react"
import { useApiMutation } from "@/api/hooks"
import { ActorLabel } from "@/components/domain/actor-label"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { ProcessingBadge } from "@/components/domain/badges"
import { RelativeTime } from "@/components/domain/relative-time"
import { Button } from "@/components/ui/button"
import { SourceLinkChip } from "@/features/findings/evidence-tree"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

function BeliefRefChip({ beliefRef, label }: { beliefRef: BeliefRef; label?: string }) {
  const pushInspect = useUiStore(state => state.pushInspect)
  const text = label ?? `${displayId("B", beliefRef.belief_id)}@${beliefRef.revision}`
  return (
    <button
      type="button"
      onClick={() => pushInspect({ type: "belief", ref: beliefRef })}
      className="inline-flex cursor-pointer items-center gap-1 rounded-[5px] bg-selected px-1.5 py-0.5 font-mono text-xs font-medium text-purple transition-colors hover:bg-accent"
    >
      <BookmarkCheck aria-hidden="true" className="size-3 flex-none" />
      <span>{text}</span>
    </button>
  )
}

function DiscussionText({ text }: { text: string }) {
  const segments: Array<{ key: string; value: string; kind: "text" | "mention" | "ref" }> = []
  const tokenRegex = /(?:^|(?<=\s))@[A-Za-z][A-Za-z0-9._-]*(?:\s[A-Z][a-z]+)?|\b[A-Z]-[A-Z0-9]{4,8}@\d+\b/g
  let lastIndex = 0
  for (const match of text.matchAll(tokenRegex)) {
    const start = match.index ?? 0
    const token = match[0]
    if (start > lastIndex) {
      segments.push({ key: `t-${lastIndex}`, value: text.slice(lastIndex, start), kind: "text" })
    }
    segments.push({
      key: `k-${start}`,
      value: token,
      kind: token.startsWith("@") ? "mention" : "ref",
    })
    lastIndex = start + token.length
  }
  if (lastIndex < text.length) {
    segments.push({ key: `t-${lastIndex}`, value: text.slice(lastIndex), kind: "text" })
  }

  return (
    <span className="whitespace-pre-wrap break-words">
      {segments.map(seg =>
        seg.kind === "mention" ? (
          <span key={seg.key} className="font-medium text-purple">
            {seg.value}
          </span>
        ) : seg.kind === "ref" ? (
          <code key={seg.key} className="rounded bg-inset px-1 py-0.5 font-mono text-[0.8125rem] text-secondary-text">
            {seg.value}
          </code>
        ) : (
          <span key={seg.key}>{seg.value}</span>
        ),
      )}
    </span>
  )
}

function ResolutionCard({ ticketId, resolution }: { ticketId: string; resolution: NonNullable<TicketDetail["resolution"]> }) {
  const retry = useApiMutation("retryResolution")
  const pushInspect = useUiStore(state => state.pushInspect)
  const showToast = useUiStore(state => state.showToast)
  const { processing } = resolution

  const nodeStyle =
    processing.state === ProcessingState.Failed
      ? {
          icon: AlertCircle,
          className: "border-[color-mix(in_srgb,var(--conflict)_30%,transparent)] bg-[color-mix(in_srgb,var(--conflict)_12%,var(--background))] text-conflict",
        }
      : processing.state === ProcessingState.Pending
        ? {
            icon: Clock3,
            className: "border-[color-mix(in_srgb,var(--purple)_28%,transparent)] bg-[color-mix(in_srgb,var(--purple)_12%,var(--background))] text-purple",
          }
        : processing.state === ProcessingState.Admitted
          ? {
              icon: CircleCheck,
              className: "border-[color-mix(in_srgb,var(--green)_28%,transparent)] bg-[color-mix(in_srgb,var(--green)_12%,var(--background))] text-green",
            }
          : { icon: Lock, className: "border-hairline-strong bg-inset text-secondary-text" }

  const NodeIcon = nodeStyle.icon

  const handleRetry = () => {
    retry.mutate(
      { params: { ticketId }, body: {} },
      {
        onSuccess: () => showToast("Retrying conclusion processing…"),
      },
    )
  }

  return (
    <li className="relative grid grid-cols-[26px_minmax(0,1fr)] gap-x-3 pb-4 last:pb-0">
      <div className="relative z-1 flex items-start justify-center pt-2.5">
        <span className={cn("grid size-[22px] place-items-center rounded-full border", nodeStyle.className)}>
          <NodeIcon aria-hidden="true" className="size-3.5" strokeWidth={2} />
        </span>
      </div>

      <div
        aria-label="Resolution"
        data-processing={processing.state}
        className={cn(
          "overflow-hidden rounded-[8px] border bg-inset",
          processing.state === ProcessingState.Failed ? "border-[color-mix(in_srgb,var(--destructive)_34%,transparent)]" : "border-hairline",
        )}
      >
        <div className="flex flex-col gap-2 px-3.5 py-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <ActorLabel actor={resolution.resolver} size="xs" />
            <span className="font-medium text-muted-foreground">resolved for good</span>
            <ProcessingBadge state={processing.state} />
            <RelativeTime value={resolution.resolvedAt} className="ml-auto text-xs text-muted-foreground" />
          </div>

          <p className="whitespace-pre-wrap break-words text-[0.9375rem] leading-relaxed text-foreground">{resolution.conclusion}</p>
        </div>

        <div className="flex flex-col gap-2 border-t border-hairline-subtle bg-background px-3.5 py-2.5">
          {processing.state === ProcessingState.Pending && (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <span aria-hidden="true" className="inline-block size-2 animate-pulse rounded-full bg-purple" />
              <span>
                Processing conclusion to extract team assertions…
                {processing.nextAttemptAt && (
                  <>
                    {" "}
                    Next attempt <RelativeTime value={processing.nextAttemptAt} compact />.
                  </>
                )}
              </span>
            </p>
          )}

          {processing.state === ProcessingState.Admitted && (
            <>
              {processing.beliefs.length > 0 && (
                <div className="divide-y divide-hairline-subtle rounded-[6px] border border-hairline bg-background">
                  {processing.beliefs.map(item => (
                    <button
                      key={beliefKey(item.ref)}
                      type="button"
                      onClick={() => pushInspect({ type: "belief", ref: item.ref })}
                      className="flex w-full cursor-pointer flex-col gap-1 px-3 py-2 text-left transition-colors hover:bg-[var(--item-hover)]"
                    >
                      <span className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono font-semibold text-green">
                          {item.displayId}@{item.ref.revision}
                        </span>
                        {item.belief && (
                          <span className="font-medium text-secondary-text">
                            {item.belief.subject} · {item.belief.aspect}
                          </span>
                        )}
                      </span>
                      {item.belief && (
                        <>
                          <span className="text-[0.8125rem] leading-snug text-foreground">{item.belief.claim}</span>
                          <span className="text-xs text-muted-foreground">Scope: {item.belief.scope}</span>
                        </>
                      )}
                    </button>
                  ))}
                </div>
              )}
              {processing.sources.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  {processing.sources.map(src => (
                    <SourceLinkChip key={`${src.source_id}:${src.locator ?? ""}`} sourceRef={src} location="human:transcript" compact />
                  ))}
                </div>
              )}
            </>
          )}

          {processing.state === ProcessingState.Empty && (
            <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
              <Info aria-hidden="true" className="mt-0.5 size-3.5 flex-none" />
              <span>The conclusion was read and held no new assertion. Your words and discussion remain preserved.</span>
            </p>
          )}

          {processing.state === ProcessingState.Failed && (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-destructive">
                  {processing.lastFailure?.message ?? "Conclusion processing failed."}
                  {processing.attempts > 0 && <span className="ml-1.5 text-muted-foreground">(Attempts: {processing.attempts})</span>}
                </span>
                {processing.canRetry && (
                  <Button size="sm" variant="outline" disabled={retry.isPending} onClick={handleRetry} className="min-h-7 px-2.5 text-xs">
                    <RefreshCw aria-hidden="true" className={cn("size-3.5", retry.isPending && "animate-spin")} />
                    <span>{retry.isPending ? "Retrying…" : "Try again"}</span>
                  </Button>
                )}
              </div>
              <ApiErrorBanner error={retry.error} />
            </div>
          )}
        </div>
      </div>
    </li>
  )
}

export function FindingTimeline({ ticket, trace }: { ticket: TicketDetail; trace?: TicketTrace }) {
  const pushInspect = useUiStore(state => state.pushInspect)
  const reuse = trace?.reuse ?? []

  return (
    <section aria-label="Discussion and resolution" className="mt-8">
      <div className="mb-4 flex min-h-7 items-center gap-2">
        <h2 className="text-base font-semibold text-foreground">Discussion & resolution</h2>
        {ticket.discussion.length > 0 && <span className="text-[0.8125rem] font-medium tabular-nums text-muted-foreground">{ticket.discussion.length}</span>}
      </div>

      <ol className="relative flex list-none flex-col">
        {/* Vertical connector rail */}
        <span aria-hidden="true" className="pointer-events-none absolute top-3 bottom-3 left-[12.5px] w-px bg-hairline" />

        {/* 1. Published / Judgment origin */}
        <li className="relative grid grid-cols-[26px_minmax(0,1fr)] gap-x-3 pb-4">
          <div className="relative z-1 flex items-start justify-center pt-0.5">
            <span className="grid size-[22px] place-items-center bg-background text-purple">
              <ShieldCheck aria-hidden="true" className="size-[15px]" strokeWidth={1.9} />
            </span>
          </div>
          <div className="flex flex-col gap-1 pt-0.5">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[0.8125rem] text-secondary-text">
              <span className="font-semibold text-foreground">Finding published</span>
              <span>by</span>
              <ActorLabel actor={ticket.finding.proposer} size="xs" />
              <span>in</span>
              <button
                type="button"
                onClick={() => pushInspect({ type: "analysis", operationId: ticket.judgment.operationId, ticketId: ticket.finding.id })}
                className="cursor-pointer font-mono text-xs font-semibold text-purple underline-offset-2 hover:underline"
              >
                {ticket.judgment.displayId}
              </button>
              <RelativeTime value={ticket.finding.publishedAt} className="ml-auto text-xs text-muted-foreground" />
            </div>
            {trace?.review.reason && <p className="text-xs leading-relaxed text-muted-foreground">Review note: {trace.review.reason}</p>}
          </div>
        </li>

        {/* 2. Discussion turns (append-only, no IDs — stable index keys) */}
        {ticket.discussion.map((turn, idx) => (
          // oxlint-disable-next-line react/no-array-index-key -- Discussion turns have no ID in the contract and are strictly append-only.
          <li key={`turn-${idx}`} className="relative grid grid-cols-[26px_minmax(0,1fr)] gap-x-3 pb-4.5">
            <div className="relative z-1 flex items-start justify-center pt-0.5">
              <span className="inline-flex rounded-full bg-background ring-2 ring-background">
                <ActorLabel actor={turn.speaker} size="sm" className="[&>span:last-child]:hidden" />
              </span>
            </div>
            <div className="flex min-w-0 flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-2 text-[0.8125rem]">
                <ActorLabel actor={turn.speaker} size="xs" className="[&>span:first-child]:hidden [&>img]:hidden" />
                <RelativeTime value={turn.createdAt} className="ml-auto text-xs text-muted-foreground" />
              </div>
              <p className="text-[0.9375rem] leading-relaxed text-foreground">
                <DiscussionText text={turn.text} />
              </p>
              {turn.references && turn.references.length > 0 && (
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                  <span className="text-xs text-muted-foreground">Cited:</span>
                  {turn.references.map(ref => (
                    <BeliefRefChip key={beliefKey(ref)} beliefRef={ref} />
                  ))}
                </div>
              )}
            </div>
          </li>
        ))}

        {/* 3. Resolution card (once resolved, ticket is permanently read-only) */}
        {ticket.resolution && <ResolutionCard ticketId={ticket.finding.id} resolution={ticket.resolution} />}

        {/* 4. Later reuse of the resolution's asserted Beliefs */}
        {reuse.map(item => (
          <li
            key={`${item.operationId}:${item.resultIndex}:${beliefKey(item.belief)}`}
            className="relative grid grid-cols-[26px_minmax(0,1fr)] gap-x-3 pt-1 pb-3 last:pb-0"
          >
            <div className="relative z-1 flex items-start justify-center pt-0.5">
              <span className={cn("grid size-[22px] place-items-center bg-background", item.assessment === "aligned" ? "text-green" : "text-purple")}>
                {item.assessment === "aligned" ? (
                  <CircleCheck aria-hidden="true" className="size-[15px]" strokeWidth={1.9} />
                ) : (
                  <GitCompare aria-hidden="true" className="size-[15px]" strokeWidth={1.9} />
                )}
              </span>
            </div>
            <div className="flex min-w-0 flex-col gap-1 pt-0.5">
              <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-[0.8125rem] text-secondary-text">
                <span className="font-semibold text-foreground">Reused in</span>
                <button
                  type="button"
                  onClick={() => pushInspect({ type: "analysis", operationId: item.operationId })}
                  className="cursor-pointer font-mono text-xs font-semibold text-purple underline-offset-2 hover:underline"
                >
                  {item.judgmentDisplayId}
                </button>
                <span>via</span>
                <BeliefRefChip beliefRef={item.belief} />
                {item.assessment === "aligned" && <span className="font-semibold text-green">· Aligned</span>}
                <RelativeTime value={item.recordedAt} className="ml-auto text-xs text-muted-foreground" />
              </div>
              {item.headline && <p className="text-xs leading-relaxed text-muted-foreground">{item.headline}</p>}
            </div>
          </li>
        ))}
      </ol>

      {!ticket.canComment && (
        <div className="mt-4 flex items-center gap-2 rounded-[8px] border border-hairline-subtle bg-inset px-3 py-2.5 text-xs text-muted-foreground">
          <Lock aria-hidden="true" className="size-3.5 flex-none" />
          <span>This finding is resolved and read-only. Future pull requests or updated documents will trigger new checks if rules change.</span>
        </div>
      )}
    </section>
  )
}

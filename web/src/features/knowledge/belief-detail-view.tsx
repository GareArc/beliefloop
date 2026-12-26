import { type BeliefRef, beliefKey, BeliefState } from "@contracts"
import { type BeliefSummary, displayId } from "@contracts/http"
import { Link, useNavigate } from "@tanstack/react-router"
import { AlertCircle, ChevronDown, ChevronRight, Copy, Hash, History, Loader2 } from "lucide-react"
import { useApiQuery } from "@/api/hooks"
import { ActorLabel } from "@/components/domain/actor-label"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { BeliefStateBadge, ConfidenceBadge, DeliveryBadge, KindBadge } from "@/components/domain/badges"
import { RelativeTime } from "@/components/domain/relative-time"
import { SourceLinkChip } from "@/features/findings/evidence-tree"
import { copyToClipboard } from "@/lib/clipboard"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

type ChainNode = {
  ref: BeliefRef
  displayId: string
  state: BeliefState
  claim: string
  isSelf: boolean
}

export function BeliefDetailView({
  beliefRef,
  inDrawer = false,
  onSelectBelief,
}: {
  beliefRef: BeliefRef
  inDrawer?: boolean
  onSelectBelief?: (ref: BeliefRef) => void
}) {
  const navigate = useNavigate()
  const pushInspect = useUiStore(state => state.pushInspect)
  const clearInspect = useUiStore(state => state.clearInspect)
  const showToast = useUiStore(state => state.showToast)

  const query = useApiQuery("getBelief", { params: { beliefKey: beliefRef } })
  const data = query.data

  const openBelief = (ref: BeliefRef) => {
    if (inDrawer || !onSelectBelief) {
      pushInspect({ type: "belief", ref })
    } else {
      onSelectBelief(ref)
    }
  }

  const openFinding = (ticketId: string) => {
    if (inDrawer) clearInspect()
    void navigate({ to: "/findings", search: { ticket: ticketId } })
  }

  const handleCopyId = async (label: string) => {
    const ok = await copyToClipboard(label)
    showToast(ok ? `Copied ${label}` : "Unable to copy in this environment")
  }

  if (query.isLoading && !data) {
    return (
      <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
        <Loader2 aria-hidden="true" className="size-4 animate-spin" />
        <span>Loading Belief…</span>
      </div>
    )
  }

  if (query.error && !data) {
    return <ApiErrorBanner error={query.error} onRetry={() => void query.refetch()} />
  }

  if (!data) return null

  const { belief, displayId: beliefDisplayId, isCurrent, head, revisions, replacedBy, replaces, premises, sources, citedBy, findings } = data
  const exactLabel = `${beliefDisplayId}@${belief.revision}`

  // Derive related Topics strictly from `findings[]` — Beliefs themselves have no Topic field.
  const topicMap = new Map<string, { id: string; name: string }>()
  for (const f of findings) {
    for (const t of f.topics) {
      topicMap.set(t.id, t)
    }
  }
  const derivedTopics = [...topicMap.values()]

  // Build ordered replacement chain: older beliefs it replaces -> current belief -> newer belief replacing it.
  const chainNodes: ChainNode[] = [
    ...replaces.map((item: BeliefSummary): ChainNode => ({
      ref: item.ref,
      displayId: item.displayId,
      state: item.state,
      claim: item.claim,
      isSelf: false,
    })),
    {
      ref: { belief_id: belief.id, revision: belief.revision },
      displayId: beliefDisplayId,
      state: belief.state,
      claim: belief.claim,
      isSelf: true,
    },
    ...(replacedBy
      ? [
          {
            ref: replacedBy.ref,
            displayId: replacedBy.displayId,
            state: replacedBy.state,
            claim: replacedBy.claim,
            isSelf: false,
          },
        ]
      : []),
  ]

  const orderedRevisions = revisions.toReversed()

  return (
    <div className="flex flex-col gap-6 text-secondary-text">
      <ApiErrorBanner error={query.error} onRetry={() => void query.refetch()} />

      {/* Top identity strip */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <button
          type="button"
          title={`Copy ${exactLabel}`}
          onClick={() => void handleCopyId(exactLabel)}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-[5px] py-0.5 pr-1.5 font-mono text-[0.8125rem] font-semibold text-foreground transition-colors hover:bg-hover"
        >
          <span>{exactLabel}</span>
          <Copy aria-hidden="true" className="size-3 text-muted-foreground" />
        </button>
        <span aria-hidden="true" className="text-muted-foreground/55">
          ·
        </span>
        <KindBadge kind={belief.kind} subtle />
        <span aria-hidden="true" className="text-muted-foreground/55">
          ·
        </span>
        <BeliefStateBadge state={belief.state} />
        <span aria-hidden="true" className="text-muted-foreground/55">
          ·
        </span>
        <ConfidenceBadge confidence={belief.confidence} />
      </div>

      {/* Historical revision notice */}
      {!isCurrent && (
        <div className="flex flex-wrap items-center gap-2 rounded-[8px] border border-[color-mix(in_srgb,var(--orange)_30%,transparent)] bg-[color-mix(in_srgb,var(--difference-soft)_42%,var(--background))] px-3.5 py-2.5 text-xs text-warning">
          <History aria-hidden="true" className="size-4 flex-none" />
          <span className="min-w-0 flex-1">
            Viewing revision <strong className="font-mono text-foreground">@{belief.revision}</strong>. The current head is{" "}
            <strong className="font-mono text-foreground">@{head.revision}</strong>.
          </span>
          <button type="button" onClick={() => openBelief(head)} className="cursor-pointer font-medium text-purple underline-offset-2 hover:underline">
            View current
          </button>
        </div>
      )}

      {/* Claim + context */}
      <div className="space-y-1.5">
        <h2 className="text-[clamp(1.1875rem,1.4vw,1.375rem)] font-semibold leading-[1.45] tracking-[-0.02em] text-foreground">{belief.claim}</h2>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <span>
            {belief.subject} · {belief.aspect}
          </span>
          <span aria-hidden="true" className="opacity-55">
            ·
          </span>
          <RelativeTime value={belief.recorded_at} />
        </div>
      </div>

      {/* Retirement notice */}
      {belief.retirement_reason && (
        <div className="flex flex-wrap items-center gap-2 rounded-[8px] border border-hairline bg-inset px-3.5 py-2.5 text-[0.8125rem] leading-relaxed text-secondary-text">
          <span className="min-w-0 flex-1">
            <strong className="font-semibold text-foreground">Retired: </strong>
            {belief.retirement_reason}
          </span>
          {replacedBy && (
            <button
              type="button"
              onClick={() => openBelief(replacedBy.ref)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-[5px] bg-selected px-2 py-0.5 font-mono text-xs font-medium text-purple hover:bg-accent"
            >
              <span>
                Replaced by {replacedBy.displayId}@{replacedBy.ref.revision}
              </span>
            </button>
          )}
        </div>
      )}

      {/* Metadata dl */}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-5 gap-y-3 text-sm">
        <dt className="whitespace-nowrap text-[0.8125rem] text-muted-foreground">Scope</dt>
        <dd className="leading-relaxed text-foreground">{belief.scope}</dd>

        <dt className="whitespace-nowrap text-[0.8125rem] text-muted-foreground">Related topics</dt>
        <dd>
          {derivedTopics.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {derivedTopics.map(topic => (
                <Link
                  key={topic.id}
                  to="/findings"
                  search={{ topic: topic.id }}
                  onClick={() => {
                    if (inDrawer) clearInspect()
                  }}
                  className="inline-flex items-center gap-1 rounded-[6px] bg-selected px-2 py-0.5 text-xs font-medium text-purple transition-colors hover:bg-accent"
                >
                  <Hash aria-hidden="true" className="size-3" />
                  <span>{topic.name}</span>
                </Link>
              ))}
            </div>
          ) : (
            <span className="text-[0.8125rem] text-muted-foreground">None (topics come from linked findings)</span>
          )}
        </dd>
      </dl>

      {/* Basis: rationale + direct sources + premise Beliefs */}
      <section className="flex flex-col gap-2.5">
        <h3 className="text-sm font-semibold text-foreground">Basis</h3>
        <p className="text-[0.8125rem] leading-relaxed text-secondary-text">{belief.basis.reason}</p>

        {sources.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            {sources.map(src => (
              <SourceLinkChip key={`${src.ref.source_id}:${src.ref.locator ?? ""}`} sourceRef={src.ref} location={src.source?.origin.location} />
            ))}
          </div>
        )}

        {premises.length > 0 && (
          <div className="flex flex-col gap-1">
            {premises.map(({ ref, belief: premiseBelief }) => {
              const key = beliefKey(ref)
              const label = premiseBelief ? `${premiseBelief.displayId}@${ref.revision}` : `${displayId("B", ref.belief_id)}@${ref.revision}`
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => openBelief(ref)}
                  className="flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-[7px] px-2.5 py-2 text-left text-sm text-secondary-text transition-colors hover:bg-hover hover:text-foreground"
                >
                  <span className="flex-none font-mono text-xs font-semibold text-purple">{label}</span>
                  <span className="min-w-0 flex-1 truncate text-foreground">
                    {premiseBelief?.claim ?? (
                      <span className="inline-flex items-center gap-1 text-destructive">
                        <AlertCircle aria-hidden="true" className="size-3.5" />
                        Unavailable record
                      </span>
                    )}
                  </span>
                  {premiseBelief?.state === BeliefState.Retired && (
                    <span className="flex-none rounded-[4px] bg-accent px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">Retired</span>
                  )}
                  <ChevronRight aria-hidden="true" className="size-4 flex-none text-muted-foreground" />
                </button>
              )
            })}
          </div>
        )}
      </section>

      {/* Cited by (dependent Beliefs) */}
      {citedBy.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-sm font-semibold text-foreground">Cited by ({citedBy.length})</h3>
          <div className="flex flex-col gap-0.5">
            {citedBy.map(other => (
              <button
                key={beliefKey(other.ref)}
                type="button"
                onClick={() => openBelief(other.ref)}
                className="flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-[7px] px-2.5 py-2 text-left text-sm text-secondary-text transition-colors hover:bg-hover hover:text-foreground"
              >
                <span className="flex-none font-mono text-xs text-muted-foreground">
                  {other.displayId}@{other.ref.revision}
                </span>
                <span className="min-w-0 flex-1 truncate text-foreground">{other.claim}</span>
                <ChevronRight aria-hidden="true" className="size-4 flex-none text-muted-foreground" />
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Linked findings */}
      {findings.length > 0 && (
        <section className="flex flex-col gap-1.5">
          <h3 className="text-sm font-semibold text-foreground">Linked findings ({findings.length})</h3>
          <div className="flex flex-col gap-0.5">
            {findings.map(finding => (
              <button
                key={finding.id}
                type="button"
                onClick={() => openFinding(finding.id)}
                className="flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-[7px] px-2.5 py-2 text-left text-sm text-secondary-text transition-colors hover:bg-hover hover:text-foreground"
              >
                <DeliveryBadge delivery={finding.delivery} iconOnly />
                <span className="flex-none font-mono text-xs text-muted-foreground">{finding.displayId}</span>
                <span className="min-w-0 flex-1 truncate text-foreground">{finding.question}</span>
                <ChevronRight aria-hidden="true" className="size-4 flex-none text-muted-foreground" />
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Revision history timeline */}
      <section aria-label="Revision history" className="flex flex-col gap-3">
        <h3 className="text-sm font-semibold text-foreground">Revision history</h3>
        <ol className="flex list-none flex-col">
          {orderedRevisions.map(({ belief: rev, origin }, idx) => {
            const isRetiredRev = rev.state === BeliefState.Retired
            const isLast = idx === orderedRevisions.length - 1
            const revKey = `${beliefDisplayId}@${rev.revision}`
            const dotClass = isRetiredRev
              ? "border-muted-foreground bg-inset"
              : belief.state === BeliefState.Active
                ? "border-green bg-green"
                : "border-foreground/35 bg-background"
            return (
              <li key={rev.revision} className={cn("relative grid grid-cols-[20px_minmax(0,1fr)] gap-x-3", !isLast && "pb-3.5")}>
                {!isLast && <span aria-hidden="true" className="absolute top-4 -bottom-1 left-[9.5px] w-px bg-hairline-strong" />}
                <div className="relative z-1 flex items-start justify-center pt-1.5" aria-hidden="true">
                  <span className={cn("size-[9px] rounded-full border-2 ring-3", inDrawer ? "ring-card" : "ring-background", dotClass)} />
                </div>
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className={cn("text-[0.8125rem] font-semibold", isRetiredRev ? "text-secondary-text" : "text-foreground")}>
                      {isRetiredRev ? "Retired" : rev.revision === 1 ? "Created" : `Revision ${rev.revision}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => openBelief({ belief_id: rev.id, revision: rev.revision })}
                      className="cursor-pointer font-mono text-xs text-muted-foreground hover:text-purple hover:underline"
                    >
                      {revKey}
                    </button>
                    {origin && (
                      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                        <span>by</span>
                        <ActorLabel actor={origin.actor} size="xs" />
                      </span>
                    )}
                    <RelativeTime value={rev.recorded_at} className="ml-auto text-xs text-muted-foreground" />
                  </div>
                  <p className="text-[0.8125rem] leading-relaxed text-secondary-text">
                    {isRetiredRev ? (rev.retirement_reason ?? "Retired and no longer active.") : "Recorded in Belief Space."}
                  </p>
                  {origin?.ticketId && (
                    <button
                      type="button"
                      onClick={() => openFinding(origin.ticketId ?? "")}
                      className="self-start cursor-pointer text-xs font-medium text-purple underline-offset-2 hover:underline"
                    >
                      From resolved finding →
                    </button>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      </section>

      {/* Replacement chain (only when part of a replacement relationship) */}
      {chainNodes.length > 1 && (
        <section aria-label="Replacement chain" className="flex flex-col gap-3 border-t border-hairline-subtle pt-4">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">Replacement chain</h3>
            <span className="text-xs tabular-nums text-muted-foreground">Oldest to newest · {chainNodes.length}</span>
          </div>

          <ol className="flex list-none flex-col">
            {chainNodes.map((node, idx) => {
              const isRetiredNode = node.state === BeliefState.Retired
              const hasNext = idx < chainNodes.length - 1
              const nodeKey = beliefKey(node.ref)
              const cardContent = (
                <>
                  <span className="flex w-full flex-wrap items-center gap-2">
                    <span className={cn("font-mono text-xs font-semibold tabular-nums", node.isSelf ? "text-purple" : "text-foreground")}>
                      {node.displayId}@{node.ref.revision}
                    </span>
                    <span
                      className={cn(
                        "rounded-[4px] px-1.5 py-0.5 text-[11px] font-semibold",
                        isRetiredNode
                          ? "bg-[color-mix(in_srgb,var(--foreground)_6%,transparent)] text-muted-foreground"
                          : "bg-[color-mix(in_srgb,var(--green)_11%,transparent)] text-green",
                      )}
                    >
                      {isRetiredNode ? "Retired" : "Active"}
                    </span>
                    {node.isSelf ? (
                      <span className="ml-auto inline-flex items-center gap-1.5 text-[11px] font-semibold text-purple">
                        <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />
                        Viewing
                      </span>
                    ) : (
                      <ChevronRight aria-hidden="true" className="ml-auto size-3.5 text-muted-foreground" />
                    )}
                  </span>
                  <span className={cn("line-clamp-2 text-[0.8125rem] leading-snug", isRetiredNode ? "text-secondary-text" : "text-foreground")}>
                    {node.claim}
                  </span>
                </>
              )

              return (
                <li key={nodeKey} className="relative grid grid-cols-[20px_minmax(0,1fr)] gap-x-3">
                  {hasNext && <span aria-hidden="true" className="absolute top-6 -bottom-3 left-[9.5px] w-px bg-hairline-strong" />}
                  <div className="relative z-1 flex flex-col items-center pt-3.5" aria-hidden="true">
                    <span
                      className={cn(
                        "size-[9px] flex-none rounded-full border-2 ring-3",
                        inDrawer ? "ring-card" : "ring-background",
                        isRetiredNode ? (node.isSelf ? "border-primary bg-background" : "border-muted-foreground bg-background") : "border-green bg-green",
                      )}
                    />
                    {hasNext && (
                      <span className={cn("mt-auto flex h-3.5 w-4 items-center justify-center text-muted-foreground", inDrawer ? "bg-card" : "bg-background")}>
                        <ChevronDown className="size-3" />
                      </span>
                    )}
                  </div>
                  <div className={cn("min-w-0", hasNext && "pb-3.5")}>
                    {node.isSelf ? (
                      <div
                        aria-current="step"
                        className="flex flex-col gap-1.5 rounded-[8px] border border-[color-mix(in_srgb,var(--primary)_30%,var(--hairline))] bg-[color-mix(in_srgb,var(--selected)_45%,var(--card))] px-3 py-2.5"
                      >
                        {cardContent}
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openBelief(node.ref)}
                        className="flex w-full cursor-pointer flex-col gap-1.5 rounded-[8px] border border-hairline bg-card px-3 py-2.5 text-left transition-colors hover:border-hairline-strong hover:bg-inset"
                      >
                        {cardContent}
                      </button>
                    )}
                  </div>
                </li>
              )
            })}
          </ol>
        </section>
      )}
    </div>
  )
}

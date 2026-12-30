import { FindingStatus } from "@beliefloop/contracts/http"
import { Link } from "@tanstack/react-router"
import { ChevronLeft, ChevronRight, Copy, Ellipsis, Hash, Inbox, LayoutList, Loader2, Lock, Mail, MailOpen } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { useApiMutation, useApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { ClassificationBadge, DeliveryBadge } from "@/components/domain/badges"
import { Button } from "@/components/ui/button"
import { Dropdown, DropdownItem } from "@/components/ui/dropdown-menu"
import { ToolButton, Tooltip } from "@/components/ui/tooltip"
import { ComparisonSides, EvidenceSection } from "@/features/findings/evidence-tree"
import { FindingComposer } from "@/features/findings/finding-composer"
import { FindingTimeline } from "@/features/findings/finding-timeline"
import { ResolveModal } from "@/features/findings/resolve-modal"
import { useShell } from "@/features/shell/workbench-layout"
import { copyToClipboard } from "@/lib/clipboard"
import { useUiStore } from "@/store/ui"

export function FindingDetail({ ticketId, mode, isNarrow, onBack }: { ticketId: string; mode: "inbox" | "all"; isNarrow: boolean; onBack: () => void }) {
  const { statusIndicator } = useShell()
  const ticketQuery = useApiQuery("getTicket", { params: { ticketId } })
  const traceQuery = useApiQuery("getTicketTrace", { params: { ticketId } })
  const markFindings = useApiMutation("markFindings")
  const { mutate: markRead } = markFindings

  const pushInspect = useUiStore(state => state.pushInspect)
  const showToast = useUiStore(state => state.showToast)

  const scrollRef = useRef<HTMLDivElement>(null)
  const autoMarkedRef = useRef(false)
  const [draft, setDraft] = useState("")
  const [resolveOpen, setResolveOpen] = useState(false)

  const ticket = ticketQuery.data
  const isRead = ticket?.finding.isRead

  // Opening a finding marks nothing on the server; explicitly mark as read once on open.
  useEffect(() => {
    if (isRead === false && !autoMarkedRef.current) {
      autoMarkedRef.current = true
      markRead({ body: { ticketIds: [ticketId], read: true } })
    }
  }, [isRead, markRead, ticketId])

  const handleCopy = async (text: string, label: string) => {
    const ok = await copyToClipboard(text)
    showToast(ok ? `Copied ${label}` : "Unable to copy in this environment")
  }

  const handleToggleRead = () => {
    if (!ticket) return
    const nextRead = !ticket.finding.isRead
    autoMarkedRef.current = true
    markFindings.mutate(
      { body: { ticketIds: [ticket.finding.id], read: nextRead } },
      {
        onSuccess: () => {
          showToast(nextRead ? `Marked ${ticket.finding.displayId} as read` : `Marked ${ticket.finding.displayId} as unread`)
        },
      },
    )
  }

  return (
    <article className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
      {/* Top detail action bar */}
      <header className="flex min-h-[var(--bar)] flex-none items-center gap-2 border-b border-hairline-subtle bg-background px-5 py-2 text-[0.8125rem] text-muted-foreground">
        {isNarrow && <ToolButton icon={ChevronLeft} label="Back to list" onClick={onBack} />}
        {!isNarrow && (
          <>
            {mode === "inbox" ? (
              <Inbox aria-hidden="true" className="size-4 flex-none" strokeWidth={1.8} />
            ) : (
              <LayoutList aria-hidden="true" className="size-4 flex-none" strokeWidth={1.8} />
            )}
            <span>{mode === "inbox" ? "Inbox" : "All findings"}</span>
            <ChevronRight aria-hidden="true" className="size-3.5 flex-none" />
          </>
        )}

        {ticket && (
          <Tooltip content="Copy display ID">
            <button
              type="button"
              onClick={() => void handleCopy(ticket.finding.displayId, ticket.finding.displayId)}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-[5px] px-1.5 py-1 font-mono text-[0.8125rem] font-medium text-secondary-text transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
            >
              <span>{ticket.finding.displayId}</span>
              <Copy aria-hidden="true" className="size-3 text-muted-foreground" />
            </button>
          </Tooltip>
        )}

        <div className="ml-auto flex items-center gap-1">
          {ticket && (
            <>
              <Tooltip content={ticket.finding.isRead ? "Mark as unread for yourself" : "Mark as read for yourself"}>
                <Button variant={ticket.finding.isRead ? "ghost" : "secondary"} size="sm" disabled={markFindings.isPending} onClick={handleToggleRead}>
                  {ticket.finding.isRead ? <Mail aria-hidden="true" className="size-3.5" /> : <MailOpen aria-hidden="true" className="size-3.5" />}
                  <span>{ticket.finding.isRead ? "Mark unread" : "Mark read"}</span>
                </Button>
              </Tooltip>

              <Dropdown
                align="end"
                triggerTooltip="More actions"
                trigger={
                  <button
                    type="button"
                    aria-label="More actions"
                    className="inline-flex size-[30px] cursor-pointer items-center justify-center rounded-[6px] text-muted-foreground hover:bg-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
                  >
                    <Ellipsis aria-hidden="true" className="size-[18px]" />
                  </button>
                }
              >
                <DropdownItem icon={Copy} onSelect={() => void handleCopy(`${ticket.finding.displayId} ${ticket.finding.question}`, "question")}>
                  Copy question
                </DropdownItem>
                <DropdownItem onSelect={() => pushInspect({ type: "analysis", operationId: ticket.judgment.operationId, ticketId: ticket.finding.id })}>
                  Inspect analysis ({ticket.judgment.displayId})
                </DropdownItem>
              </Dropdown>
            </>
          )}
          {statusIndicator}
        </div>
      </header>

      {/* Main scrollable paper */}
      <div ref={scrollRef} className="bl-scroll min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        <div className="mx-auto w-full max-w-[calc(804px+2*var(--pad))] px-[var(--pad)] pt-8 pb-14">
          <ApiErrorBanner error={ticketQuery.error ?? markFindings.error} onRetry={() => void ticketQuery.refetch()} className="mb-4" />

          {ticketQuery.isLoading && !ticket && (
            <div className="flex items-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              <span>Loading finding…</span>
            </div>
          )}

          {ticket && (
            <>
              {/* Eyebrow metadata */}
              <div className="mb-3 flex flex-wrap items-center gap-2">
                {mode !== "inbox" && (
                  <>
                    <DeliveryBadge delivery={ticket.finding.delivery} />
                    <span aria-hidden="true" className="text-muted-foreground/55">
                      ·
                    </span>
                  </>
                )}
                <ClassificationBadge classification={ticket.finding.classification} />
                {ticket.finding.status === FindingStatus.Resolved && (
                  <>
                    <span aria-hidden="true" className="text-muted-foreground/55">
                      ·
                    </span>
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-green">
                      <Lock aria-hidden="true" className="size-3" />
                      Resolved
                    </span>
                  </>
                )}
                {ticket.finding.topics.length > 0 && (
                  <>
                    <span aria-hidden="true" className="text-muted-foreground/55">
                      ·
                    </span>
                    {ticket.finding.topics.map(topic => (
                      <Link
                        key={topic.id}
                        to="/findings"
                        search={{ topic: topic.id }}
                        className="inline-flex min-h-7 items-center gap-1 rounded-[6px] px-1.5 py-0.5 text-[0.8125rem] text-secondary-text transition-colors hover:bg-hover hover:text-purple"
                      >
                        <Hash aria-hidden="true" className="size-3.5 text-muted-foreground" />
                        <span>{topic.name}</span>
                      </Link>
                    ))}
                  </>
                )}
              </div>

              {/* Question (the canonical title — no invented short title) */}
              <h1 className="text-[clamp(1.375rem,1.7vw,1.625rem)] font-semibold leading-[1.45] tracking-[-0.022em] text-foreground">
                {ticket.finding.question}
              </h1>

              {/* Rationale paragraph */}
              {ticket.reason && <p className="mt-3 text-[0.9375rem] leading-[1.68] text-secondary-text">{ticket.reason}</p>}

              {/* Side-by-side comparison for differences */}
              <ComparisonSides ticket={ticket} />

              {/* Causal evidence tree */}
              <EvidenceSection ticket={ticket} trace={traceQuery.data} />

              {/* Timeline (published, discussion turns, resolution, later reuse) */}
              <FindingTimeline ticket={ticket} trace={traceQuery.data} />

              {/* Discussion & resolve composer (hidden once resolved) */}
              {ticket.canComment && (
                <FindingComposer
                  ticket={ticket}
                  draft={draft}
                  onDraftChange={setDraft}
                  onOpenResolve={() => setResolveOpen(true)}
                  onCommentPosted={() => {
                    requestAnimationFrame(() => {
                      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
                    })
                  }}
                />
              )}

              {/* One-time resolution confirmation modal */}
              {ticket.canComment && resolveOpen && (
                <ResolveModal
                  ticket={ticket}
                  initialConclusion={draft.trim()}
                  open={resolveOpen}
                  onOpenChange={setResolveOpen}
                  onResolved={() => setDraft("")}
                />
              )}
            </>
          )}
        </div>
      </div>
    </article>
  )
}

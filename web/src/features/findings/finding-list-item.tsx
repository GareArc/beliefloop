import { Classification, ReviewDelivery } from "@beliefloop/contracts"
import { type FindingSummary, FindingStatus, ProcessingState } from "@beliefloop/contracts/http"
import { AlertCircle, BellOff, BellRing, CircleCheck, Clock3, Info, MessageSquare } from "lucide-react"
import { RelativeTime } from "@/components/domain/relative-time"
import { cn } from "@/lib/utils"

function getStatusPill(finding: FindingSummary) {
  if (finding.status !== FindingStatus.Resolved) return null
  if (finding.processing === ProcessingState.Failed) {
    return { label: "Failed", icon: AlertCircle, className: "text-conflict font-semibold" }
  }
  if (finding.processing === ProcessingState.Pending) {
    return { label: "Processing", icon: Clock3, className: "text-purple" }
  }
  if (finding.processing === ProcessingState.Empty) {
    return { label: "No new belief", icon: Info, className: "text-muted-foreground" }
  }
  return { label: "Resolved", icon: CircleCheck, className: "text-muted-foreground" }
}

export function FindingListItem({
  finding,
  mode,
  selected,
  onSelect,
}: {
  finding: FindingSummary
  mode: "inbox" | "all"
  selected: boolean
  onSelect: () => void
}) {
  const isInbox = mode === "inbox"
  const isPriority = finding.delivery === ReviewDelivery.Notify
  const statusPill = getStatusPill(finding)
  const StatusIcon = statusPill?.icon
  const topicNames = finding.topics.map(t => t.name)

  return (
    <button
      id={`finding-item-${finding.id}`}
      type="button"
      role="option"
      aria-selected={selected}
      data-ticket={finding.id}
      data-read={finding.isRead}
      onClick={onSelect}
      className={cn(
        "flex w-full min-w-0 cursor-pointer flex-col gap-1.5 rounded-[6px] px-3 py-[11px] text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus)]",
        selected ? "bg-[var(--item-selected)]" : "hover:bg-[var(--item-hover)]",
      )}
    >
      <span className="flex w-full min-w-0 items-start gap-2">
        {isInbox ? (
          <span className="mt-0.5 inline-flex min-h-[18px] w-[15px] flex-none items-center justify-center" title={finding.isRead ? "Read" : "Unread"}>
            <span
              aria-hidden="true"
              className={cn(
                "block size-2 rounded-full",
                finding.isRead ? "bg-transparent shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--muted-foreground)_45%,transparent)]" : "bg-primary",
              )}
            />
          </span>
        ) : (
          <span
            className={cn(
              "mt-0.5 inline-flex min-h-[18px] w-[15px] flex-none items-center justify-center",
              isPriority && !finding.isRead ? "text-purple" : "text-muted-foreground",
            )}
            title={isPriority ? (finding.isRead ? "Priority · Read" : "Priority · Unread") : "Ordinary"}
          >
            {isPriority ? (
              <BellRing aria-hidden="true" className="size-3.5" strokeWidth={1.8} />
            ) : (
              <BellOff aria-hidden="true" className="size-3.5" strokeWidth={1.8} />
            )}
          </span>
        )}

        <span
          className={cn(
            "line-clamp-2 min-w-0 flex-1 text-sm leading-snug tracking-[-0.01em]",
            selected ? "font-semibold text-foreground" : finding.isRead && isInbox ? "font-normal text-secondary-text" : "font-medium text-foreground",
          )}
        >
          {finding.question}
        </span>

        {statusPill && StatusIcon && (
          <span className={cn("mt-0.5 ml-1 inline-flex flex-none items-center gap-1 whitespace-nowrap text-xs font-medium", statusPill.className)}>
            <StatusIcon
              aria-hidden="true"
              className={cn("size-3 flex-none", finding.processing === ProcessingState.Admitted && "text-green")}
              strokeWidth={1.9}
            />
            <span>{statusPill.label}</span>
          </span>
        )}
      </span>

      <span className="flex w-full min-w-0 items-center gap-2.5 pl-[23px] text-xs leading-snug text-muted-foreground">
        <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate">
          {!isInbox && (
            <>
              <span className={cn("flex-none font-semibold", finding.classification === Classification.Difference ? "text-difference" : "text-purple")}>
                {finding.classification === Classification.Difference ? "Difference" : "Open question"}
              </span>
              <span aria-hidden="true" className="opacity-55">
                ·
              </span>
            </>
          )}
          <span className="truncate">{topicNames.length > 0 ? topicNames.join(" · ") : "No topic"}</span>
        </span>

        <span className="ml-auto inline-flex flex-none items-center gap-2 tabular-nums">
          {finding.commentCount > 0 && (
            <span className="inline-flex items-center gap-0.5 text-muted-foreground" aria-label={`${finding.commentCount} comments`}>
              <MessageSquare aria-hidden="true" className="size-3" strokeWidth={1.8} />
              <span>{finding.commentCount}</span>
            </span>
          )}
          <RelativeTime value={finding.publishedAt} mode={isInbox ? "relative" : "calendar"} compact inButton />
        </span>
      </span>
    </button>
  )
}

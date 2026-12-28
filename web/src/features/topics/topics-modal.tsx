import type { TopicSummary } from "@contracts/http"
import { useNavigate } from "@tanstack/react-router"
import { Hash, Loader2, Pin, PinOff, Search, X } from "lucide-react"
import { useState } from "react"
import { useApiMutation, usePagedApiQuery } from "@/api/hooks"
import { ApiErrorBanner } from "@/components/domain/api-error-banner"
import { Button } from "@/components/ui/button"
import { Modal, ModalBody } from "@/components/ui/dialog"
import { EmptyState } from "@/components/ui/empty-state"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

function TopicRow({ topic, isPending, onSelect, onTogglePin }: { topic: TopicSummary; isPending: boolean; onSelect: () => void; onTogglePin: () => void }) {
  return (
    <div className="flex items-center gap-2 rounded-[8px] px-2 py-1.5 transition-colors hover:bg-[var(--item-hover)]">
      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 rounded-[6px] px-1.5 py-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
      >
        <Hash aria-hidden="true" className="mt-0.5 size-4 flex-none text-icon" strokeWidth={1.8} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-2">
            <strong className="truncate text-sm font-semibold text-foreground">{topic.name}</strong>
            {topic.unreadPriority > 0 && (
              <span className="flex-none rounded-full bg-accent px-1.5 py-0.5 text-[11px] font-semibold text-purple tabular-nums">
                {topic.unreadPriority} unread
              </span>
            )}
          </span>
          {topic.description && <span className="line-clamp-1 text-xs text-secondary-text">{topic.description}</span>}
          <span className="text-xs text-muted-foreground tabular-nums">
            {topic.findings} {topic.findings === 1 ? "finding" : "findings"}
            <span aria-hidden="true" className="mx-1.5 opacity-55">
              ·
            </span>
            {topic.beliefs.active} active {topic.beliefs.active === 1 ? "belief" : "beliefs"}
            {topic.beliefs.retired > 0 && (
              <>
                <span aria-hidden="true" className="mx-1.5 opacity-55">
                  ·
                </span>
                {topic.beliefs.retired} retired
              </>
            )}
          </span>
        </span>
      </button>

      <Button
        size="sm"
        variant={topic.isPinned ? "secondary" : "ghost"}
        aria-pressed={topic.isPinned}
        disabled={isPending}
        onClick={onTogglePin}
        className={cn("flex-none", !topic.isPinned && "text-secondary-text")}
      >
        {isPending ? (
          <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
        ) : topic.isPinned ? (
          <PinOff aria-hidden="true" className="size-3.5" />
        ) : (
          <Pin aria-hidden="true" className="size-3.5" />
        )}
        <span>{topic.isPinned ? "Unpin" : "Pin"}</span>
      </Button>
    </div>
  )
}

export function TopicsModal() {
  const navigate = useNavigate()
  const activeModal = useUiStore(state => state.activeModal)
  const setActiveModal = useUiStore(state => state.setActiveModal)
  const showToast = useUiStore(state => state.showToast)

  const open = activeModal === "topics"
  const [searchText, setSearchText] = useState("")
  const [pendingTopicId, setPendingTopicId] = useState<string | null>(null)

  const trimmed = searchText.trim()
  const topicsQuery = usePagedApiQuery("listTopics", { query: { text: trimmed || undefined, limit: 30 } }, { enabled: open, keepPrevious: true })
  const pinMutation = useApiMutation("pinTopic")

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setSearchText("")
      setActiveModal(null)
    }
  }

  const handleSelectTopic = (topic: TopicSummary) => {
    setSearchText("")
    setActiveModal(null)
    void navigate({ to: "/findings", search: { topic: topic.id } })
  }

  const handleTogglePin = (topic: TopicSummary) => {
    const nextPinned = !topic.isPinned
    setPendingTopicId(topic.id)
    pinMutation.mutate(
      { params: { topicId: topic.id }, body: { pinned: nextPinned } },
      {
        onSuccess: () => showToast(nextPinned ? `Pinned #${topic.name}` : `Unpinned #${topic.name}`),
        onError: error => showToast(error.message),
        onSettled: () => setPendingTopicId(null),
      },
    )
  }

  const items = topicsQuery.items ?? []
  const total = topicsQuery.first?.total

  return (
    <Modal
      open={open}
      onOpenChange={handleOpenChange}
      title={
        <span className="inline-flex items-center gap-2">
          <span>All topics</span>
          {total !== undefined && <span className="rounded-full bg-inset px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">{total}</span>}
        </span>
      }
      description="Browse active topics, pin favorites to the sidebar, or filter findings by topic."
    >
      {/* Search bar */}
      <div className="flex-none border-b border-hairline-subtle px-6 pt-2 pb-3">
        <div className="relative flex items-center">
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 size-4 text-icon" />
          <input
            data-initial=""
            type="search"
            value={searchText}
            onChange={event => setSearchText(event.target.value)}
            placeholder="Filter topics by name..."
            aria-label="Filter topics by name"
            className="w-full rounded-[var(--radius)] bg-input py-2 pr-8 pl-9 text-sm text-foreground placeholder:text-muted-foreground outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
          />
          {searchText && (
            <button
              type="button"
              aria-label="Clear topic filter"
              onClick={() => setSearchText("")}
              className="absolute right-2 inline-flex size-6 cursor-pointer items-center justify-center rounded text-icon hover:bg-hover hover:text-foreground"
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      <ModalBody className="px-4 py-3">
        {topicsQuery.error && (
          <div className="mb-3 px-2">
            <ApiErrorBanner error={topicsQuery.error} onRetry={() => void topicsQuery.refetch()} />
          </div>
        )}

        {topicsQuery.isLoading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            <span>Loading topics...</span>
          </div>
        ) : items.length > 0 ? (
          <div className="flex flex-col gap-0.5">
            {items.map(topic => (
              <TopicRow
                key={topic.id}
                topic={topic}
                isPending={pendingTopicId === topic.id && pinMutation.isPending}
                onSelect={() => handleSelectTopic(topic)}
                onTogglePin={() => handleTogglePin(topic)}
              />
            ))}

            {topicsQuery.hasNextPage && (
              <div className="flex justify-center pt-3">
                <Button variant="ghost" size="sm" disabled={topicsQuery.isFetchingNextPage} onClick={() => void topicsQuery.fetchNextPage()}>
                  {topicsQuery.isFetchingNextPage ? "Loading more..." : "Load more topics"}
                </Button>
              </div>
            )}
          </div>
        ) : trimmed ? (
          <EmptyState icon={Hash} title="No matching topics" description={`No active topic matched "${trimmed}".`}>
            <Button variant="ghost" size="sm" onClick={() => setSearchText("")}>
              Clear filter
            </Button>
          </EmptyState>
        ) : (
          <EmptyState
            icon={Hash}
            title="No active topics yet"
            description="Only active topics appear here. A topic becomes active automatically once at least two published findings belong to it."
          />
        )}
      </ModalBody>
    </Modal>
  )
}

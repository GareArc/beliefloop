import { Classification, ReviewDelivery } from "@contracts"
import { FindingStatus } from "@contracts/http"
import { BellOff, BellRing, Calendar, CircleCheck, CircleHelp, EqualNot, Hash, ListFilter, Mail, MailOpen, MessageSquare, UserRound, X } from "lucide-react"
import { Popover } from "radix-ui"
import { useState } from "react"
import { useApiQuery, useViewer } from "@/api/hooks"
import {
  CLASSIFICATION_LABELS,
  countActiveFilterDimensions,
  DELIVERY_LABELS,
  FINDING_STATUS_LABELS,
  type FindingsViewFilters,
} from "@/features/findings/finding-filters"
import { cn } from "@/lib/utils"

function OptionPill({
  selected,
  icon: Icon,
  iconClassName,
  label,
  onClick,
}: {
  selected: boolean
  icon?: React.ComponentType<{ className?: string }>
  iconClassName?: string
  label: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        "inline-flex min-h-7 cursor-pointer items-center gap-1.5 rounded-[6px] border px-2.5 py-1 text-xs whitespace-nowrap transition-colors duration-150",
        selected
          ? "border-[color-mix(in_srgb,var(--primary)_40%,transparent)] bg-selected font-semibold text-purple"
          : "border-hairline bg-background font-normal text-secondary-text hover:border-hairline-strong hover:bg-hover hover:text-foreground",
      )}
    >
      {Icon && <Icon className={cn("size-3.5 flex-none", selected ? "text-purple" : (iconClassName ?? "text-muted-foreground"))} />}
      <span>{label}</span>
    </button>
  )
}

export function FindingFilterPopover({
  filters,
  onChange,
  onClearDimensions,
}: {
  filters: FindingsViewFilters
  onChange: (patch: Partial<FindingsViewFilters>) => void
  onClearDimensions: () => void
}) {
  const [open, setOpen] = useState(false)
  const { data: directory } = useApiQuery("listMembers")
  const activeCount = countActiveFilterDimensions(filters)

  const allPeople = [
    ...(directory?.members ?? []).map(m => ({ id: m.id, name: m.name, meta: m.isActive ? m.title : "Disabled" })),
    ...(directory?.historical ?? []).map(h => ({ id: h.id, name: h.name, meta: "Historical" })),
  ]

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={activeCount > 0 ? `Filters (${activeCount} active)` : "Filters"}
          title="Filter findings"
          className={cn(
            "inline-flex h-[30px] flex-none cursor-pointer items-center justify-center gap-1.5 rounded-[6px] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
            activeCount > 0 ? "bg-selected px-2 text-purple hover:bg-accent" : "w-[30px] text-muted-foreground hover:bg-hover hover:text-foreground",
          )}
        >
          <ListFilter aria-hidden="true" className="size-4" strokeWidth={1.8} />
          {activeCount > 0 && <span className="text-xs font-semibold tabular-nums">{activeCount}</span>}
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          collisionPadding={10}
          className="z-120 flex max-h-[min(520px,calc(100dvh-100px))] w-[min(340px,calc(100vw-16px))] flex-col overflow-hidden rounded-[10px] border border-hairline bg-card text-foreground shadow-[var(--shadow-float)] animate-[bl-appear_var(--motion)_ease-out]"
        >
          <div className="flex min-h-9 flex-none items-center justify-between border-b border-hairline-subtle px-3 py-2">
            <span className="text-xs font-semibold text-secondary-text">Filter findings</span>
            {activeCount > 0 && (
              <button
                type="button"
                onClick={onClearDimensions}
                className="cursor-pointer rounded-[5px] px-1.5 py-0.5 text-xs font-medium text-purple hover:bg-hover"
              >
                Reset
              </button>
            )}
          </div>

          <div className="bl-scroll flex flex-1 flex-col gap-3.5 overflow-y-auto p-3">
            {/* Delivery */}
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-muted-foreground">Delivery</div>
              <div className="flex flex-wrap gap-1.5">
                <OptionPill
                  selected={filters.delivery === ReviewDelivery.Notify}
                  icon={BellRing}
                  iconClassName="text-purple"
                  label="Priority"
                  onClick={() => onChange({ delivery: filters.delivery === ReviewDelivery.Notify ? undefined : ReviewDelivery.Notify })}
                />
                <OptionPill
                  selected={filters.delivery === ReviewDelivery.Board}
                  icon={BellOff}
                  label="Ordinary"
                  onClick={() => onChange({ delivery: filters.delivery === ReviewDelivery.Board ? undefined : ReviewDelivery.Board })}
                />
              </div>
            </div>

            {/* Classification */}
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-muted-foreground">Classification</div>
              <div className="flex flex-wrap gap-1.5">
                <OptionPill
                  selected={filters.classification === Classification.Difference}
                  icon={EqualNot}
                  iconClassName="text-difference"
                  label="Difference"
                  onClick={() => onChange({ classification: filters.classification === Classification.Difference ? undefined : Classification.Difference })}
                />
                <OptionPill
                  selected={filters.classification === Classification.OpenQuestion}
                  icon={CircleHelp}
                  iconClassName="text-purple"
                  label="Open question"
                  onClick={() => onChange({ classification: filters.classification === Classification.OpenQuestion ? undefined : Classification.OpenQuestion })}
                />
              </div>
            </div>

            {/* Status */}
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-muted-foreground">Status</div>
              <div className="flex flex-wrap gap-1.5">
                <OptionPill
                  selected={filters.status === FindingStatus.Open}
                  icon={MessageSquare}
                  label="Open"
                  onClick={() => onChange({ status: filters.status === FindingStatus.Open ? undefined : FindingStatus.Open })}
                />
                <OptionPill
                  selected={filters.status === FindingStatus.Resolved}
                  icon={CircleCheck}
                  iconClassName="text-green"
                  label="Resolved"
                  onClick={() => onChange({ status: filters.status === FindingStatus.Resolved ? undefined : FindingStatus.Resolved })}
                />
              </div>
            </div>

            {/* Read state & Untagged */}
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-muted-foreground">Read state & topics</div>
              <div className="flex flex-wrap gap-1.5">
                <OptionPill
                  selected={filters.unread === true}
                  icon={Mail}
                  iconClassName="text-purple"
                  label="Unread"
                  onClick={() => onChange({ unread: filters.unread === true ? undefined : true })}
                />
                <OptionPill
                  selected={filters.unread === false}
                  icon={MailOpen}
                  label="Read"
                  onClick={() => onChange({ unread: filters.unread === false ? undefined : false })}
                />
                <OptionPill
                  selected={Boolean(filters.untagged)}
                  icon={Hash}
                  label="No topic"
                  onClick={() => onChange({ untagged: filters.untagged ? undefined : true, topic: filters.untagged ? filters.topic : undefined })}
                />
              </div>
            </div>

            {/* Participant (active + disabled + historical) */}
            {allPeople.length > 0 && (
              <div className="space-y-1.5">
                <label htmlFor="filter-participant" className="block text-xs font-medium text-muted-foreground">
                  Participant
                </label>
                <select
                  id="filter-participant"
                  value={filters.participant ?? ""}
                  onChange={event => onChange({ participant: event.target.value || undefined })}
                  className="w-full rounded-[var(--radius)] bg-input px-2.5 py-1.5 text-xs text-foreground outline-none focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
                >
                  <option value="">Any person</option>
                  {allPeople.map(person => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                      {person.meta ? ` (${person.meta})` : ""}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Published date range */}
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-muted-foreground">Published date (UTC)</div>
              <div className="grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                  <span>From</span>
                  <input
                    type="date"
                    value={filters.fromDate}
                    onChange={event => onChange({ fromDate: event.target.value })}
                    className="w-full rounded-[var(--radius)] bg-input px-2 py-1 text-xs text-foreground outline-none focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
                  />
                </label>
                <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
                  <span>To</span>
                  <input
                    type="date"
                    value={filters.toDate}
                    onChange={event => onChange({ toDate: event.target.value })}
                    className="w-full rounded-[var(--radius)] bg-input px-2 py-1 text-xs text-foreground outline-none focus-visible:outline-2 focus-visible:outline-[var(--focus)]"
                  />
                </label>
              </div>
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function ActiveFilterChips({
  filters,
  onChange,
  onClearAll,
}: {
  filters: FindingsViewFilters
  onChange: (patch: Partial<FindingsViewFilters>) => void
  onClearAll: () => void
}) {
  const { nameOf } = useViewer()
  const topicQuery = useApiQuery("getTopic", { params: { topicId: filters.topic ?? "" } }, { enabled: Boolean(filters.topic) })

  const chips: Array<{ key: string; label: string; icon?: React.ComponentType<{ className?: string }>; onRemove: () => void }> = []

  if (filters.topic) {
    chips.push({
      key: "topic",
      label: topicQuery.data?.name ?? filters.topic,
      icon: Hash,
      onRemove: () => onChange({ topic: undefined }),
    })
  }
  if (filters.delivery) {
    chips.push({
      key: "delivery",
      label: `Delivery: ${DELIVERY_LABELS[filters.delivery]}`,
      onRemove: () => onChange({ delivery: undefined }),
    })
  }
  if (filters.classification) {
    chips.push({
      key: "classification",
      label: `Class: ${CLASSIFICATION_LABELS[filters.classification]}`,
      onRemove: () => onChange({ classification: undefined }),
    })
  }
  if (filters.status) {
    chips.push({
      key: "status",
      label: `Status: ${FINDING_STATUS_LABELS[filters.status]}`,
      onRemove: () => onChange({ status: undefined }),
    })
  }
  if (filters.unread !== undefined) {
    chips.push({
      key: "unread",
      label: filters.unread ? "Unread only" : "Read only",
      onRemove: () => onChange({ unread: undefined }),
    })
  }
  if (filters.untagged) {
    chips.push({
      key: "untagged",
      label: "No topic",
      onRemove: () => onChange({ untagged: undefined }),
    })
  }
  if (filters.participant) {
    chips.push({
      key: "participant",
      label: nameOf(filters.participant),
      icon: UserRound,
      onRemove: () => onChange({ participant: undefined }),
    })
  }
  if (filters.fromDate || filters.toDate) {
    chips.push({
      key: "date",
      label: `${filters.fromDate || "…"} → ${filters.toDate || "…"}`,
      icon: Calendar,
      onRemove: () => onChange({ fromDate: "", toDate: "" }),
    })
  }
  if (filters.text.trim()) {
    chips.push({
      key: "text",
      label: `"${filters.text.trim()}"`,
      onRemove: () => onChange({ text: "" }),
    })
  }

  if (chips.length === 0) return null

  return (
    <div aria-label="Active filters" className="flex flex-wrap items-center gap-1.5 px-4 pb-2">
      {chips.map(chip => {
        const Icon = chip.icon
        return (
          <span
            key={chip.key}
            className="inline-flex min-h-[26px] max-w-full items-center gap-1 rounded-[6px] bg-selected py-0.5 pr-1 pl-2 text-xs font-medium text-purple"
          >
            {Icon && <Icon className="size-3 flex-none opacity-85" />}
            <span className="truncate">{chip.label}</span>
            <button
              type="button"
              aria-label={`Remove ${chip.label} filter`}
              onClick={chip.onRemove}
              className="inline-flex size-4 flex-none cursor-pointer items-center justify-center rounded-[4px] hover:bg-[color-mix(in_srgb,var(--primary)_14%,transparent)]"
            >
              <X aria-hidden="true" className="size-3" />
            </button>
          </span>
        )
      })}
      {chips.length >= 2 && (
        <button
          type="button"
          onClick={onClearAll}
          className="cursor-pointer rounded-[5px] px-1.5 py-0.5 text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground"
        >
          Clear all
        </button>
      )}
    </div>
  )
}

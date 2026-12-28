import { Classification, ReviewDelivery } from "@beliefloop/contracts"
import { FindingStatus } from "@beliefloop/contracts/http"
import { BellOff, BellRing, Calendar, CircleCheck, CircleHelp, EqualNot, Hash, ListFilter, Mail, MailOpen, MessageSquare, UserRound, X } from "lucide-react"
import { useState } from "react"
import { useApiQuery, useViewer } from "@/api/hooks"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Toggle, ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip } from "@/components/ui/tooltip"
import {
  CLASSIFICATION_LABELS,
  countActiveFilterDimensions,
  DELIVERY_LABELS,
  FINDING_STATUS_LABELS,
  type FindingsViewFilters,
} from "@/features/findings/finding-filters"
import { cn } from "@/lib/utils"

const ANY_PARTICIPANT = "__any__"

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
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip content="Filter findings">
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={activeCount > 0 ? `Filters (${activeCount} active)` : "Filters"}
            className={cn(
              "inline-flex h-[30px] flex-none cursor-pointer items-center justify-center gap-1.5 rounded-[6px] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
              activeCount > 0 ? "bg-selected px-2 text-purple hover:bg-accent" : "w-[30px] text-muted-foreground hover:bg-hover hover:text-foreground",
            )}
          >
            <ListFilter aria-hidden="true" className="size-4" strokeWidth={1.8} />
            {activeCount > 0 && <span className="text-xs font-semibold tabular-nums">{activeCount}</span>}
          </button>
        </PopoverTrigger>
      </Tooltip>

      <PopoverContent align="end" className="flex max-h-[min(520px,calc(100dvh-100px))] w-[min(340px,calc(100vw-16px))] flex-col">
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
            <ToggleGroup
              type="single"
              aria-label="Filter by delivery"
              value={filters.delivery ?? ""}
              onValueChange={next => onChange({ delivery: (next || undefined) as ReviewDelivery | undefined })}
              className="gap-1.5"
            >
              <ToggleGroupItem value={ReviewDelivery.Notify} variant="outline">
                <BellRing aria-hidden="true" className={cn("size-3.5 flex-none", filters.delivery === ReviewDelivery.Notify ? "text-purple" : "text-purple")} />
                <span>Priority</span>
              </ToggleGroupItem>
              <ToggleGroupItem value={ReviewDelivery.Board} variant="outline">
                <BellOff
                  aria-hidden="true"
                  className={cn("size-3.5 flex-none", filters.delivery === ReviewDelivery.Board ? "text-purple" : "text-muted-foreground")}
                />
                <span>Ordinary</span>
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          {/* Classification */}
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">Classification</div>
            <ToggleGroup
              type="single"
              aria-label="Filter by classification"
              value={filters.classification ?? ""}
              onValueChange={next => onChange({ classification: (next || undefined) as Classification | undefined })}
              className="gap-1.5"
            >
              <ToggleGroupItem value={Classification.Difference} variant="outline">
                <EqualNot
                  aria-hidden="true"
                  className={cn("size-3.5 flex-none", filters.classification === Classification.Difference ? "text-purple" : "text-difference")}
                />
                <span>Difference</span>
              </ToggleGroupItem>
              <ToggleGroupItem value={Classification.OpenQuestion} variant="outline">
                <CircleHelp aria-hidden="true" className="size-3.5 flex-none text-purple" />
                <span>Open question</span>
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          {/* Status */}
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">Status</div>
            <ToggleGroup
              type="single"
              aria-label="Filter by status"
              value={filters.status ?? ""}
              onValueChange={next => onChange({ status: (next || undefined) as FindingStatus | undefined })}
              className="gap-1.5"
            >
              <ToggleGroupItem value={FindingStatus.Open} variant="outline">
                <MessageSquare
                  aria-hidden="true"
                  className={cn("size-3.5 flex-none", filters.status === FindingStatus.Open ? "text-purple" : "text-muted-foreground")}
                />
                <span>Open</span>
              </ToggleGroupItem>
              <ToggleGroupItem value={FindingStatus.Resolved} variant="outline">
                <CircleCheck
                  aria-hidden="true"
                  className={cn("size-3.5 flex-none", filters.status === FindingStatus.Resolved ? "text-purple" : "text-green")}
                />
                <span>Resolved</span>
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          {/* Read state & Untagged */}
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">Read state & topics</div>
            <div className="flex flex-wrap items-center gap-1.5">
              <ToggleGroup
                type="single"
                aria-label="Filter by read state"
                value={filters.unread === true ? "unread" : filters.unread === false ? "read" : ""}
                onValueChange={next => onChange({ unread: next === "unread" ? true : next === "read" ? false : undefined })}
                className="gap-1.5"
              >
                <ToggleGroupItem value="unread" variant="outline">
                  <Mail aria-hidden="true" className="size-3.5 flex-none text-purple" />
                  <span>Unread</span>
                </ToggleGroupItem>
                <ToggleGroupItem value="read" variant="outline">
                  <MailOpen aria-hidden="true" className={cn("size-3.5 flex-none", filters.unread === false ? "text-purple" : "text-muted-foreground")} />
                  <span>Read</span>
                </ToggleGroupItem>
              </ToggleGroup>
              <Toggle
                variant="outline"
                pressed={Boolean(filters.untagged)}
                onPressedChange={pressed => onChange({ untagged: pressed ? true : undefined, topic: pressed ? undefined : filters.topic })}
              >
                <Hash aria-hidden="true" className={cn("size-3.5 flex-none", filters.untagged ? "text-purple" : "text-muted-foreground")} />
                <span>No topic</span>
              </Toggle>
            </div>
          </div>

          {/* Participant (active + disabled + historical) */}
          {allPeople.length > 0 && (
            <div className="space-y-1.5">
              <Label htmlFor="filter-participant" className="block text-xs text-muted-foreground">
                Participant
              </Label>
              <Select
                value={filters.participant ?? ANY_PARTICIPANT}
                onValueChange={next => onChange({ participant: next === ANY_PARTICIPANT ? undefined : next })}
              >
                <SelectTrigger id="filter-participant" variant="filled" size="sm">
                  <SelectValue placeholder="Any person" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ANY_PARTICIPANT}>Any person</SelectItem>
                  {allPeople.map(person => (
                    <SelectItem key={person.id} value={person.id}>
                      {person.name}
                      {person.meta ? ` (${person.meta})` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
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
      </PopoverContent>
    </Popover>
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

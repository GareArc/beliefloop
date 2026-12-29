import type { IngestionCounts } from "@beliefloop/contracts/http"
import { type ProgressPart, progressParts } from "@/features/sources/source-scope"
import { cn } from "@/lib/utils"

const TONES: Record<ProgressPart["tone"], string> = {
  neutral: "text-secondary-text",
  active: "text-purple",
  good: "text-foreground",
  bad: "font-medium text-destructive",
}

// Counts of what was accepted and what became of it. No percentage, because more can still be found.
export function IngestionSummary({
  label,
  noun,
  counts,
  isTotalKnown = true,
  className,
}: {
  label: string
  noun: [one: string, many: string]
  counts: IngestionCounts
  isTotalKnown?: boolean
  className?: string
}) {
  const parts = progressParts(counts)
  return (
    <div role="group" aria-label={label} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums", className)}>
      <span className="font-medium text-foreground">
        {counts.accepted} {counts.accepted === 1 ? noun[0] : noun[1]} accepted{isTotalKnown ? "" : " so far"}
      </span>
      {parts.map(({ key, label: name, count, tone }) => (
        <span key={key} className={TONES[tone]}>
          {count} {name}
        </span>
      ))}
      {counts.beliefs > 0 && (
        <span className="text-muted-foreground">
          {counts.beliefs} {counts.beliefs === 1 ? "Belief" : "Beliefs"} recorded
        </span>
      )}
    </div>
  )
}

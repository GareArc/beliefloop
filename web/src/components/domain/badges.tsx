import type { BeliefKind, BeliefState, Classification, Confidence, ReviewDelivery } from "@beliefloop/contracts"
import type { OperationalState, ProcessingState } from "@beliefloop/contracts/http"
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  BellOff,
  BellRing,
  BookmarkCheck,
  CheckCircle2,
  CircleCheck,
  CircleHelp,
  Clock3,
  EqualNot,
  FileCode2,
  Gauge,
  GitCompare,
  HelpCircle,
  Info,
  Loader2,
  type LucideIcon,
  PauseCircle,
  SlidersHorizontal,
} from "lucide-react"
import { cn } from "@/lib/utils"

export const BELIEF_KIND_META: Record<BeliefKind, { label: string; shortLabel: string; icon: LucideIcon; colorClass: string; softClass: string }> = {
  asserted: {
    label: "Asserted",
    shortLabel: "Asserted",
    icon: BookmarkCheck,
    colorClass: "text-asserted",
    softClass: "text-asserted bg-[color-mix(in_srgb,var(--asserted)_11%,transparent)]",
  },
  observed: {
    label: "Observed",
    shortLabel: "Observed",
    icon: FileCode2,
    colorClass: "text-observed",
    softClass: "text-observed bg-[color-mix(in_srgb,var(--observed)_11%,transparent)]",
  },
  inferred: {
    label: "Inferred",
    shortLabel: "Inferred",
    icon: GitCompare,
    colorClass: "text-inferred",
    softClass: "text-inferred bg-[color-mix(in_srgb,var(--inferred)_12%,transparent)]",
  },
}

export function KindBadge({ kind, subtle = false, pill = false, className }: { kind: BeliefKind; subtle?: boolean; pill?: boolean; className?: string }) {
  const meta = BELIEF_KIND_META[kind]
  const Icon = meta.icon
  return (
    <span
      className={cn(
        "inline-flex flex-none items-center gap-1 whitespace-nowrap font-medium",
        pill ? "rounded-[4px] px-1.5 py-0.5 text-[11px] leading-snug" : "text-[0.8125rem]",
        pill ? meta.softClass : subtle ? "text-secondary-text" : meta.colorClass,
        className,
      )}
    >
      <Icon aria-hidden="true" className={cn("flex-none", pill ? "size-3" : "size-3.5", subtle && !pill && "text-muted-foreground")} strokeWidth={1.8} />
      <span>{meta.label}</span>
    </span>
  )
}

export function BeliefStateBadge({ state, className }: { state: BeliefState; className?: string }) {
  const isRetired = state === "retired"
  return (
    <span
      className={cn(
        "inline-flex flex-none items-center gap-1 whitespace-nowrap text-[0.8125rem] font-medium",
        isRetired ? "text-retired" : "text-green",
        className,
      )}
    >
      {isRetired && <Archive aria-hidden="true" className="size-3.5 flex-none" strokeWidth={1.8} />}
      <span>{isRetired ? "Retired" : "Active"}</span>
    </span>
  )
}

const CONFIDENCE_META: Record<Confidence, { label: string; colorClass: string }> = {
  high: { label: "High confidence", colorClass: "text-green" },
  medium: { label: "Medium confidence", colorClass: "text-muted-foreground" },
  low: { label: "Low confidence", colorClass: "text-warning" },
}

export function ConfidenceBadge({ confidence, compact = false, className }: { confidence: Confidence; compact?: boolean; className?: string }) {
  const meta = CONFIDENCE_META[confidence]
  return (
    <span title={meta.label} className={cn("inline-flex flex-none items-center gap-1 whitespace-nowrap text-xs font-medium", meta.colorClass, className)}>
      <Gauge aria-hidden="true" className="size-3 flex-none" strokeWidth={1.8} />
      <span>{compact ? confidence.charAt(0).toUpperCase() + confidence.slice(1) : meta.label}</span>
    </span>
  )
}

export function DeliveryBadge({ delivery, iconOnly = false, className }: { delivery: ReviewDelivery; iconOnly?: boolean; className?: string }) {
  const isPriority = delivery === "notify"
  const label = isPriority ? "Priority" : "Ordinary"
  const Icon = isPriority ? BellRing : BellOff
  return (
    <span
      title={label}
      className={cn(
        "inline-flex flex-none items-center gap-1 whitespace-nowrap text-xs font-medium",
        isPriority ? "text-purple" : "text-muted-foreground",
        className,
      )}
    >
      <Icon aria-hidden="true" className="size-[13px] flex-none" strokeWidth={1.8} />
      {!iconOnly && <span>{label}</span>}
    </span>
  )
}

export function ClassificationBadge({ classification, className }: { classification: Classification; className?: string }) {
  const isDiff = classification === "difference"
  const Icon = isDiff ? EqualNot : CircleHelp
  return (
    <span
      className={cn("inline-flex flex-none items-center gap-1 whitespace-nowrap text-xs font-semibold", isDiff ? "text-difference" : "text-purple", className)}
    >
      <Icon aria-hidden="true" className="size-[13px] flex-none" strokeWidth={1.9} />
      <span>{isDiff ? "Difference" : "Open question"}</span>
    </span>
  )
}

const PROCESSING_META: Record<ProcessingState, { label: string; icon: LucideIcon; className: string }> = {
  pending: {
    label: "Processing",
    icon: Clock3,
    className: "text-purple bg-[color-mix(in_srgb,var(--purple)_11%,transparent)]",
  },
  admitted: {
    label: "Recorded",
    icon: CircleCheck,
    className: "text-green bg-[color-mix(in_srgb,var(--green)_11%,transparent)]",
  },
  empty: {
    label: "No new belief",
    icon: Info,
    className: "text-secondary-text bg-[color-mix(in_srgb,var(--foreground)_6%,transparent)]",
  },
  failed: {
    label: "Failed",
    icon: AlertCircle,
    className: "text-conflict bg-[color-mix(in_srgb,var(--conflict)_12%,transparent)]",
  },
}

export function ProcessingBadge({ state, className }: { state: ProcessingState; className?: string }) {
  const meta = PROCESSING_META[state]
  const Icon = meta.icon
  return (
    <span
      className={cn("inline-flex flex-none items-center gap-1 whitespace-nowrap rounded-[5px] px-1.5 py-0.5 text-xs font-semibold", meta.className, className)}
    >
      <Icon aria-hidden="true" className="size-3 flex-none" strokeWidth={1.9} />
      <span>{meta.label}</span>
    </span>
  )
}

export const OPERATIONAL_STATE_META: Record<OperationalState, { label: string; icon: LucideIcon; className: string }> = {
  unconfigured: { label: "Not configured", icon: SlidersHorizontal, className: "text-warning" },
  disabled: { label: "Disabled", icon: PauseCircle, className: "text-muted-foreground" },
  paused: { label: "Paused", icon: PauseCircle, className: "text-warning" },
  waiting: { label: "Waiting", icon: Clock3, className: "text-secondary-text" },
  running: { label: "Running", icon: Loader2, className: "text-purple" },
  idle: { label: "Idle", icon: CheckCircle2, className: "text-green" },
  degraded: { label: "Degraded", icon: AlertTriangle, className: "text-warning" },
  failed: { label: "Failed", icon: AlertCircle, className: "text-destructive" },
  unknown: { label: "Unknown", icon: HelpCircle, className: "text-muted-foreground" },
}

export function OperationalStateBadge({ state, className }: { state: OperationalState; className?: string }) {
  const meta = OPERATIONAL_STATE_META[state]
  const Icon = meta.icon
  return (
    <span className={cn("inline-flex flex-none items-center gap-1.5 whitespace-nowrap text-xs font-medium", meta.className, className)}>
      <Icon aria-hidden="true" className={cn("size-3.5 flex-none", state === "running" && "animate-spin")} strokeWidth={1.9} />
      <span>{meta.label}</span>
    </span>
  )
}

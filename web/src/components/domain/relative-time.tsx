import { useCallback, useEffect, useMemo, useState } from "react"
import { Tooltip } from "@/components/ui/tooltip"
import { useI18n } from "@/i18n"
import { formatAbsoluteTime, getDefaultTimeZone, resolveRelativeTime, resolveSafeTimeZone, type TimeDisplayMode } from "@/lib/time"
import { cn } from "@/lib/utils"
import { useUiStore } from "@/store/ui"

// Exact-boundary single-setTimeout scheduler (zero setInterval polling, 0 timers when all nodes >= 24h)
const scheduledBoundaries = new Map<(now: number) => void, number>()
const visibilitySubscribers = new Set<(now: number, tz: string) => void>()
let nextBoundaryTimer: ReturnType<typeof setTimeout> | null = null
let visibilityBound = false

function clearBoundaryTimer(): void {
  if (nextBoundaryTimer !== null) {
    clearTimeout(nextBoundaryTimer)
    nextBoundaryTimer = null
  }
}

function scheduleNextBoundary(): void {
  clearBoundaryTimer()
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return
  if (scheduledBoundaries.size === 0) return

  let earliest = Number.POSITIVE_INFINITY
  for (const ts of scheduledBoundaries.values()) {
    if (ts < earliest) earliest = ts
  }
  if (!Number.isFinite(earliest)) return

  const delay = Math.max(1000, Math.min(earliest - Date.now() + 20, 2_147_483_647))
  nextBoundaryTimer = setTimeout(() => {
    nextBoundaryTimer = null
    const now = Date.now()
    const due: Array<(now: number) => void> = []
    for (const [fn, ts] of scheduledBoundaries.entries()) {
      if (ts <= now) due.push(fn)
    }
    for (const fn of due) {
      scheduledBoundaries.delete(fn)
      fn(now)
    }
    scheduleNextBoundary()
  }, delay)
}

function onVisibilityChange(): void {
  if (typeof document === "undefined") return
  if (document.visibilityState === "hidden") {
    clearBoundaryTimer()
    return
  }
  const now = Date.now()
  const detectedTz = getDefaultTimeZone()
  for (const fn of visibilitySubscribers) fn(now, detectedTz)
  scheduleNextBoundary()
}

function bindVisibility(): void {
  if (visibilityBound || typeof document === "undefined") return
  document.addEventListener("visibilitychange", onVisibilityChange)
  visibilityBound = true
}

function unbindVisibilityIfIdle(): void {
  if (!visibilityBound || visibilitySubscribers.size > 0 || scheduledBoundaries.size > 0 || typeof document === "undefined") return
  document.removeEventListener("visibilitychange", onVisibilityChange)
  visibilityBound = false
}

export type RelativeTimeProps = {
  value: string | number | Date | null | undefined
  mode?: TimeDisplayMode
  compact?: boolean
  note?: string
  inButton?: boolean
  side?: "top" | "right" | "bottom" | "left"
  className?: string
}

export function RelativeTime({ value, mode = "relative", compact = false, note, inButton = false, side = "top", className }: RelativeTimeProps) {
  const [clock, setClock] = useState(() => ({ now: Date.now(), tz: getDefaultTimeZone() }))
  const preferredTimeZone = useUiStore(state => state.timeZone)
  const { locale } = useI18n()
  const timeZone = resolveSafeTimeZone(preferredTimeZone, clock.tz)

  const resolved = resolveRelativeTime(value, clock.now, {
    mode,
    compact,
    timeZone,
    locale,
  })
  const nextChangeAt = resolved?.nextChangeAt ?? null

  const onBoundaryTick = useCallback((now: number) => {
    setClock(prev => (prev.now === now ? prev : { ...prev, now }))
  }, [])

  const onForegroundResume = useCallback((now: number, detectedTz: string) => {
    setClock(prev => (prev.now === now && prev.tz === detectedTz ? prev : { now, tz: detectedTz }))
  }, [])

  useEffect(() => {
    if (nextChangeAt === null) {
      if (scheduledBoundaries.delete(onBoundaryTick)) {
        scheduleNextBoundary()
        unbindVisibilityIfIdle()
      }
      return
    }
    bindVisibility()
    scheduledBoundaries.set(onBoundaryTick, nextChangeAt)
    scheduleNextBoundary()
    return () => {
      scheduledBoundaries.delete(onBoundaryTick)
      scheduleNextBoundary()
      unbindVisibilityIfIdle()
    }
  }, [nextChangeAt, onBoundaryTick])

  useEffect(() => {
    bindVisibility()
    visibilitySubscribers.add(onForegroundResume)
    return () => {
      visibilitySubscribers.delete(onForegroundResume)
      unbindVisibilityIfIdle()
    }
  }, [onForegroundResume])

  const targetMs = resolved?.parsed.ms ?? null
  const absoluteLabel = useMemo(() => {
    if (targetMs === null) return ""
    return formatAbsoluteTime(targetMs, { timeZone, locale })
  }, [targetMs, timeZone, locale])

  if (!resolved) {
    return typeof value === "string" && value ? <span className={className}>{value}</span> : null
  }

  return (
    <Tooltip
      delayDuration={180}
      side={side}
      className="flex max-w-[260px] select-text flex-col gap-0.5 tabular-nums leading-snug"
      content={
        <>
          <span className="whitespace-nowrap font-medium">{absoluteLabel}</span>
          {note && <span className="text-[0.6875rem] opacity-80">{note}</span>}
        </>
      }
    >
      <time
        dateTime={resolved.parsed.iso}
        tabIndex={inButton ? undefined : 0}
        className={cn(
          "whitespace-nowrap rounded-[3px] tabular-nums transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
          className,
        )}
      >
        {resolved.label}
      </time>
    </Tooltip>
  )
}

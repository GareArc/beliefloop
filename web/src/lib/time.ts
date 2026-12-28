export type TimeDisplayMode = "relative" | "calendar"

export type ParsedTime = {
  ms: number
  iso: string
}

export type ResolvedTime = {
  label: string
  parsed: ParsedTime
  // Next UTC millisecond at which `label` changes; null for >= 24h or calendar mode (0 timers).
  nextChangeAt: number | null
}

const MINUTE_MS = 60_000
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

const rtfCache = new Map<string, Intl.RelativeTimeFormat>()
const dtfCache = new Map<string, Intl.DateTimeFormat>()

export function getDefaultTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"
  } catch {
    return "UTC"
  }
}

export function resolveSafeTimeZone(preferred: string | null | undefined, fallback: string): string {
  if (!preferred) return fallback
  try {
    return Intl.DateTimeFormat("en-US", { timeZone: preferred }).resolvedOptions().timeZone || preferred
  } catch {
    return fallback
  }
}

export function getDefaultLocale(): string {
  // UI is English-first until i18n is introduced.
  return "en-US"
}

function getRtf(locale: string, style: Intl.RelativeTimeFormatStyle): Intl.RelativeTimeFormat {
  const key = `${locale}|${style}`
  let cached = rtfCache.get(key)
  if (!cached) {
    cached = new Intl.RelativeTimeFormat(locale, { numeric: "always", style })
    rtfCache.set(key, cached)
  }
  return cached
}

function getDtf(key: string, locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  let cached = dtfCache.get(key)
  if (!cached) {
    cached = new Intl.DateTimeFormat(locale, options)
    dtfCache.set(key, cached)
  }
  return cached
}

export function parseTimestamp(value: string | number | Date | null | undefined): ParsedTime | null {
  if (value === null || value === undefined || value === "") return null
  const date = value instanceof Date ? value : new Date(value)
  const ms = date.getTime()
  if (!Number.isFinite(ms)) return null
  return { ms, iso: date.toISOString() }
}

function yearInTimeZone(ms: number, timeZone: string): string {
  const fmt = getDtf(`year|${timeZone}`, "en-US", { year: "numeric", timeZone })
  return fmt.format(ms)
}

export function formatShortCalendarDate(ms: number, nowMs: number, options: { timeZone: string; locale: string }): string {
  const sameYear = yearInTimeZone(ms, options.timeZone) === yearInTimeZone(nowMs, options.timeZone)
  const fmt = sameYear
    ? getDtf(`short-md|${options.locale}|${options.timeZone}`, options.locale, { month: "short", day: "numeric", timeZone: options.timeZone })
    : getDtf(`short-ymd|${options.locale}|${options.timeZone}`, options.locale, { year: "numeric", month: "short", day: "numeric", timeZone: options.timeZone })
  return fmt.format(ms)
}

export function formatAbsoluteTime(ms: number, options: { timeZone: string; locale: string }): string {
  const fmt = getDtf(`abs|${options.locale}|${options.timeZone}`, options.locale, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZoneName: "short",
    timeZone: options.timeZone,
  })
  return fmt.format(ms)
}

export function resolveRelativeTime(
  value: string | number | Date | null | undefined,
  nowMs: number,
  options: { mode?: TimeDisplayMode; compact?: boolean; timeZone?: string; locale?: string } = {},
): ResolvedTime | null {
  const parsed = parseTimestamp(value)
  if (!parsed) return null

  const mode = options.mode ?? "relative"
  const compact = options.compact ?? false
  const timeZone = options.timeZone ?? getDefaultTimeZone()
  const locale = options.locale ?? getDefaultLocale()

  if (mode === "calendar") {
    return {
      label: formatShortCalendarDate(parsed.ms, nowMs, { timeZone, locale }),
      parsed,
      nextChangeAt: null,
    }
  }

  const diffMs = nowMs - parsed.ms

  // Future timestamps (e.g. rate-limit `until` or `nextAttemptAt`)
  if (diffMs < -MINUTE_MS) {
    const aheadMs = -diffMs
    if (aheadMs < HOUR_MS) {
      const mins = Math.max(1, Math.ceil(aheadMs / MINUTE_MS))
      const label = getRtf(locale, compact ? "narrow" : "long").format(mins, "minute")
      return { label, parsed, nextChangeAt: parsed.ms - (mins - 1) * MINUTE_MS }
    }
    if (aheadMs < DAY_MS) {
      const hours = Math.max(1, Math.ceil(aheadMs / HOUR_MS))
      const label = getRtf(locale, compact ? "narrow" : "long").format(hours, "hour")
      return { label, parsed, nextChangeAt: parsed.ms - (hours - 1) * HOUR_MS }
    }
    return {
      label: formatShortCalendarDate(parsed.ms, nowMs, { timeZone, locale }),
      parsed,
      nextChangeAt: null,
    }
  }

  if (diffMs < MINUTE_MS) {
    return {
      label: "Just now",
      parsed,
      nextChangeAt: parsed.ms + MINUTE_MS,
    }
  }

  if (diffMs < HOUR_MS) {
    const mins = Math.floor(diffMs / MINUTE_MS)
    const label = getRtf(locale, compact ? "narrow" : "long").format(-mins, "minute")
    return {
      label,
      parsed,
      nextChangeAt: parsed.ms + (mins + 1) * MINUTE_MS,
    }
  }

  if (diffMs < DAY_MS) {
    const hours = Math.floor(diffMs / HOUR_MS)
    const label = getRtf(locale, compact ? "narrow" : "long").format(-hours, "hour")
    return {
      label,
      parsed,
      nextChangeAt: parsed.ms + (hours + 1) * HOUR_MS,
    }
  }

  return {
    label: formatShortCalendarDate(parsed.ms, nowMs, { timeZone, locale }),
    parsed,
    nextChangeAt: null,
  }
}

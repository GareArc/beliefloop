import type { IngestionCounts, IngestionProgress, RepositoryView } from "@beliefloop/contracts/http"

const DAY_MS = 24 * 60 * 60 * 1000

// What is taken in of the past. "future" takes in nothing of it.
export type HistoryChoice = "future" | "7" | "30" | "90" | "custom"
export type ScopeDraft = { choice: HistoryChoice; from: string; to: string }
export type Period = { since: string; until?: string }

export const HISTORY_CHOICES: { id: HistoryChoice; label: string }[] = [
  { id: "future", label: "Future changes only" },
  { id: "7", label: "Last 7 days" },
  { id: "30", label: "Last 30 days" },
  { id: "90", label: "Last 90 days" },
  { id: "custom", label: "Custom range" },
]

export const DEFAULT_SCOPE: ScopeDraft = { choice: "future", from: "", to: "" }

export const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10)

// The days are whole days in UTC, the first and the last one included. An empty last day means up to now.
export function periodOf({ choice, from, to }: ScopeDraft, now: number): { period: Period | null; error: string | null } {
  if (choice === "future") return { period: null, error: null }
  if (choice !== "custom") return { period: { since: new Date(now - Number(choice) * DAY_MS).toISOString() }, error: null }
  if (!from) return { period: null, error: "Choose the first day of the range." }
  const today = dayOf(now)
  if (from > today || to > today) return { period: null, error: "The range cannot lie in the future." }
  if (to && to < from) return { period: null, error: "The last day is before the first day." }
  const since = `${from}T00:00:00.000Z`
  // The present day is not over, so the range ends now.
  return { period: to && to < today ? { since, until: `${to}T23:59:59.999Z` } : { since }, error: null }
}

export function describeScope({ choice, from, to }: ScopeDraft, now: number): string {
  if (choice !== "custom") return HISTORY_CHOICES.find(({ id }) => id === choice)!.label
  if (!from) return "Custom range"
  return to && to < dayOf(now) ? `${from} to ${to} (UTC)` : `${from} until now (UTC)`
}

// `https://github.com/<owner>/<name>/pull/<number>`, or what to correct. The server checks the address again.
export function pullRequestUrlError(text: string): string | null {
  return /^https:\/\/(www\.)?github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*([/?#].*)?$/i.test(text.trim())
    ? null
    : "Paste the address of one pull request, for example https://github.com/acme/gateway/pull/123."
}

export type ProgressPart = { key: keyof IngestionCounts; label: string; count: number; tone: "neutral" | "active" | "good" | "bad" }

const PARTS: Omit<ProgressPart, "count">[] = [
  { key: "awaitingAuthorization", label: "waiting for paid-call authorization", tone: "neutral" },
  { key: "awaitingModel", label: "waiting for a model", tone: "neutral" },
  { key: "held", label: "on hold", tone: "neutral" },
  { key: "queued", label: "waiting", tone: "neutral" },
  { key: "processing", label: "being read", tone: "active" },
  { key: "retrying", label: "retrying", tone: "active" },
  { key: "admitted", label: "read with Beliefs", tone: "good" },
  { key: "empty", label: "read without Beliefs", tone: "good" },
  { key: "failed", label: "failed", tone: "bad" },
]

// The parts that hold something. Together they are everything that was accepted.
export const progressParts = (counts: IngestionCounts): ProgressPart[] =>
  PARTS.flatMap(({ key, label, tone }) => (counts[key] > 0 ? [{ key, label, tone, count: counts[key] }] : []))

// The pull requests of every repository: the workspace without its documents.
export const pullRequestCounts = ({ total, documents }: Pick<IngestionProgress, "total" | "documents">): IngestionCounts =>
  Object.fromEntries((Object.keys(total) as (keyof IngestionCounts)[]).map(key => [key, total[key] - documents[key]])) as IngestionCounts

// What an Admin has to do before anything goes on. Null if nothing waits for one.
export function blockerOf({
  paidCalls,
  isModelReady,
}: Pick<IngestionProgress, "paidCalls" | "isModelReady">): { text: string; section: "models" | "runtime"; action: string } | null {
  if (paidCalls === "awaiting_start")
    return { text: "Paid model calls have not been started. Accepted sources wait and nothing is spent.", section: "runtime", action: "Review in Runtime" }
  if (paidCalls === "paused")
    return { text: "An Admin paused paid model calls. Accepted sources wait and nothing is spent.", section: "runtime", action: "Review in Runtime" }
  if (!isModelReady) return { text: "The model that reads sources is not configured. Accepted sources wait.", section: "models", action: "Configure a model" }
  return null
}

// How a repository gets what is merged from now on.
export const followLabel = ({ continuousSync }: Pick<RepositoryView, "continuousSync">) => (continuousSync ? "Continuous sync on" : "Continuous sync off")

// What each switch does to the collection of a repository. The Beliefs stay in every case.
export const syncHint = ({ enabled }: Pick<RepositoryView, "enabled">) =>
  enabled ? "Collects what is merged from now on. Turned off, imports of the past still go on." : "Takes effect once the repository is enabled."
export const syncNote = ({ repository, enabled }: Pick<RepositoryView, "repository" | "enabled">, continuousSync: boolean) =>
  enabled
    ? continuousSync
      ? `${repository} is synced from now on`
      : `${repository} is no longer synced. Imports go on`
    : `Continuous sync is ${continuousSync ? "on" : "off"} for ${repository}, which stays disabled`
export const DISABLE_HINT = "Pauses sync and every waiting import. Beliefs stay."
export const ENABLE_HINT = "Goes on with the sync and with what waits."
export const ARCHIVE_HINT = "Disables it and hides it from the list. Beliefs stay."
export const RESTORE_HINT = "Shows it again. It stays disabled until you enable it."

import type { RepositoryView } from "../../../../contracts/http"

export type RepositoryFilter = "active" | "attention" | "archived"
export type RepositorySort = "attention" | "synced" | "name" | "prs"

export const REPOSITORY_SORT_LABELS: Record<RepositorySort, string> = {
  attention: "Needs attention first",
  synced: "Last synced",
  name: "Name (A–Z)",
  prs: "Most pull requests",
}

export function repositoryTotalPrs(repo: RepositoryView): number {
  return repo.pullRequests.admitted + repo.pullRequests.pending + repo.pullRequests.empty + repo.pullRequests.failed
}

export function repositoryNeedsAttention(repo: RepositoryView): boolean {
  return (
    repo.status.state === "failed" ||
    repo.status.state === "degraded" ||
    repo.pullRequests.failed > 0 ||
    Boolean(repo.failure) ||
    repo.access.status === "denied" ||
    repo.access.status === "not_found"
  )
}

export function repositorySummaryCounts(
  activeRepos: readonly RepositoryView[],
  archivedRepos: readonly RepositoryView[],
): { active: number; attention: number; archived: number } {
  let attention = 0
  for (const repo of activeRepos) {
    if (repositoryNeedsAttention(repo)) attention += 1
  }
  return {
    active: activeRepos.length,
    attention,
    archived: archivedRepos.length,
  }
}

const compareRepoName = (a: RepositoryView, b: RepositoryView) => a.repository.localeCompare(b.repository, undefined, { numeric: true, sensitivity: "base" })

export function filterAndSortRepositories(
  repos: readonly RepositoryView[],
  { query, onlyAttention = false, sort }: { query: string; onlyAttention?: boolean; sort: RepositorySort },
): RepositoryView[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)

  const filtered = repos.filter(repo => {
    if (onlyAttention && !repositoryNeedsAttention(repo)) return false
    if (terms.length > 0) {
      const haystack = `${repo.repository} ${repo.branch}`.toLowerCase()
      if (!terms.every(term => haystack.includes(term))) return false
    }
    return true
  })

  return filtered.toSorted((a, b) => {
    switch (sort) {
      case "name":
        return compareRepoName(a, b)
      case "prs": {
        const diff = repositoryTotalPrs(b) - repositoryTotalPrs(a)
        return diff !== 0 ? diff : compareRepoName(a, b)
      }
      case "synced": {
        const tsA = a.lastSyncedAt ? Date.parse(a.lastSyncedAt) : -1
        const tsB = b.lastSyncedAt ? Date.parse(b.lastSyncedAt) : -1
        const diff = tsB - tsA
        return diff !== 0 ? diff : compareRepoName(a, b)
      }
      case "attention": {
        const attDiff = Number(repositoryNeedsAttention(b)) - Number(repositoryNeedsAttention(a))
        if (attDiff !== 0) return attDiff
        const failedDiff = b.pullRequests.failed - a.pullRequests.failed
        if (failedDiff !== 0) return failedDiff
        return compareRepoName(a, b)
      }
    }
  })
}

export function formatDurationMs(ms: number | null): string {
  if (ms === null) return "—"
  if (ms < 1_000) return `${ms} ms`
  const seconds = ms / 1_000
  if (seconds < 60) return `${seconds.toFixed(seconds >= 10 ? 0 : 1)} s`
  const minutes = Math.floor(seconds / 60)
  const remSeconds = Math.round(seconds % 60)
  return remSeconds > 0 ? `${minutes}m ${remSeconds}s` : `${minutes}m`
}

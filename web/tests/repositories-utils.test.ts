import { describe, expect, test } from "bun:test"
import { OperationalState, RepositoryAction, type RepositoryView } from "../../contracts/http"
import {
  filterAndSortRepositories,
  formatDurationMs,
  repositoryNeedsAttention,
  repositorySummaryCounts,
  repositoryTotalPrs,
} from "../../web/src/features/sources/repositories-utils"

function makeRepo(
  overrides: Partial<RepositoryView> & {
    repository: string
    state?: OperationalState
    reason?: RepositoryView["status"]["reason"]
    accessStatus?: RepositoryView["access"]["status"]
    failedPrs?: number
    admittedPrs?: number
  },
): RepositoryView {
  return {
    repository: overrides.repository,
    url: `https://github.com/${overrides.repository}`,
    branch: overrides.branch ?? "main",
    enabled: overrides.enabled ?? true,
    archivedAt: overrides.archivedAt ?? null,
    collectFrom: "2026-01-01T00:00:00.000Z",
    access: { status: overrides.accessStatus ?? "authorized", checkedAt: "2026-01-10T00:00:00.000Z" },
    status: {
      state: overrides.state ?? OperationalState.Idle,
      reason: overrides.reason ?? "up_to_date",
      until: null,
    },
    lastSyncedAt: overrides.lastSyncedAt === undefined ? "2026-01-10T00:00:00.000Z" : overrides.lastSyncedAt,
    isSyncing: false,
    syncEverySeconds: 300,
    nextSyncAt: "2026-01-10T00:05:00.000Z",
    pausedUntil: null,
    runningPullRequests: 0,
    backfill: null,
    failure: overrides.failure ?? null,
    pullRequests: {
      admitted: overrides.admittedPrs ?? 5,
      pending: 0,
      empty: 1,
      failed: overrides.failedPrs ?? 0,
    },
    allowedActions: [RepositoryAction.Sync, RepositoryAction.CheckAccess],
  }
}

describe("repositories-utils", () => {
  const active: RepositoryView[] = [
    makeRepo({
      repository: "acme/gateway",
      admittedPrs: 12,
      failedPrs: 2,
      state: OperationalState.Degraded,
      reason: "pull_requests_failed",
      lastSyncedAt: "2026-01-12T00:00:00.000Z",
    }),
    makeRepo({ repository: "acme/docs", admittedPrs: 3, lastSyncedAt: "2026-01-14T00:00:00.000Z" }),
    makeRepo({
      repository: "acme/billing",
      admittedPrs: 0,
      accessStatus: "denied",
      state: OperationalState.Failed,
      reason: "access_refused",
      lastSyncedAt: null,
    }),
  ]
  const archived: RepositoryView[] = [makeRepo({ repository: "acme/legacy", archivedAt: "2026-01-05T00:00:00.000Z", enabled: false })]

  test("counts totals, needs-attention repositories, and PRs", () => {
    expect(repositoryTotalPrs(active[0]!)).toBe(15)
    expect(repositoryNeedsAttention(active[0]!)).toBe(true)
    expect(repositoryNeedsAttention(active[1]!)).toBe(false)
    expect(repositoryNeedsAttention(active[2]!)).toBe(true)
    expect(repositorySummaryCounts(active, archived)).toEqual({ active: 3, attention: 2, archived: 1 })
  })

  test("filters by multi-word search and attention flag", () => {
    expect(filterAndSortRepositories(active, { query: "acme gate", sort: "name" }).map(r => r.repository)).toEqual(["acme/gateway"])
    expect(filterAndSortRepositories(active, { query: "", onlyAttention: true, sort: "name" }).map(r => r.repository)).toEqual([
      "acme/billing",
      "acme/gateway",
    ])
  })

  test("sorts by attention, last synced, name, and total PRs", () => {
    expect(filterAndSortRepositories(active, { query: "", sort: "attention" }).map(r => r.repository)).toEqual([
      "acme/gateway",
      "acme/billing",
      "acme/docs",
    ])
    expect(filterAndSortRepositories(active, { query: "", sort: "synced" }).map(r => r.repository)).toEqual([
      "acme/docs",
      "acme/gateway",
      "acme/billing",
    ])
    expect(filterAndSortRepositories(active, { query: "", sort: "name" }).map(r => r.repository)).toEqual([
      "acme/billing",
      "acme/docs",
      "acme/gateway",
    ])
    expect(filterAndSortRepositories(active, { query: "", sort: "prs" }).map(r => r.repository)).toEqual([
      "acme/gateway",
      "acme/docs",
      "acme/billing",
    ])
  })

  test("formats sync durations cleanly", () => {
    expect(formatDurationMs(null)).toBe("—")
    expect(formatDurationMs(420)).toBe("420 ms")
    expect(formatDurationMs(3_420)).toBe("3.4 s")
    expect(formatDurationMs(14_200)).toBe("14 s")
    expect(formatDurationMs(74_000)).toBe("1m 14s")
  })
})

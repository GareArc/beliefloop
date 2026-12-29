import { OperationError, OperationErrorCode, type Timestamp } from "@beliefloop/contracts"
import type { Clock } from "../../shared/clock"
import type { Log } from "../../shared/log"
import {
  AccessRefused,
  AccessStatus,
  type Backfill,
  type ClaimedCollection,
  type CollectionEnd,
  type GitHubReader,
  type IntakeStore,
  type ListedPullRequest,
  RateLimited,
} from "./ports"
import { isCollected } from "./pull-request"

type Within = { from: Timestamp; until: Timestamp | null }

export type CollectionPolicy = {
  // Between two scheduled collections of one repository. It can change, so read it where it is needed.
  syncEveryMs: number
  // How far each sync reads back behind the last one. What it sees again is known by its number and stays as it is.
  overlapMs: number
  retryDelayMs: number
  // Must outlast the read of one page.
  leaseMs: number
}

export type CollectorPorts = {
  store: IntakeStore
  github: GitHubReader
  clock: Clock
  log: Log
  policy: CollectionPolicy
  stop: AbortSignal
}

export const toOperationError = (error: unknown): OperationError =>
  error instanceof OperationError
    ? error
    : new OperationError(OperationErrorCode.Unavailable, "The work stopped with an unexpected error", { cause: error })

// Earlier than any pull request.
const BEGINNING: Timestamp = "1970-01-01T00:00:00.000Z"

// Another collection owns the repository now, or it was disabled.
class ClaimLost extends Error {}

// Reads the listing of every repository that is due: with a continuous sync first what was updated since the last one, then
// the backfill that a person asked for. It records which pull requests to ingest and reads no diff.
export function createCollector({ store, github, clock, log, policy, stop }: CollectorPorts) {
  const { overlapMs, retryDelayMs, leaseMs } = policy
  const later = (ms: number) => new Date(clock.now().getTime() + ms)

  async function collect(claimed: ClaimedCollection): Promise<void> {
    const { repository, collectFrom, syncedTo, continuousSync } = claimed
    let found = 0
    const record = async (listed: ListedPullRequest[], { from, until }: Within, progress: { syncedTo?: Timestamp; backfill?: Backfill }) => {
      const merged = listed.flatMap(({ number, title, headRevision, ...rest }) =>
        isCollected(rest) && rest.mergedAt! >= from && (until === null || rest.mergedAt! <= until) ? [{ number, title, headRevision, mergedAt: rest.mergedAt! }] : [],
      )
      const added = await store.recordPage(claimed, { merged, ...progress, now: clock.now(), leaseEnd: later(leaseMs) })
      if (added === null) throw new ClaimLost()
      found += added
    }

    // A sync that is cut off starts at the first page again. Its progress counts only once the listing is read back to
    // where the last one began, so nothing between them is missed.
    const until = new Date(Date.parse(syncedTo) - overlapMs).toISOString()
    let newest = syncedTo
    for (let page = 1, done = !continuousSync; !done; page += 1) {
      stop.throwIfAborted()
      const { pullRequests, hasNext } = await github.listPullRequests(repository, page, stop)
      for (const { updatedAt } of pullRequests) if (updatedAt > newest) newest = updatedAt
      // GitHub can answer an empty page before the last one. It says nothing about how far the listing is read.
      const oldest = pullRequests.at(-1)?.updatedAt
      done = !hasNext || (oldest !== undefined && oldest < until)
      await record(pullRequests, { from: collectFrom, until: null }, done ? { syncedTo: newest } : {})
    }

    // A backfill goes on at its next page, also after a restart or a rate limit.
    let backfill = claimed.backfill
    while (backfill?.nextPage) {
      stop.throwIfAborted()
      const { pullRequests, hasNext } = await github.listPullRequests(repository, backfill.nextPage, stop)
      const oldest = pullRequests.at(-1)?.updatedAt ?? null
      const done: boolean = !hasNext || (backfill.since !== null && oldest !== null && oldest < backfill.since)
      backfill = {
        ...backfill,
        nextPage: done ? null : backfill.nextPage + 1,
        reachedBackTo: oldest ?? backfill.reachedBackTo,
        finishedAt: done ? clock.now().toISOString() : null,
      }
      await record(pullRequests, { from: backfill.since ?? BEGINNING, until: backfill.until ?? null }, { backfill })
    }
    if (found > 0) log("pull_requests_found", { repository, found })
  }

  function endOf(error: OperationError): CollectionEnd {
    const ended = { at: clock.now(), completed: false }
    if (stop.aborted) return { ...ended, nextSyncAt: clock.now(), pausedUntil: null, failure: null }
    const failure = error.toFailure()
    if (error instanceof RateLimited) return { ...ended, nextSyncAt: error.resumeAt, pausedUntil: error.resumeAt, failure }
    if (error instanceof AccessRefused) {
      const next = later(policy.syncEveryMs)
      return { ...ended, nextSyncAt: next, pausedUntil: next, access: error.status, failure }
    }
    return { ...ended, nextSyncAt: later(failure.retryable ? retryDelayMs : policy.syncEveryMs), pausedUntil: null, failure }
  }

  return {
    // Collects one repository after another until none is due.
    async collectDue(): Promise<void> {
      // A shorter interval than before applies to the present wait too.
      await store.hastenSync(later(policy.syncEveryMs))
      while (!stop.aborted) {
        const claimed = await store.claimCollection({ now: clock.now(), leaseEnd: later(leaseMs) })
        if (!claimed) return
        let end: CollectionEnd
        try {
          await collect(claimed)
          const nextSyncAt = later(policy.syncEveryMs)
          end = { at: clock.now(), completed: true, nextSyncAt, access: AccessStatus.Authorized, pausedUntil: null, failure: null }
        } catch (error) {
          if (error instanceof ClaimLost) continue
          end = endOf(toOperationError(error))
          if (end.failure) log("collection_stopped", { repository: claimed.repository, code: end.failure.code, until: end.nextSyncAt.toISOString() })
        }
        await store.endCollection(claimed, end)
      }
    },
  }
}

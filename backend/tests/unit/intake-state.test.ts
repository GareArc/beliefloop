import { describe, expect, test } from "bun:test"
import { type DocumentVersionView, INTAKE_OPERATIONS, PROCESSING_REASONS, type ProcessingReason, type PullRequestView, REPOSITORY_REASONS, type RepositoryAction, type RepositoryReason, type RepositoryView } from "@beliefloop/contracts/http"
import { EXAMPLES, INTAKE_FIXTURE, NAMED_EXAMPLES } from "@beliefloop/contracts/http/examples"
import { backfillOf, failureOf, processingStatus, repositoryActions, repositoryRefusal, repositoryStatus, retryActions, retryRefusal } from "../../src/application/intake-state"
import type { Processing, Repository } from "../../src/modules/sources"

const NOW = "2026-03-04T00:00:00.000Z"
const NEXT = "2026-03-04T00:05:00.000Z"
const PAUSE = "2026-03-04T00:10:00.000Z"
const PAST = "2026-03-03T23:59:00.000Z"
const ready = { now: NOW, isModelReady: true }
const counts = { pending: 0, admitted: 0, empty: 0, failed: 0 }
const unreachable = { code: "unavailable" as const, message: "GitHub could not be reached", retryable: true }
const [admin, member] = [{ role: "admin" as const }, { role: "member" as const }]

const base: Repository = {
  repository: "example/harbor",
  branch: "main",
  enabled: true,
  archivedAt: null,
  access: { status: "authorized", checkedAt: PAST },
  collectFrom: PAST,
  lastSyncedAt: PAST,
  isCollecting: false,
  nextSyncAt: NEXT,
  pausedUntil: null,
  failure: null,
  pullRequests: counts,
  runningPullRequests: 0,
  backfill: null,
}
const denied = { status: "denied" as const, checkedAt: PAST }
const [waiting, failed, done] = [{ ...counts, pending: 2, failed: 1 }, { ...counts, admitted: 3, failed: 1 }, { ...counts, admitted: 1 }]

type Row = [RepositoryReason, Partial<Repository>, string | null, RepositoryAction[], { isModelReady: boolean }?]
const COLLECTING: RepositoryAction[] = ["disable", "check_access", "sync", "backfill", "archive"]
const PAUSED = COLLECTING.filter(action => action !== "sync")
const ROWS: Row[] = [
  ["archived", { archivedAt: PAST, enabled: false, access: denied, pausedUntil: PAUSE, pullRequests: waiting }, null, ["restore"]],
  ["disabled", { enabled: false, access: denied, failure: unreachable, pullRequests: waiting }, null, ["enable", "check_access", "archive"]],
  ["syncing", { isCollecting: true, pullRequests: waiting, runningPullRequests: 1 }, null, COLLECTING],
  ["access_refused", { access: denied, pausedUntil: PAUSE, nextSyncAt: PAUSE, pullRequests: waiting }, PAUSE, PAUSED],
  // The check just after it was added. The first sync is due and will be refused too.
  ["access_refused", { access: { status: "not_found", checkedAt: NOW }, nextSyncAt: NOW, lastSyncedAt: null }, null, COLLECTING],
  ["rate_limited", { pausedUntil: PAUSE, failure: unreachable, pullRequests: waiting }, PAUSE, PAUSED],
  // The pause is over, and the next sync has not cleared it yet.
  ["sync_due", { pausedUntil: PAST, nextSyncAt: PAST, failure: unreachable }, null, COLLECTING],
  ["sync_failed", { failure: unreachable, pullRequests: waiting, runningPullRequests: 1 }, NEXT, COLLECTING],
  ["processing", { pullRequests: waiting, runningPullRequests: 1 }, null, COLLECTING, { isModelReady: false }],
  ["model_unconfigured", { pullRequests: waiting }, null, COLLECTING, { isModelReady: false }],
  ["processing_queued", { pullRequests: waiting }, null, COLLECTING],
  ["sync_due", { nextSyncAt: NOW, lastSyncedAt: null, access: { status: "unknown", checkedAt: null } }, null, COLLECTING],
  ["pull_requests_failed", { pullRequests: failed }, NEXT, COLLECTING],
  ["nothing_collected", {}, NEXT, COLLECTING],
  // No pull request waits, so the model holds nothing up.
  ["up_to_date", { pullRequests: done }, NEXT, COLLECTING, { isModelReady: false }],
]

test.each(ROWS)("a repository is %s", (reason, fields, until, actions, { isModelReady } = ready) => {
  const repository = { ...base, ...fields }
  const moment = { now: NOW, isModelReady }
  expect(repositoryStatus(repository, moment)).toEqual({ state: REPOSITORY_REASONS[reason], reason, until })
  expect(repositoryActions(admin, repository, moment)).toEqual(actions)
  expect(repositoryActions(member, repository, moment)).toEqual([])
})
test("every reason of a repository has a row", () => {
  expect(new Set(ROWS.map(([reason]) => reason))).toEqual(new Set(Object.keys(REPOSITORY_REASONS) as RepositoryReason[]))
})

const pending: Processing = { state: "pending", attempts: 0, operationId: null, failure: null, settledAt: null, nextAttemptAt: PAST, isRunning: false }
const retrying: Processing = { ...pending, attempts: 1, failure: unreachable, nextAttemptAt: NEXT }
const over = (state: "admitted" | "empty" | "failed"): Processing => ({ ...pending, state, settledAt: PAST, nextAttemptAt: null })
const archived = { ...base, archivedAt: PAST, enabled: false }
type ProcessingRow = [ProcessingReason, Processing, Repository | null, string | null, boolean, { isModelReady: boolean }?]
const PROCESSING_ROWS: ProcessingRow[] = [
  ["admitted", over("admitted"), base, null, false],
  ["admitted", over("admitted"), archived, null, false],
  ["empty", over("empty"), null, null, false],
  ["failed", over("failed"), null, null, true],
  // It is over, whatever became of its repository. Only the retry is held.
  ["failed", over("failed"), archived, null, false],
  ["failed", over("failed"), null, null, false, { isModelReady: false }],
  // It has a claim, so disabling its repository does not stop it.
  ["processing", { ...pending, attempts: 2, failure: unreachable, isRunning: true, nextAttemptAt: null }, { ...base, enabled: false }, null, false],
  ["archived", retrying, archived, null, false],
  ["disabled", retrying, { ...base, enabled: false }, null, false],
  ["model_unconfigured", retrying, base, null, false, { isModelReady: false }],
  ["model_unconfigured", pending, null, null, false, { isModelReady: false }],
  ["access_refused", pending, { ...base, access: denied, pausedUntil: PAUSE }, PAUSE, false],
  ["rate_limited", pending, { ...base, pausedUntil: PAUSE }, PAUSE, false],
  ["retry_scheduled", retrying, base, NEXT, true],
  ["queued", pending, null, null, false],
  ["queued", pending, { ...base, pausedUntil: PAST }, null, false],
]

test.each(PROCESSING_ROWS)("a record is %s", (reason, processing, repository, until, canRetry, { isModelReady } = ready) => {
  const moment = { now: NOW, isModelReady }
  expect(processingStatus(processing, repository, moment)).toEqual({ state: PROCESSING_REASONS[reason], reason, until })
  expect(retryActions(admin, processing, repository, moment)).toEqual(canRetry ? ["retry"] : [])
  expect(retryRefusal(processing, repository, moment) === null).toBe(canRetry)
  expect(retryActions(member, processing, repository, moment)).toEqual([])
})
test("every reason of a record has a row", () => {
  expect(new Set(PROCESSING_ROWS.map(([reason]) => reason))).toEqual(new Set(Object.keys(PROCESSING_REASONS) as ProcessingReason[]))
})

test("a refusal says what to do or until when to wait", () => {
  expect(repositoryRefusal("enable", archived, ready)).toContain("Restore it first")
  expect(repositoryRefusal("sync", { ...base, pausedUntil: PAUSE, failure: unreachable }, ready)).toContain(PAUSE)
  expect(failureOf({ ...base, access: denied })).toMatchObject({ code: "misconfigured", message: expect.stringContaining("token") })
  expect(failureOf(base)).toBeNull()
})

describe("the examples", () => {
  const answers = Object.keys(INTAKE_OPERATIONS).flatMap(name => {
    const key = name as keyof typeof INTAKE_OPERATIONS
    const named = Object.values(NAMED_EXAMPLES[key]?.responses ?? {}).map(({ value }) => value as unknown)
    return [EXAMPLES[key].response as unknown, ...named]
  })
  // Every record of a kind in any answer.
  const recordsOf = (value: unknown, field: string): object[] => {
    if (typeof value !== "object" || value === null) return []
    return [...(field in value ? [value] : []), ...Object.values(value).flatMap(inner => recordsOf(inner, field))]
  }
  // When the examples are read.
  const moment = { now: "2026-12-20T09:29:00.000Z", isModelReady: true }

  test("show the state and the actions that the server derives from the same facts", () => {
    const views = recordsOf([answers, INTAKE_FIXTURE.repositories], "allowedActions").filter(view => "collectFrom" in view) as RepositoryView[]
    expect(views.length).toBeGreaterThan(10)
    for (const view of views) {
      const repository = { ...view, branch: "main", isCollecting: view.isSyncing, nextSyncAt: view.nextSyncAt ?? moment.now } as Repository
      expect({ name: view.repository, status: view.status, allowedActions: view.allowedActions }).toEqual({ name: view.repository, status: repositoryStatus(repository, moment), allowedActions: repositoryActions(admin, repository, moment) })
      expect(view.failure).toEqual(failureOf(repository))
    }
    const records = recordsOf([answers, INTAKE_FIXTURE.pullRequests], "processing") as (PullRequestView | DocumentVersionView)[]
    expect(records.length).toBeGreaterThan(10)
    for (const { processing, status, allowedActions } of records) {
      const isRunning = status.reason === "processing"
      const facts = { ...processing, operationId: null, isRunning, nextAttemptAt: status.until }
      expect(status).toEqual(processingStatus(facts, null, moment))
      expect(allowedActions).toEqual(retryActions(admin, facts, null, moment))
      expect(processing.canRetry).toBe(allowedActions.length > 0)
    }
  })

  test("of a repository count the pull requests that the fixture lists for it", () => {
    for (const { repository, pullRequests } of INTAKE_FIXTURE.repositories) {
      const own = INTAKE_FIXTURE.pullRequests.filter(pullRequest => pullRequest.repository === repository)
      const counted = { ...counts }
      for (const { processing } of own) counted[processing.state] += 1
      expect({ repository, pullRequests }).toEqual({ repository, pullRequests: counted })
    }
  })
})

test.each<[string, string | null, boolean, number]>([
  ["waiting", null, false, 2],
  ["reading", null, true, 0],
  ["processing", PAST, false, 1],
  ["processing", PAST, true, 1],
  ["finished", PAST, false, 0],
])("a backfill is %s", (state, finishedAt, isCollecting, pending) => {
  const backfill = { since: null, startedAt: PAST, reachedBackTo: null, finishedAt, pullRequests: { ...counts, pending, failed: 1 } }
  expect(backfillOf({ ...base, isCollecting, backfill })).toEqual({ ...backfill, state: state as never })
  expect(backfillOf(base)).toBeNull()
})

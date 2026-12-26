import { and, count, desc, eq, gte, inArray, isNotNull, isNull, ne, notLike, or, type SQL, sql } from "drizzle-orm"
import { AdmissionStatus, BeliefState, OperationErrorCode, TraceEventName } from "../../../contracts"
import type { OperationalRecords, WorkFacts } from "../../application/status"
import { DeliveryState } from "../../modules/sources"
import { type InvestigatingRole, periodOf, type SeedAllowance, SeedOrigin, seedsLeft } from "../../runtime/batches"
import { REVIEW_TASK_PREFIX } from "../../runtime/candidates"
import { DispatchState } from "../../runtime/dispatch-store"
import type { Database } from "./database"
import { translated } from "./errors"
import { beliefHeads, beliefRevisions, beliefSpace } from "./schema/cognition"
import { dispatchCursor, dispatches } from "./schema/dispatch"
import { intakeDeliveries as deliveries, intakeDocuments, intakeDocumentVersions as versions, intakePullRequests as pullRequests, intakeRepositories as repositories } from "./schema/intake"
import { ticketResolutions, tickets } from "./schema/interaction"
import { seeds } from "./schema/scheduling"
import { traceEvents, traceRuns } from "./schema/trace"

type Instant = string | Date | null
const toTimestamp = (value: Instant) => (value === null ? null : new Date(value).toISOString())
const tally = (where: SQL) => sql<number>`count(*) filter (where ${where})`.mapWith(Number)
const flag = (where: SQL) => sql<boolean>`coalesce(bool_or(${where}), false)`
const earliest = (value: SQL | typeof deliveries.claimableAt, where: SQL) => sql<Instant>`min(${value}) filter (where ${where})`

// What the counts of deliveries, conclusions and tasks share. A pending row is held back, runs under a claim whose lease
// lasts, or waits. The claim of a process that died counts as waiting once its lease is over, as for whoever claims next.
type Pending = { isPending: SQL; claim: unknown; claimableAt: unknown; failure: unknown; isHeld?: SQL }
function pendingFacts({ isPending, claim, claimableAt, failure, isHeld = sql`false` }: Pending, now: Date) {
  const isRunning = sql`(${isPending} and ${claim} is not null and ${claimableAt} > ${now.toISOString()}::timestamptz)`
  const isWaiting = sql`(${isPending} and not ${isRunning} and not ${isHeld})`
  const isRetrying = sql`(${isWaiting} and ${failure} is not null)`
  return {
    waiting: tally(isWaiting),
    retrying: tally(isRetrying),
    running: tally(isRunning),
    held: tally(sql`(${isPending} and not ${isRunning} and ${isHeld})`),
    isDue: flag(sql`${isWaiting} and ${claimableAt} <= ${now.toISOString()}::timestamptz`),
    nextAttemptAt: earliest(sql`${claimableAt}`, isWaiting),
  }
}

const NOTHING: WorkFacts = { waiting: 0, retrying: 0, held: 0, running: 0, admitted: 0, empty: 0, failed: 0, isDue: false, nextAttemptAt: null, paused: 0, pausedUntil: null, retryable: 0, lastActivityAt: null }

export type OperationalRecordsOptions = { roles: InvestigatingRole[]; allowance: SeedAllowance }

// The queries behind `GET /api/status`, which every open screen polls. They count small tables and read Trace through an
// index only. A review is excluded wherever its task or its run could show, because it would tell that there is a private
// candidate. That table itself is read nowhere here.
export function createOperationalRecords({ db }: Pick<Database, "db">, { roles, allowance }: OperationalRecordsOptions): OperationalRecords {
  return {
    async intake(now) {
      const isPullRequest = sql<boolean>`${pullRequests.deliveryId} is not null`
      const isPaused = sql`(${repositories.enabled} and ${repositories.pausedUntil} > ${now.toISOString()}::timestamptz)`
      const isHeld = sql`(${isPullRequest} and (not ${repositories.enabled} or coalesce(${isPaused}, false)))`
      const isFailed = eq(deliveries.state, DeliveryState.Failed)
      // A new version of a document replaces one that failed.
      const isNewest = sql`not exists (select 1 from intake_document_versions as later where later.document = ${versions.document} and later.version > ${versions.version})`
      const pending = pendingFacts({ isPending: eq(deliveries.state, DeliveryState.Pending), claim: deliveries.claim, claimableAt: deliveries.claimableAt, failure: deliveries.failure, isHeld }, now)
      const isPausedNow = sql`(${eq(deliveries.state, DeliveryState.Pending)} and ${pullRequests.deliveryId} is not null and ${isPaused})`
      const [rows, [documents]] = await translated(() =>
        Promise.all([
          db
            .select({
              isPullRequest,
              ...pending,
              admitted: tally(eq(deliveries.state, DeliveryState.Admitted)),
              empty: tally(eq(deliveries.state, DeliveryState.Empty)),
              failed: tally(isFailed),
              retryable: tally(sql`${isFailed} and case when ${isPullRequest} then ${repositories.enabled} else ${isNewest} end`),
              paused: tally(isPausedNow),
              pausedUntil: earliest(sql`${repositories.pausedUntil}`, isPausedNow),
              lastActivityAt: sql<Instant>`max(${deliveries.settledAt})`,
            })
            .from(deliveries)
            .leftJoin(pullRequests, eq(pullRequests.deliveryId, deliveries.id))
            .leftJoin(repositories, eq(repositories.repository, pullRequests.repository))
            .leftJoin(versions, eq(versions.deliveryId, deliveries.id))
            .where(isNull(repositories.archivedAt))
            .groupBy(isPullRequest),
          db.select({ all: count(), guidance: tally(sql`${intakeDocuments.guidance}`) }).from(intakeDocuments),
        ]),
      )
      const factsOf = (kind: boolean): WorkFacts => {
        const row = rows.find(row => row.isPullRequest === kind)
        if (!row) return NOTHING
        const { isPullRequest: _, ...facts } = row
        return { ...facts, nextAttemptAt: toTimestamp(row.nextAttemptAt), pausedUntil: toTimestamp(row.pausedUntil), lastActivityAt: toTimestamp(row.lastActivityAt) }
      }
      return { documents: factsOf(false), pullRequests: factsOf(true), documentCount: documents!.all, guidanceCount: documents!.guidance }
    },

    async repositories(now) {
      const { enabled, accessStatus: access, pausedUntil, lastSyncedAt, failure, claim, nextSyncAt } = repositories
      return translated(() =>
        db
          .select({
            enabled,
            access,
            pausedUntil,
            lastSyncedAt,
            hasFailed: sql<boolean>`${failure} is not null`,
            // While it is claimed, the next time is the end of the lease, which a process that died does not outlast.
            isSyncing: sql<boolean>`(${claim} is not null and ${nextSyncAt} > ${now.toISOString()}::timestamptz)`,
          })
          .from(repositories)
          .where(isNull(repositories.archivedAt)),
      )
    },

    async conclusions(now) {
      const status = sql`${ticketResolutions.admission} ->> 'status'`
      const { admission, claim, claimableAt, lastFailure: failure, snapshot } = ticketResolutions
      const failed = tally(sql`${status} in (${AdmissionStatus.Failed}, ${AdmissionStatus.Rejected})`)
      const [row] = await translated(() =>
        db
          .select({
            ...pendingFacts({ isPending: isNull(admission), claim, claimableAt, failure }, now),
            admitted: tally(sql`${status} = ${AdmissionStatus.Admitted}`),
            empty: tally(sql`${status} = ${AdmissionStatus.Empty}`),
            failed,
            retryable: failed,
            lastActivityAt: sql<string | null>`max(${snapshot} ->> 'resolvedAt')`,
          })
          .from(ticketResolutions),
      )
      return { ...NOTHING, ...row!, nextAttemptAt: toTimestamp(row!.nextAttemptAt) }
    },

    async beliefs() {
      // The last commit wrote the last revision. A row from before version 0.6 that is not retired is Active.
      const last = sql<Instant>`(select max(${beliefRevisions.recordedAt}) from ${beliefRevisions} where ${beliefRevisions.watermark} = (select max(${beliefRevisions.watermark}) from ${beliefRevisions}))`
      const [row] = await translated(() =>
        db
          .select({ all: count(), retired: tally(eq(beliefRevisions.state, BeliefState.Retired)), last })
          .from(beliefHeads)
          .innerJoin(beliefRevisions, and(eq(beliefRevisions.beliefId, beliefHeads.beliefId), eq(beliefRevisions.revision, beliefHeads.revision))),
      )
      const { all, retired } = row!
      return { active: all - retired, retired, lastActivityAt: toTimestamp(row!.last) }
    },

    async investigation(now) {
      const isWaitingSeed = and(isNull(seeds.startedAt), inArray(seeds.role, roles))
      const isEvidence = sql`${seeds.origin} = ${SeedOrigin.Evidence}`
      const period = periodOf(now, allowance.periodMs)
      const { state, claim, claimableAt, failure } = dispatches
      const [[waiting], [started], [tasks], [failed], [news], [finished]] = await translated(() =>
        Promise.all([
          db
            .select({ beliefs: sql<number>`count(distinct (${seeds.beliefId}, ${seeds.revision}))`.mapWith(Number), evidence: tally(isEvidence), internal: tally(sql`not ${isEvidence}`) })
            .from(seeds)
            .where(isWaitingSeed),
          db.select({ all: count(), internal: tally(sql`not ${isEvidence}`) }).from(seeds).where(gte(seeds.startedAt, period.toISOString())),
          db
            .select({
              ...pendingFacts({ isPending: eq(state, DispatchState.Pending), claim, claimableAt, failure }, now),
              isRejected: flag(sql`${state} = ${DispatchState.Pending} and ${failure} ->> 'code' = ${OperationErrorCode.Misconfigured}`),
              completed: tally(eq(state, DispatchState.Completed)),
              failed: tally(eq(state, DispatchState.Failed)),
            })
            .from(dispatches)
            .where(isNull(dispatches.review)),
          // The last event of a run is its end, so this needs one row per run.
          db
            .select({ at: sql<Instant>`max(${traceEvents.timestamp})` })
            .from(dispatches)
            .innerJoin(traceRuns, eq(traceRuns.taskId, dispatches.taskId))
            .innerJoin(traceEvents, and(eq(traceEvents.runId, traceRuns.runId), eq(traceEvents.sequence, sql`${traceRuns.nextSequence} - 1`)))
            .where(and(isNull(dispatches.review), eq(state, DispatchState.Failed))),
          db.select({ hasNews: sql<boolean>`${beliefSpace.watermark} > ${dispatchCursor.watermark}` }).from(beliefSpace).innerJoin(dispatchCursor, sql`true`),
          db.select({ at: traceEvents.timestamp }).from(traceEvents).where(isNotNull(traceEvents.decidesOperation)).orderBy(desc(traceEvents.timestamp)).limit(1),
        ]),
      )
      const { isDue, isRejected, nextAttemptAt, held: _, ...counts } = tasks!
      const left = seedsLeft(allowance, started!)
      const canStart = (waiting!.evidence > 0 && left.all > 0) || (waiting!.internal > 0 && left.internal > 0)
      return {
        counts: { waitingBeliefs: waiting!.beliefs, ...counts },
        isRejected,
        isDue,
        nextAttemptAt: toTimestamp(nextAttemptAt),
        hasNews: news?.hasNews ?? false,
        heldUntil: waiting!.beliefs > 0 && !canStart ? new Date(period.getTime() + allowance.periodMs).toISOString() : null,
        lastFinishedAt: finished?.at ?? null,
        lastFailedAt: toTimestamp(failed!.at),
      }
    },

    // The conditions stand here as in the index `trace_events_model_calls`, or PostgreSQL would not use it. A call that a stop
    // cut off says nothing about the model.
    async lastModelCall() {
      const failureCode = sql<OperationErrorCode | null>`${traceEvents.data} #>> '{failure,code}'`
      const isModelCall = sql`${traceEvents.name} = ${sql.raw(`'${TraceEventName.CallEnded}'`)} and (${traceEvents.data} -> 'model') is not null`
      const [call] = await translated(() =>
        db
          .select({ at: traceEvents.timestamp, failureCode })
          .from(traceEvents)
          .innerJoin(traceRuns, eq(traceRuns.runId, traceEvents.runId))
          .where(and(isModelCall, notLike(traceRuns.taskId, `${REVIEW_TASK_PREFIX}%`), or(isNull(failureCode), ne(failureCode, OperationErrorCode.Cancelled))))
          .orderBy(desc(traceEvents.timestamp))
          .limit(1),
      )
      return call ?? null
    },

    async lastPublication() {
      const [row] = await translated(() => db.select({ at: sql<Instant>`max(${tickets.publishedAt})` }).from(tickets))
      return toTimestamp(row!.at)
    },
  }
}

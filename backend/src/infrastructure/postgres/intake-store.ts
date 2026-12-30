import { and, asc, count, desc, eq, getTableColumns, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, not, or, type SQL, sql } from "drizzle-orm"
import type { OperationFailure, Timestamp } from "@beliefloop/contracts"
import {
  AccessStatus,
  type Backfill,
  type ClaimedDelivery,
  COLLECTED_BRANCH,
  CUT_OFF,
  DeliveryState,
  type Document,
  type DocumentContent,
  documentDeliveryId,
  type DocumentVersion,
  type IntakeStore,
  isSameContent,
  type Period,
  type Processing,
  type PullRequestCounts,
  pullRequestDeliveryId,
  type Repository,
  type SettledDelivery,
  type SyncRecord,
  type VersionKey,
} from "../../modules/sources"
import type { Database } from "./database"
import { translated } from "./errors"
import { hasUnfinishedBackfill, isInBackfill, isTakenUp } from "./intake-conditions"
import { linesHolding, rankedSearch } from "./ranked-search"
import { failureOccurrences } from "../../../db/core/schema/failures"
import {
  intakeDeliveries as deliveries,
  intakeDocuments as documents,
  intakeDocumentVersions as versions,
  intakePullRequests as pullRequests,
  intakeRepositories as repositories,
  intakeSyncs as syncs,
} from "../../../db/core/schema/intake"
import type { Queries } from "./transaction"

// Earlier than any pull request.
const BEGINNING: Timestamp = "1970-01-01T00:00:00.000Z"
// Later than any.
const END: Timestamp = "9999-12-31T23:59:59.999Z"
const VERSION_COLUMNS = getTableColumns(versions)
const isAdmitted = and(eq(deliveries.state, DeliveryState.Admitted), isNotNull(deliveries.operationId))
const isPending = eq(deliveries.state, DeliveryState.Pending)
const newDelivery = (id: string, now: Date) => ({ id, state: DeliveryState.Pending, attempts: 0, claimableAt: now.toISOString() })
const isVersion = ({ document, version }: VersionKey) => and(eq(versions.document, document), eq(versions.version, version))
const isNewest = sql`${versions.document} = ${documents.name} and ${versions.version} = (select max(later.version) from ${versions} as later where later.document = ${documents.name})`
const isRested = (now: Date) => or(isNull(repositories.pausedUntil), lte(repositories.pausedUntil, now.toISOString()))

// A page stores its pull requests and moves the end of its reading in one transaction and with one time. The figure `found` is
// counted, and which ones they were follows from the times. One that a person asked for was found by nobody else.
const isImportedAlone = sql`coalesce(${pullRequests.requestedAt} = ${pullRequests.foundAt}, false)`
const isFoundBy = and(not(isImportedAlone), gt(syncs.found, 0), gte(pullRequests.foundAt, syncs.startedAt), lte(pullRequests.foundAt, syncs.endedAt))

// Asked for again, it keeps the time of the first request. A request that was overtaken gives no permission to run, and takes
// back none that a later one gave.
const askFor = async (queries: Queries, repository: string, number: number, at: Timestamp, isOvertaken: boolean) => {
  const isIt = and(eq(pullRequests.repository, repository), eq(pullRequests.number, number))
  const asked = await queries.update(pullRequests).set({ requestedAt: sql`coalesce(${pullRequests.requestedAt}, ${at}::timestamptz)`, ...(!isOvertaken && { runsWhileDisabled: true }) }).where(isIt).returning({ number: pullRequests.number })
  return asked.length > 0
}

const beginBackfill = ({ since, until }: Period, startedAt: Timestamp): Backfill => ({ since, until, startedAt, nextPage: 1, reachedBackTo: null, finishedAt: null })
// Without a sync that follows, a period that is open would take in what is merged while it is read.
const closedAt = ({ since, until = null }: Pick<Backfill, "since" | "until">, at: Timestamp): Period => ({ since, until: until ?? at })
const startOf = ({ since }: Pick<Backfill, "since">) => since ?? BEGINNING
const endOf = ({ until }: Pick<Backfill, "until">) => until ?? END
type Open = Pick<Backfill, "since" | "until">
const doTouch = (a: Open, b: Open) => startOf(a) <= endOf(b) && startOf(b) <= endOf(a)
const both = (a: Open, b: Open): Period => {
  const since = startOf(a) < startOf(b) ? a.since : b.since
  const until = endOf(a) > endOf(b) ? a.until : b.until
  return { since, until: until ?? null }
}
const toShown = ({ nextPage: _, until = null, ...backfill }: Backfill) => ({ ...backfill, until })

// GitHub gives the time of a merge in whole seconds. What is merged later in this second is merged from now on too.
const secondOf = (at: Timestamp): Timestamp => `${at.slice(0, 19)}.000Z`

type Scope = { continuousSync: boolean; history: Period | null }
// What changes if this is collected of a known repository in addition. A period and the sync that begin together share one
// moment, so nothing is merged between them. Null if nothing changes, and `busy` if an unfinished backfill does not touch
// the period.
function widened(row: typeof repositories.$inferSelect, { continuousSync, history }: Scope, at: Timestamp) {
  const begins = continuousSync && !row.continuousSync
  if (!history && !begins) return null
  // What was merged between an earlier import and now was not asked for.
  const from = begins ? { continuousSync, collectFrom: secondOf(at), syncedTo: at } : { collectFrom: row.collectFrom }
  const again = { nextSyncAt: at, claim: null }
  if (!history) return { ...from, ...again }
  const running = row.backfill?.finishedAt === null ? row.backfill : null
  if (running && !doTouch(running, history)) return "busy"
  const asked = running ? both(running, history) : history
  const period = begins || row.continuousSync ? asked : closedAt(asked, at)
  // Up to the present there is no gap, so the sync takes over from there. A period that is over stays by itself.
  const collectFrom = period.until === null && startOf(period) < from.collectFrom ? startOf(period) : from.collectFrom
  return { ...from, ...again, collectFrom, backfill: beginBackfill(period, at) }
}

// Whoever calls these three holds the row of the repository under the present claim, so the last reading is its own.
const lastSync = (repository: string) => sql`(select max(id) from intake_syncs where repository = ${repository})`

async function beginSync(queries: Queries, repository: string, kind: SyncRecord["kind"], at: Timestamp, kept: number): Promise<void> {
  await queries.insert(syncs).values({ repository, kind, startedAt: at, endedAt: at, found: 0, failure: CUT_OFF })
  const isOfKind = and(eq(syncs.repository, repository), eq(syncs.kind, kind))
  const firstLeft = queries.select({ id: syncs.id }).from(syncs).where(isOfKind).orderBy(desc(syncs.id)).limit(1).offset(kept)
  await queries.delete(syncs).where(and(isOfKind, lte(syncs.id, firstLeft)))
}
async function advanceSync(queries: Queries, repository: string, { found, at, isOver }: { found: number; at: Timestamp; isOver: boolean }): Promise<void> {
  await queries
    .update(syncs)
    .set({ endedAt: at, found: sql`${syncs.found} + ${found}`, ...(isOver && { failure: null }) })
    .where(eq(syncs.id, lastSync(repository)))
}
// One that is over stays as it is. Without a failure it was stopped, which is what stands there already.
async function closeSync(queries: Queries, repository: string, failure: OperationFailure | null, at: Timestamp): Promise<void> {
  await queries
    .update(syncs)
    .set({ endedAt: at, ...(failure && { failure }) })
    .where(and(eq(syncs.id, lastSync(repository)), isNotNull(syncs.failure)))
}

// How many readings of each kind stay for a repository, and how many pull requests are named for each.
export type SyncHistory = { keptSyncs: number; shownPullRequests: number }

export function createIntakeStore(database: Pick<Database, "db" | "transaction">, { keptSyncs, shownPullRequests }: SyncHistory): IntakeStore {
  const { db, transaction } = database

  const changeRepository = async (
    repository: string,
    change: Parameters<ReturnType<typeof db.update<typeof repositories>>["set"]>[0],
    condition?: SQL,
  ) => {
    const changed = await translated(() =>
      db.update(repositories).set(change).where(and(eq(repositories.repository, repository), condition)).returning({ repository: repositories.repository }),
    )
    return changed.length > 0
  }

  const locked = async (queries: Queries, repository: string) => (await queries.select().from(repositories).where(eq(repositories.repository, repository)).for("update"))[0]
  // Ends the collection, and takes back what a person asked for before. An attempt that runs goes on to its end.
  async function hold(queries: Queries, repository: string, archived: { archivedAt?: Timestamp }) {
    await queries.update(repositories).set({ enabled: false, claim: null, timesHeld: sql`${repositories.timesHeld} + 1`, ...archived }).where(eq(repositories.repository, repository))
    await queries.update(pullRequests).set({ runsWhileDisabled: false }).where(and(eq(pullRequests.repository, repository), pullRequests.runsWhileDisabled))
  }

  // Changes the delivery that a claim still owns.
  const changeOwned = async (
    { id, claim }: Pick<ClaimedDelivery, "id" | "claim">,
    change: Parameters<ReturnType<typeof db.update<typeof deliveries>>["set"]>[0],
    queries: Queries = db,
  ) => {
    const owned = and(eq(deliveries.id, id), eq(deliveries.claim, claim), isPending)
    const changed = await translated(() => queries.update(deliveries).set(change).where(owned).returning({ id: deliveries.id }))
    return changed.length > 0
  }

  async function subjectOf(queries: Queries, deliveryId: string): Promise<SettledDelivery["subject"]> {
    const { repository, number, title } = pullRequests
    const [pullRequest] = await queries.select({ repository, number, title }).from(pullRequests).where(eq(pullRequests.deliveryId, deliveryId))
    if (pullRequest) return pullRequest
    const [version] = await queries.select({ document: versions.document, version: versions.version }).from(versions).where(eq(versions.deliveryId, deliveryId))
    return version!
  }

  async function insertVersion(queries: Queries, document: string, version: number, content: DocumentContent, now: Date) {
    const deliveryId = documentDeliveryId({ document, version })
    const { format, mediaType, text, contentHash, lines, bytes, coverage } = content
    await queries.insert(deliveries).values(newDelivery(deliveryId, now))
    await queries
      .insert(versions)
      .values({ document, version, deliveryId, format, mediaType, text, contentHash, lines, bytes, coverage, addedAt: now.toISOString() })
    return { document, version, created: true }
  }

  // The numbers of the pull requests that each of these readings found, the last merged ones of each. One of the same moment
  // belongs to the earlier reading.
  async function foundBy(ids: number[]): Promise<Map<number, number[]>> {
    if (ids.length === 0) return new Map()
    const { repository, number, mergedAt } = pullRequests
    const claimed = db
      .selectDistinctOn([repository, number], { sync: syncs.id, number, mergedAt })
      .from(syncs)
      .innerJoin(pullRequests, and(eq(repository, syncs.repository), isFoundBy))
      .where(inArray(syncs.id, ids))
      .orderBy(repository, number, asc(syncs.id))
      .as("claimed")
    const ranked = db
      .select({ sync: claimed.sync, number: claimed.number, rank: sql<number>`row_number() over (partition by ${claimed.sync} order by ${claimed.mergedAt} desc, ${claimed.number} desc)`.mapWith(Number).as("rank") })
      .from(claimed)
      .as("ranked")
    const rows = await translated(() => db.select().from(ranked).where(lte(ranked.rank, shownPullRequests)).orderBy(asc(ranked.rank)))
    return new Map([...Map.groupBy(rows, ({ sync }) => sync)].map(([sync, own]) => [sync, own.map(({ number }) => number)]))
  }

  return {
    addRepository: (repository, { continuousSync, history }, now) =>
      transaction(async queries => {
        const at = now.toISOString()
        const backfill = history && beginBackfill(continuousSync ? history : closedAt(history, at), at)
        const collectFrom = history && history.until === null ? startOf(history) : secondOf(at)
        const row = { repository, enabled: true, continuousSync, accessStatus: AccessStatus.Unknown, collectFrom, syncedTo: at, nextSyncAt: at, backfill }
        const added = await queries.insert(repositories).values(row).onConflictDoNothing().returning({ repository: repositories.repository })
        if (added.length > 0) return { isNew: true }
        const known = await locked(queries, repository)
        if (!known || known.archivedAt !== null || (history && !known.enabled)) return false
        const change = widened(known, { continuousSync, history }, at)
        if (change === "busy") return change
        if (change) await queries.update(repositories).set(change).where(eq(repositories.repository, repository))
        return { isNew: false }
      }),

    setEnabled: (repository, enabled, now) =>
      enabled
        ? changeRepository(repository, { enabled, nextSyncAt: now.toISOString() }, isNull(repositories.archivedAt))
        : transaction(async queries => {
            const known = await locked(queries, repository)
            // Also if it is disabled already, because somebody may have asked for a pull request since.
            if (known) await hold(queries, repository, {})
            return known !== undefined
          }),
    setArchived: (repository, archived, now) =>
      archived
        ? transaction(async queries => {
            const known = await locked(queries, repository)
            if (known?.archivedAt === null) await hold(queries, repository, { archivedAt: now.toISOString() })
            return known !== undefined
          })
        : changeRepository(repository, { archivedAt: null }),

    setContinuousSync: (repository, continuousSync, now) =>
      transaction(async queries => {
        const row = await locked(queries, repository)
        if (!row || (continuousSync && row.archivedAt !== null)) return false
        if (row.continuousSync === continuousSync) return true
        const at = now.toISOString()
        const { backfill } = row
        const ends = { continuousSync, claim: null, nextSyncAt: at, ...(backfill?.finishedAt === null && { backfill: { ...backfill, ...closedAt(backfill, backfill.startedAt) } }) }
        const change = continuousSync ? widened(row, { continuousSync, history: null }, at) : ends
        await queries.update(repositories).set(change as typeof ends).where(eq(repositories.repository, repository))
        return true
      }),
    requestSync: (repository, now) => changeRepository(repository, { nextSyncAt: now.toISOString() }, and(repositories.enabled, repositories.continuousSync)),

    requestBackfill: (repository, asked, now) =>
      transaction(async queries => {
        const row = await locked(queries, repository)
        if (!row?.enabled) return false
        const change = widened(row, { continuousSync: false, history: asked }, now.toISOString())
        if (change === "busy") return change
        await queries.update(repositories).set(change!).where(eq(repositories.repository, repository))
        return true
      }),

    async timesHeld() {
      const rows = await translated(() => db.select({ repository: repositories.repository, timesHeld: repositories.timesHeld }).from(repositories))
      const known = new Map(rows.map(row => [row.repository, row.timesHeld]))
      return repository => known.get(repository) ?? 0
    },
    importPullRequest: (repository, { number, title, headRevision, mergedAt }, timesHeld, now) =>
      transaction(async queries => {
        const at = now.toISOString()
        // GitHub has just answered about it.
        const answer = { accessStatus: AccessStatus.Authorized, accessCheckedAt: at }
        await queries
          .insert(repositories)
          .values({ repository, enabled: true, continuousSync: false, ...answer, collectFrom: at, syncedTo: at, nextSyncAt: at })
          .onConflictDoNothing()
        const row = (await locked(queries, repository))!
        if (row.archivedAt !== null) return false
        const isOvertaken = row.timesHeld !== timesHeld
        const deliveryId = pullRequestDeliveryId(repository, number)
        const added = await queries.insert(deliveries).values(newDelivery(deliveryId, now)).onConflictDoNothing().returning({ id: deliveries.id })
        if (added.length > 0) await queries.insert(pullRequests).values({ repository, number, deliveryId, title, headRevision, mergedAt, foundAt: at, requestedAt: at, runsWhileDisabled: !isOvertaken })
        else await askFor(queries, repository, number, at, isOvertaken)
        return { isNew: added.length > 0 }
      }),
    requestPullRequest: (repository, number, timesHeld, now) =>
      transaction(async queries => {
        const [row] = await queries.select({ archivedAt: repositories.archivedAt, timesHeld: repositories.timesHeld }).from(repositories).where(eq(repositories.repository, repository)).for("share")
        return row !== undefined && row.archivedAt === null && askFor(queries, repository, number, now.toISOString(), row.timesHeld !== timesHeld)
      }),

    async recordAccess(repository, status, now) {
      const answer = { accessStatus: status, accessCheckedAt: now.toISOString() }
      await changeRepository(repository, status === AccessStatus.Authorized ? { ...answer, pausedUntil: null, failure: null } : answer)
    },

    async recordRead(repository, now) {
      const isUnread = not(or(repositories.continuousSync, hasUnfinishedBackfill)!)
      // Another worker may have been refused a moment ago. That pause stays.
      const isOver = or(isNull(repositories.pausedUntil), lte(repositories.pausedUntil, now.toISOString()))
      await changeRepository(
        repository,
        { accessStatus: AccessStatus.Authorized, accessCheckedAt: now.toISOString(), pausedUntil: null, failure: null },
        and(isUnread, isOver, or(ne(repositories.accessStatus, AccessStatus.Authorized), isNotNull(repositories.failure))),
      )
    },

    async forgetRefusals(now) {
      const isRefused = inArray(repositories.accessStatus, [AccessStatus.Denied, AccessStatus.NotFound])
      const isAffected = or(isRefused, isNotNull(repositories.pausedUntil), isNotNull(repositories.claim))
      await translated(() =>
        db
          .update(repositories)
          .set({
            accessStatus: sql`case when ${isRefused} then ${AccessStatus.Unknown} else ${repositories.accessStatus} end`,
            accessCheckedAt: sql`case when ${isRefused} then null else ${repositories.accessCheckedAt} end`,
            pausedUntil: null,
            failure: null,
            claim: null,
            nextSyncAt: now.toISOString(),
          })
          .where(and(isNull(repositories.archivedAt), isAffected)),
      )
    },

    async pause(repository, { until, access, failure, now }) {
      const answer = access && { accessStatus: access, accessCheckedAt: now.toISOString() }
      await changeRepository(repository, { pausedUntil: until.toISOString(), failure, ...answer })
    },

    async repositories() {
      const [rows, counted] = await translated(() =>
        Promise.all([
          db.select().from(repositories).orderBy(asc(repositories.repository)),
          db
            .select({
              repository: pullRequests.repository,
              state: deliveries.state,
              all: count(),
              running: sql<number>`count(${deliveries.claim})`.mapWith(Number),
              backfilled: sql<number>`count(*) filter (where ${isInBackfill})`.mapWith(Number),
            })
            .from(pullRequests)
            .innerJoin(deliveries, eq(deliveries.id, pullRequests.deliveryId))
            .innerJoin(repositories, eq(repositories.repository, pullRequests.repository))
            .groupBy(pullRequests.repository, deliveries.state),
        ]),
      )
      return rows.map((row): Repository => {
        const own = counted.filter(({ repository }) => repository === row.repository)
        return {
          repository: row.repository,
          branch: COLLECTED_BRANCH,
          enabled: row.enabled,
          continuousSync: row.continuousSync,
          archivedAt: row.archivedAt,
          access: { status: row.accessStatus, checkedAt: row.accessCheckedAt },
          collectFrom: row.collectFrom,
          lastSyncedAt: row.lastSyncedAt,
          isCollecting: row.claim !== null,
          nextSyncAt: row.nextSyncAt,
          pausedUntil: row.pausedUntil,
          failure: row.failure,
          pullRequests: toCounts(own.map(({ state, all }) => [state, all])),
          runningPullRequests: own.find(({ state }) => state === DeliveryState.Pending)?.running ?? 0,
          backfill: row.backfill && { ...toShown(row.backfill), pullRequests: toCounts(own.map(({ state, backfilled }) => [state, backfilled])) },
        }
      })
    },

    async pullRequests(repository, { state, number, limit, offset } = {}) {
      const matches = and(
        eq(pullRequests.repository, repository),
        state && eq(deliveries.state, state),
        number === undefined ? undefined : eq(pullRequests.number, number),
      )
      const rows = await translated(() => {
        const found = db
          .select()
          .from(pullRequests)
          .innerJoin(deliveries, eq(deliveries.id, pullRequests.deliveryId))
          .where(matches)
          .orderBy(desc(pullRequests.mergedAt), desc(pullRequests.number))
          .offset(offset ?? 0)
          .$dynamic()
        return limit === undefined ? found : found.limit(limit)
      })
      return rows.map(({ intake_pull_requests: { deliveryId: _, ...pullRequest }, intake_deliveries: delivery }) => ({
        ...pullRequest,
        processing: toProcessing(delivery),
      }))
    },

    async hastenSync(latest) {
      const nextSyncAt = latest.toISOString()
      const isLater = and(repositories.enabled, isNull(repositories.claim), isNull(repositories.pausedUntil), gt(repositories.nextSyncAt, nextSyncAt))
      await translated(() => db.update(repositories).set({ nextSyncAt }).where(isLater))
    },

    claimCollection: ({ now, leaseEnd }) =>
      transaction(async queries => {
        // A process that died after the last page of an import left its claim, and nothing is left to read that would end it.
        const isLeft = and(isNotNull(repositories.claim), lte(repositories.nextSyncAt, now.toISOString()), not(or(repositories.continuousSync, hasUnfinishedBackfill)!))
        await queries.update(repositories).set({ claim: null }).where(isLeft)
        const [due] = await queries
          .select({ repository: repositories.repository })
          .from(repositories)
          .where(and(repositories.enabled, or(repositories.continuousSync, hasUnfinishedBackfill), lte(repositories.nextSyncAt, now.toISOString()), isRested(now)))
          .orderBy(asc(repositories.nextSyncAt))
          .limit(1)
          .for("update", { skipLocked: true })
        if (!due) return null
        const claim = crypto.randomUUID()
        const [row] = await queries
          .update(repositories)
          .set({ claim, nextSyncAt: leaseEnd.toISOString() })
          .where(eq(repositories.repository, due.repository))
          .returning()
        const { repository, continuousSync, collectFrom, syncedTo, backfill } = row!
        await beginSync(queries, repository, continuousSync ? "sync" : "backfill", now.toISOString(), keptSyncs)
        return { repository, claim, continuousSync, collectFrom, syncedTo, backfill }
      }),

    recordPage: ({ repository, claim }, { merged, syncedTo, backfill, now, leaseEnd }) =>
      transaction(async queries => {
        const owned = await queries
          .update(repositories)
          .set({ nextSyncAt: leaseEnd.toISOString(), ...(syncedTo && { syncedTo }), ...(backfill && { backfill }) })
          .where(and(eq(repositories.repository, repository), eq(repositories.claim, claim)))
          .returning({ backfill: repositories.backfill })
        if (owned.length === 0) return null
        const at = now.toISOString()
        // Written together with what the page showed and how far the listing was read, so that they cannot contradict each other.
        const note = async (found: number) => {
          await advanceSync(queries, repository, { found, at, isOver: syncedTo !== undefined || (backfill !== undefined && backfill.finishedAt !== null) })
          if (syncedTo !== undefined && owned[0]!.backfill?.nextPage) await beginSync(queries, repository, "backfill", at, keptSyncs)
          return found
        }
        if (merged.length === 0) return note(0)
        const found = new Map(merged.map(pullRequest => [pullRequestDeliveryId(repository, pullRequest.number), pullRequest]))
        const added = await queries
          .insert(deliveries)
          .values([...found.keys()].map(id => newDelivery(id, now)))
          .onConflictDoNothing()
          .returning({ id: deliveries.id })
        const rows = added.map(({ id }) => ({ repository, deliveryId: id, foundAt: at, ...found.get(id)! }))
        if (rows.length > 0) await queries.insert(pullRequests).values(rows)
        return note(rows.length)
      }),

    endCollection: ({ repository, claim }, { at, completed, nextSyncAt, access, pausedUntil, failure }) =>
      transaction(async queries => {
        const now = at.toISOString()
        const ended = await queries
          .update(repositories)
          .set({
            claim: null,
            nextSyncAt: nextSyncAt.toISOString(),
            pausedUntil: pausedUntil?.toISOString() ?? null,
            failure,
            ...(completed && { lastSyncedAt: now }),
            ...(access && { accessStatus: access, accessCheckedAt: now }),
          })
          .where(and(eq(repositories.repository, repository), eq(repositories.claim, claim)))
          .returning({ repository: repositories.repository })
        if (ended.length === 0) return false
        if (!completed) await closeSync(queries, repository, failure, now)
        return true
      }),

    async syncs(repository, { limit, offset }) {
      const isOwn = eq(syncs.repository, repository)
      const [rows, [all]] = await translated(() =>
        Promise.all([
          // With the one before the page, because the two can share the moment at which one ended and the other began.
          db.select().from(syncs).where(isOwn).orderBy(desc(syncs.id)).limit(limit + 1).offset(offset),
          db.select({ total: count() }).from(syncs).where(isOwn),
        ]),
      )
      const numbers = await foundBy(rows.filter(({ found }) => found > 0).map(({ id }) => id))
      return { items: rows.slice(0, limit).map(row => ({ ...row, pullRequests: numbers.get(row.id) ?? [] })), total: all!.total }
    },

    async syncThatFound(repository, number) {
      const [row] = await translated(() =>
        db
          .select(getTableColumns(syncs))
          .from(syncs)
          .innerJoin(pullRequests, and(eq(pullRequests.repository, syncs.repository), eq(pullRequests.number, number), isFoundBy))
          .where(eq(syncs.repository, repository))
          .orderBy(asc(syncs.id))
          .limit(1),
      )
      return row ?? null
    },

    claimDelivery: ({ now, leaseEnd }) =>
      transaction(async queries => {
        const [next] = await queries
          .select({ id: deliveries.id })
          .from(deliveries)
          .leftJoin(pullRequests, eq(pullRequests.deliveryId, deliveries.id))
          .leftJoin(repositories, eq(repositories.repository, pullRequests.repository))
          .where(
            and(
              isPending,
              lte(deliveries.claimableAt, now.toISOString()),
              or(isNull(pullRequests.deliveryId), and(isTakenUp, isRested(now))),
            ),
          )
          .orderBy(sql`${pullRequests.deliveryId} is not null`, asc(deliveries.claimableAt), asc(pullRequests.mergedAt), asc(deliveries.id))
          .limit(1)
          .for("update", { of: deliveries, skipLocked: true })
        if (!next) return null
        const [row] = await queries
          .update(deliveries)
          .set({ claim: crypto.randomUUID(), attempts: sql`${deliveries.attempts} + 1`, claimableAt: leaseEnd.toISOString() })
          .where(eq(deliveries.id, next.id))
          .returning()
        const { id, claim, attempts, operationId, failure } = row!
        const [pullRequest] = await queries.select().from(pullRequests).where(eq(pullRequests.deliveryId, id))
        const [version] = pullRequest ? [] : await queries.select().from(versions).where(eq(versions.deliveryId, id))
        const subject: ClaimedDelivery["subject"] = pullRequest
          ? { type: "pull_request", ...pick(pullRequest, "repository", "number", "headRevision") }
          : { type: "document", ...pick(version!, "document", "version", "mediaType", "coverage", "text") }
        return { id, claim: claim!, attempts, operationId, failure, subject }
      }),

    beginDelivery: (owner, operationId) => changeOwned(owner, { operationId }),
    renewDelivery: (owner, leaseEnd) => changeOwned(owner, { claimableAt: leaseEnd.toISOString() }),

    settleDelivery(owner, settlement, now) {
      const { state } = settlement
      const failure = "failure" in settlement ? settlement.failure : null
      if (state !== DeliveryState.Pending) {
        const at = now.toISOString()
        return transaction(async queries => {
          if (!(await changeOwned(owner, { state, failure, claim: null, settledAt: at }, queries))) return false
          if (failure) await queries.insert(failureOccurrences).values({ at, failed: { type: "intake_failed", subject: await subjectOf(queries, owner.id), failure } })
          return true
        })
      }
      const attempts = settlement.countsAttempt ? {} : { attempts: sql`${deliveries.attempts} - 1` }
      return changeOwned(owner, { failure, claim: null, claimableAt: settlement.claimableAt.toISOString(), ...attempts })
    },

    async retryDelivery(id, now) {
      // A claim whose lease is over belongs to a process that died. If it still lives, it finds its claim gone.
      const isFree = or(isNull(deliveries.claim), lte(deliveries.claimableAt, now.toISOString()))
      const waits = or(eq(deliveries.state, DeliveryState.Failed), and(isPending, isFree))
      const retried = await translated(() =>
        db
          .update(deliveries)
          .set({ state: DeliveryState.Pending, attempts: 0, failure: null, claim: null, claimableAt: now.toISOString(), settledAt: null })
          .where(and(eq(deliveries.id, id), waits))
          .returning({ id: deliveries.id }),
      )
      return retried.length > 0
    },

    async countPending() {
      const [row] = await translated(() => db.select({ pending: count() }).from(deliveries).where(isPending))
      return row!.pending
    },

    async settled(limit) {
      const rows = await translated(() =>
        db
          .select({
            delivery: deliveries,
            pullRequest: { repository: pullRequests.repository, number: pullRequests.number, title: pullRequests.title },
            version: { document: versions.document, version: versions.version },
          })
          .from(deliveries)
          .leftJoin(pullRequests, eq(pullRequests.deliveryId, deliveries.id))
          .leftJoin(versions, eq(versions.deliveryId, deliveries.id))
          .where(ne(deliveries.state, DeliveryState.Pending))
          // By bytes, so that the order is the same in every locale and in code that merges other events in.
          .orderBy(desc(deliveries.settledAt), sql`${deliveries.id} collate "C" desc`)
          .limit(limit),
      )
      return rows.map(({ delivery: { id, state, settledAt, operationId }, pullRequest, version }) => ({
        id,
        state: state as SettledDelivery["state"],
        settledAt: settledAt!,
        operationId,
        subject: (pullRequest ?? version)!,
      }))
    },
    async countSettled() {
      const [row] = await translated(() => db.select({ settled: count() }).from(deliveries).where(ne(deliveries.state, DeliveryState.Pending)))
      return row!.settled
    },

    createDocument: (name, guidance, content, now) =>
      transaction(async queries => {
        const created = await queries
          .insert(documents)
          .values({ name, guidance, addedAt: now.toISOString() })
          .onConflictDoNothing()
          .returning({ name: documents.name })
        return created.length > 0 ? insertVersion(queries, name, 1, content, now) : null
      }),

    addVersion: (name, content, now) =>
      transaction(async queries => {
        // Two uploads take turns here, so that each sees the version before it.
        const [document] = await queries.select().from(documents).where(eq(documents.name, name)).for("update")
        if (!document) return null
        const [newest] = await queries.select().from(versions).where(eq(versions.document, name)).orderBy(desc(versions.version)).limit(1)
        if (newest && isSameContent(newest, content)) return { document: name, version: newest.version, created: false }
        return insertVersion(queries, name, (newest?.version ?? 0) + 1, content, now)
      }),

    async setGuidance(name, guidance) {
      const changed = await translated(() =>
        db.update(documents).set({ guidance }).where(eq(documents.name, name)).returning({ name: documents.name }),
      )
      return changed.length > 0
    },

    async documents(name) {
      const { text: _, deliveryId: __, ...columns } = VERSION_COLUMNS
      const rows = await translated(() =>
        db
          .select({ document: documents, version: columns, delivery: deliveries })
          .from(documents)
          .innerJoin(versions, eq(versions.document, documents.name))
          .innerJoin(deliveries, eq(deliveries.id, versions.deliveryId))
          .where(name === undefined ? undefined : eq(documents.name, name))
          .orderBy(asc(documents.name), desc(versions.version)),
      )
      const found = new Map<string, Document>()
      for (const { document, version, delivery } of rows) {
        if (!found.has(document.name)) found.set(document.name, { ...document, versions: [] })
        const read: DocumentVersion = { ...version, processing: toProcessing(delivery) }
        found.get(document.name)!.versions.push(read)
      }
      return [...found.values()]
    },

    searchDocuments: ({ from, to, ...query }) =>
      rankedSearch(
        { transaction },
        {
          from: query.isTyped || query.text === undefined ? sql`${documents}` : sql`${documents} inner join ${versions} on ${isNewest}`,
          filters: and(from ? gte(documents.addedAt, from) : undefined, to ? lt(documents.addedAt, to) : undefined),
          id: sql`${documents.name}`,
          at: sql`${documents.addedAt}`,
          title: sql`${documents.name}`,
          texts: [sql`${versions.text}`],
        },
        query,
      ),
    linesOf: (names, words) =>
      names.length === 0 ? Promise.resolve(new Map()) : translated(() => linesHolding(db, sql`select ${documents.name} as id, ${versions.text} as text from ${documents} inner join ${versions} on ${isNewest} where ${inArray(documents.name, names)}`, words)),
    async versionText(key) {
      const [row] = await translated(() => db.select({ text: versions.text }).from(versions).where(isVersion(key)))
      return row?.text ?? null
    },

    async unmaintained() {
      const rows = await translated(() =>
        db
          .select({ document: versions.document, version: versions.version, operationId: deliveries.operationId })
          .from(versions)
          .innerJoin(documents, eq(documents.name, versions.document))
          .innerJoin(deliveries, eq(deliveries.id, versions.deliveryId))
          .where(and(documents.guidance, isAdmitted, isNull(versions.maintainedAt)))
          .orderBy(asc(versions.addedAt), asc(versions.document), asc(versions.version)),
      )
      return rows.map(({ operationId, ...key }) => ({ ...key, operationId: operationId! }))
    },

    async acknowledge(key, now) {
      const acknowledged = await translated(() =>
        db
          .update(versions)
          .set({ maintainedAt: now.toISOString() })
          .where(
            and(
              isVersion(key),
              isNull(versions.maintainedAt),
              inArray(versions.deliveryId, db.select({ id: deliveries.id }).from(deliveries).where(isAdmitted)),
            ),
          )
          .returning({ version: versions.version }),
      )
      return acknowledged.length > 0
    },
  }
}

const pick = <T, K extends keyof T>(row: T, ...keys: K[]) => Object.fromEntries(keys.map(key => [key, row[key]])) as Pick<T, K>

const toCounts = (counts: [DeliveryState, number][]): PullRequestCounts => ({
  pending: 0,
  admitted: 0,
  empty: 0,
  failed: 0,
  ...Object.fromEntries(counts),
})

const toProcessing = ({ state, attempts, operationId, failure, settledAt, claimableAt, claim }: typeof deliveries.$inferSelect): Processing => ({
  state,
  attempts,
  operationId,
  failure,
  settledAt,
  nextAttemptAt: state === DeliveryState.Pending && claim === null ? claimableAt : null,
  isRunning: claim !== null,
  ...(claim !== null && { leaseEnd: claimableAt }),
})

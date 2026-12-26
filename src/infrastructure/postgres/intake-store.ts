import { and, asc, count, desc, eq, getTableColumns, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, or, type SQL, sql } from "drizzle-orm"
import type { Timestamp } from "../../../contracts"
import {
  AccessStatus,
  type ClaimedDelivery,
  COLLECTED_BRANCH,
  DeliveryState,
  type Document,
  type DocumentContent,
  documentDeliveryId,
  type DocumentVersion,
  type IntakeStore,
  isSameContent,
  type Processing,
  type PullRequestCounts,
  pullRequestDeliveryId,
  type Repository,
  type SettledDelivery,
  type VersionKey,
} from "../../modules/sources"
import type { Database } from "./database"
import { translated } from "./errors"
import { linesHolding, rankedSearch } from "./ranked-search"
import {
  intakeDeliveries as deliveries,
  intakeDocuments as documents,
  intakeDocumentVersions as versions,
  intakePullRequests as pullRequests,
  intakeRepositories as repositories,
} from "./schema/intake"
import type { Queries } from "./transaction"

// Earlier than any pull request.
const BEGINNING: Timestamp = "1970-01-01T00:00:00.000Z"
const VERSION_COLUMNS = getTableColumns(versions)
const isAdmitted = and(eq(deliveries.state, DeliveryState.Admitted), isNotNull(deliveries.operationId))
const isPending = eq(deliveries.state, DeliveryState.Pending)
const newDelivery = (id: string, now: Date) => ({ id, state: DeliveryState.Pending, attempts: 0, claimableAt: now.toISOString() })
const isVersion = ({ document, version }: VersionKey) => and(eq(versions.document, document), eq(versions.version, version))
const isNewest = sql`${versions.document} = ${documents.name} and ${versions.version} = (select max(later.version) from ${versions} as later where later.document = ${documents.name})`
const isRested = (now: Date) => or(isNull(repositories.pausedUntil), lte(repositories.pausedUntil, now.toISOString()))

export function createIntakeStore(database: Pick<Database, "db" | "transaction">): IntakeStore {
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

  // Changes the delivery that a claim still owns.
  const changeOwned = async (
    { id, claim }: Pick<ClaimedDelivery, "id" | "claim">,
    change: Parameters<ReturnType<typeof db.update<typeof deliveries>>["set"]>[0],
  ) => {
    const owned = and(eq(deliveries.id, id), eq(deliveries.claim, claim), isPending)
    const changed = await translated(() => db.update(deliveries).set(change).where(owned).returning({ id: deliveries.id }))
    return changed.length > 0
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

  return {
    async addRepository(repository, now) {
      const at = now.toISOString()
      const row = { repository, enabled: true, accessStatus: AccessStatus.Unknown, collectFrom: at, syncedTo: at, nextSyncAt: at }
      const added = await translated(() => db.insert(repositories).values(row).onConflictDoNothing().returning({ repository: repositories.repository }))
      return added.length > 0
    },

    setEnabled: (repository, enabled, now) =>
      enabled
        ? changeRepository(repository, { enabled, nextSyncAt: now.toISOString() }, isNull(repositories.archivedAt))
        : changeRepository(repository, { enabled, claim: null }),
    setArchived: (repository, archived, now) =>
      changeRepository(
        repository,
        archived ? { archivedAt: sql`coalesce(${repositories.archivedAt}, ${now.toISOString()}::timestamptz)`, enabled: false, claim: null } : { archivedAt: null },
      ),

    requestSync: (repository, now) => changeRepository(repository, { nextSyncAt: now.toISOString() }, eq(repositories.enabled, true)),

    requestBackfill: (repository, since, now) =>
      transaction(async queries => {
        const [row] = await queries.select().from(repositories).where(eq(repositories.repository, repository)).for("update")
        if (!row?.enabled) return false
        const { backfill } = row
        const goesOn = backfill !== null && backfill.finishedAt === null && (backfill.since ?? BEGINNING) < (since ?? BEGINNING)
        const start = goesOn ? backfill.since : since
        const from = start ?? BEGINNING
        const at = now.toISOString()
        await queries
          .update(repositories)
          .set({
            collectFrom: from < row.collectFrom ? from : row.collectFrom,
            backfill: { since: start, startedAt: at, nextPage: 1, reachedBackTo: null, finishedAt: null },
            nextSyncAt: at,
            claim: null,
          })
          .where(eq(repositories.repository, repository))
        return true
      }),

    async recordAccess(repository, status, now) {
      const answer = { accessStatus: status, accessCheckedAt: now.toISOString() }
      await changeRepository(repository, status === AccessStatus.Authorized ? { ...answer, pausedUntil: null, failure: null } : answer)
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
      const inBackfill = sql`${pullRequests.mergedAt} <= (${repositories.backfill}->>'startedAt')::timestamptz
        and ${pullRequests.mergedAt} >= coalesce((${repositories.backfill}->>'since')::timestamptz, '-infinity')`
      const [rows, counted] = await translated(() =>
        Promise.all([
          db.select().from(repositories).orderBy(asc(repositories.repository)),
          db
            .select({
              repository: pullRequests.repository,
              state: deliveries.state,
              all: count(),
              running: sql<number>`count(${deliveries.claim})`.mapWith(Number),
              backfilled: sql<number>`count(*) filter (where ${inBackfill})`.mapWith(Number),
            })
            .from(pullRequests)
            .innerJoin(deliveries, eq(deliveries.id, pullRequests.deliveryId))
            .innerJoin(repositories, eq(repositories.repository, pullRequests.repository))
            .groupBy(pullRequests.repository, deliveries.state),
        ]),
      )
      return rows.map((row): Repository => {
        const own = counted.filter(({ repository }) => repository === row.repository)
        const { nextPage: _, ...backfill } = row.backfill ?? { nextPage: null }
        return {
          repository: row.repository,
          branch: COLLECTED_BRANCH,
          enabled: row.enabled,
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
          backfill: "startedAt" in backfill ? { ...backfill, pullRequests: toCounts(own.map(({ state, backfilled }) => [state, backfilled])) } : null,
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
        const [due] = await queries
          .select({ repository: repositories.repository })
          .from(repositories)
          .where(and(repositories.enabled, lte(repositories.nextSyncAt, now.toISOString()), isRested(now)))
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
        const { repository, collectFrom, syncedTo, backfill } = row!
        return { repository, claim, collectFrom, syncedTo, backfill }
      }),

    recordPage: ({ repository, claim }, { merged, syncedTo, backfill, now, leaseEnd }) =>
      transaction(async queries => {
        const owned = await queries
          .update(repositories)
          .set({ nextSyncAt: leaseEnd.toISOString(), ...(syncedTo && { syncedTo }), ...(backfill && { backfill }) })
          .where(and(eq(repositories.repository, repository), eq(repositories.claim, claim)))
          .returning({ repository: repositories.repository })
        if (owned.length === 0) return null
        if (merged.length === 0) return 0
        const found = new Map(merged.map(pullRequest => [pullRequestDeliveryId(repository, pullRequest.number), pullRequest]))
        const added = await queries
          .insert(deliveries)
          .values([...found.keys()].map(id => newDelivery(id, now)))
          .onConflictDoNothing()
          .returning({ id: deliveries.id })
        const rows = added.map(({ id }) => ({ repository, deliveryId: id, foundAt: now.toISOString(), ...found.get(id)! }))
        if (rows.length > 0) await queries.insert(pullRequests).values(rows)
        return rows.length
      }),

    async endCollection({ repository, claim }, { at, completed, nextSyncAt, access, pausedUntil, failure }) {
      const now = at.toISOString()
      const ended = await translated(() =>
        db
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
          .returning({ repository: repositories.repository }),
      )
      return ended.length > 0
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
              or(isNull(pullRequests.deliveryId), and(repositories.enabled, isRested(now))),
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
      if (state !== DeliveryState.Pending) return changeOwned(owner, { state, failure, claim: null, settledAt: now.toISOString() })
      const attempts = settlement.countsAttempt ? {} : { attempts: sql`${deliveries.attempts} - 1` }
      return changeOwned(owner, { failure, claim: null, claimableAt: settlement.claimableAt.toISOString(), ...attempts })
    },

    async retryDelivery(id, now) {
      const waits = or(eq(deliveries.state, DeliveryState.Failed), and(isPending, isNull(deliveries.claim)))
      const retried = await translated(() =>
        db
          .update(deliveries)
          .set({ state: DeliveryState.Pending, attempts: 0, failure: null, claimableAt: now.toISOString(), settledAt: null })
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

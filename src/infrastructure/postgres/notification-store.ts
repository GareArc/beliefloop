import { and, asc, count, desc, eq, inArray, isNull, isNotNull, lt, max, not, notInArray, type SQL, sql } from "drizzle-orm"
import { AdmissionStatus, type Timestamp } from "../../../contracts"
import { type NoticeKind, type NoticeTarget, type NotificationStore, type Occurrence, type StoredNotice, targetKey, type Viewer } from "../../modules/notifications"
import { DeliveryState } from "../../modules/sources"
import type { Database } from "./database"
import { translated } from "./errors"
import { auditEvents } from "./schema/audit"
import { beliefRevisions } from "./schema/cognition"
import { intakeDeliveries as deliveries, intakeDocumentVersions as versions, intakePullRequests as pullRequests } from "./schema/intake"
import { ticketResolutions, tickets, ticketTurns } from "./schema/interaction"
import { notificationEvents as events, notificationPreferences as preferences, notifications } from "./schema/notifications"
import { tagPins } from "./schema/topics"
import type { Queries } from "./transaction"

const toTold = ({ id, question, delivery, tags, proposerKind, proposerId }: typeof tickets.$inferSelect) => ({ id, question, delivery, tags, proposer: { kind: proposerKind, id: proposerId } })

// A key is made in the query, so that one join finds what has no row. The time of a failure is in milliseconds.
const keyOf = (prefix: string, ...parts: SQL[]) => sql<string>`(${prefix}::text || ${sql.join(parts, sql` || '/' || `)})`
const millisecondsOf = (moment: SQL) => sql`(extract(epoch from ${moment}) * 1000)::bigint`
const instantOf = (moment: SQL) => sql<Timestamp>`${moment}`.mapWith((value: string | Date) => new Date(value).toISOString())
const oldestFirst = (one: Occurrence, other: Occurrence) => (one.at < other.at ? -1 : one.at > other.at ? 1 : one.key < other.key ? -1 : 1)

export function createNotificationStore({ db, transaction }: Pick<Database, "db" | "transaction">): NotificationStore {
  type Page = { limit: number; except: string[] }
  const isUntold = (key: SQL, { except }: Page) =>
    and(sql`not exists (select from ${events} where ${events.key} = ${key})`, except.length > 0 ? notInArray(key, except) : undefined)

  async function published(page: Page): Promise<Occurrence[]> {
    const key = keyOf("ticket.published/", sql`${tickets.id}`)
    const rows = await db.select({ key, at: tickets.publishedAt, ticket: tickets }).from(tickets).where(isUntold(key, page)).orderBy(asc(tickets.publishedAt), asc(tickets.id)).limit(page.limit)
    return rows.map(({ ticket, ...row }) => ({ type: "ticket_published", ...row, ticket: toTold(ticket) }))
  }

  // Only the turns that name somebody. Nobody is told of the others.
  async function commented(page: Page): Promise<Occurrence[]> {
    const key = keyOf("ticket.commented/", sql`${ticketTurns.ticketId}`, sql`${ticketTurns.position}`)
    const at = sql<Timestamp>`(${ticketTurns.turn} ->> 'createdAt')`
    const namesSomebody = sql`jsonb_array_length(coalesce(${ticketTurns.turn} -> 'mentions', '[]')) > 0`
    const rows = await db
      .select({ key, at, turn: ticketTurns.turn, ticket: tickets })
      .from(ticketTurns)
      .innerJoin(tickets, eq(tickets.id, ticketTurns.ticketId))
      .where(and(namesSomebody, isUntold(key, page)))
      .orderBy(at, asc(ticketTurns.ticketId), asc(ticketTurns.position))
      .limit(page.limit)
    return rows.map(({ ticket, ...row }) => ({ type: "commented", ...row, ticket: toTold(ticket) }))
  }

  async function resolved(page: Page): Promise<Occurrence[]> {
    const key = keyOf("ticket.resolved/", sql`${ticketResolutions.ticketId}`)
    const at = sql<Timestamp>`(${ticketResolutions.snapshot} ->> 'resolvedAt')`
    const rows = await db
      .select({ key, at, resolution: ticketResolutions.snapshot, ticket: tickets })
      .from(ticketResolutions)
      .innerJoin(tickets, eq(tickets.id, ticketResolutions.ticketId))
      .where(isUntold(key, page))
      .orderBy(at, asc(ticketResolutions.ticketId))
      .limit(page.limit)
    return rows.map(({ ticket, ...row }) => ({ type: "ticket_resolved", ...row, ticket: toTold(ticket) }))
  }

  // An admission without a Belief is no failure, so nobody is told of it.
  async function concluded(page: Page): Promise<Occurrence[]> {
    const { admission, settledAt, snapshot, ticketId } = ticketResolutions
    const status = sql`${admission} ->> 'status'`
    // The time is missing in what was settled before it was kept.
    const at = sql`coalesce(${settledAt}, (${snapshot} ->> 'resolvedAt')::timestamptz)`
    const key = sql<string>`case when ${status} = ${AdmissionStatus.Admitted} then ${keyOf("conclusion.admitted/", sql`${ticketId}`)} else ${keyOf("conclusion.failed/", sql`${ticketId}`, millisecondsOf(at))} end`
    const rows = await db
      .select({ key, at: instantOf(at), resolution: snapshot, admission, ticket: tickets })
      .from(ticketResolutions)
      .innerJoin(tickets, eq(tickets.id, ticketId))
      .where(and(inArray(status, [AdmissionStatus.Admitted, AdmissionStatus.Failed, AdmissionStatus.Rejected]), isUntold(key, page)))
      .orderBy(at, asc(ticketId))
      .limit(page.limit)
    return rows.map(({ admission, ticket, ...row }) => ({ type: "conclusion_settled", ...row, admission: admission!, ticket: toTold(ticket) }))
  }

  async function unread(page: Page): Promise<Occurrence[]> {
    const key = keyOf("intake.failed/", sql`${deliveries.id}`, millisecondsOf(sql`${deliveries.settledAt}`))
    const rows = await db
      .select({
        key,
        at: deliveries.settledAt,
        failure: deliveries.failure,
        pullRequest: { repository: pullRequests.repository, number: pullRequests.number, title: pullRequests.title },
        version: { document: versions.document, version: versions.version },
      })
      .from(deliveries)
      .leftJoin(pullRequests, eq(pullRequests.deliveryId, deliveries.id))
      .leftJoin(versions, eq(versions.deliveryId, deliveries.id))
      .where(and(eq(deliveries.state, DeliveryState.Failed), isNotNull(deliveries.settledAt), isUntold(key, page)))
      .orderBy(asc(deliveries.settledAt), asc(deliveries.id))
      .limit(page.limit)
    return rows.map(({ key, at, failure, pullRequest, version }) => ({ type: "intake_failed", key, at: at!, failure: failure!, subject: (pullRequest ?? version)! }))
  }

  // Only what an Admin did to somebody. The first Admin of an installation needs no word from it.
  async function promoted(page: Page): Promise<Occurrence[]> {
    const key = keyOf("member.role_changed/", sql`${auditEvents.id}`)
    const isRoleChange = and(eq(auditEvents.action, "member.role_changed"), eq(auditEvents.outcome, "applied"), eq(auditEvents.actorKind, "member"), isNotNull(auditEvents.memberId), isNotNull(auditEvents.targetId))
    const rows = await db
      .select({ key, at: auditEvents.at, memberId: auditEvents.targetId, changedBy: auditEvents.memberId, details: auditEvents.details })
      .from(auditEvents)
      .where(and(isRoleChange, isUntold(key, page)))
      .orderBy(asc(auditEvents.id))
      .limit(page.limit)
    return rows.map(({ key, at, memberId, changedBy, details }) => ({ type: "role_changed", key, at, memberId: memberId!, changedBy: changedBy!, role: details.to as "admin" | "member" }))
  }
  const FEEDS = [published, commented, resolved, concluded, unread, promoted]

  const visibleTo = ({ personId, hidden }: Viewer) => and(eq(notifications.personId, personId), hidden.length > 0 ? notInArray(notifications.kind, hidden) : undefined)
  async function latestOf(queries: Queries, viewer: Viewer): Promise<Timestamp | null> {
    const [row] = await queries.select({ createdAt: notifications.createdAt }).from(notifications).where(visibleTo(viewer)).orderBy(desc(notifications.createdAt)).limit(1)
    return row?.createdAt ?? null
  }

  return {
    // Each feed is one query with an end of its own. One after another, so that it never takes more than one connection.
    untold: page =>
      translated(async () => {
        const found: Occurrence[] = []
        for (const feed of FEEDS) found.push(...(await feed(page)))
        return found.toSorted(oldestFirst).slice(0, page.limit)
      }),

    tell: (occurrence, now, work) =>
      transaction(async queries => {
        const { key, at } = occurrence
        const tags = occurrence.type === "ticket_published" ? occurrence.ticket.tags : []
        // Keeps every other delivery out until the commit, and no reader. Only so is the time below later than what
        // others wrote, and visible in that order.
        await queries.execute(sql`lock table ${events} in share row exclusive mode`)
        if ((await queries.$count(events, eq(events.key, key))) > 0) return null
        const [last] = await queries.select({ deliveredAt: max(events.deliveredAt).mapWith(events.deliveredAt) }).from(events)
        const earliest = last?.deliveredAt ? Date.parse(last.deliveredAt) + 1 : 0
        const createdAt = new Date(Math.max(now.getTime(), earliest)).toISOString()
        const disabled = await queries.select().from(preferences).where(not(preferences.isEnabled))
        const pins = tags.length > 0 ? await queries.select().from(tagPins).where(inArray(tagPins.tagId, tags)) : []
        const notices = work({
          isEnabled: (personId, kind) => !disabled.some(row => row.personId === personId && row.kind === kind),
          hasPinned: (personId, topicId) => pins.some(row => row.personId === personId && row.tagId === topicId),
        })
        await queries.insert(events).values({ key, occurredAt: at, deliveredAt: createdAt })
        if (notices.length > 0) await queries.insert(notifications).values(notices.map(notice => ({ id: `notification-${crypto.randomUUID()}`, eventKey: key, at, createdAt, ...notice })))
        return notices.length
      }),

    // The three reads see one snapshot. Otherwise a notice that is made between them could stand in none of the pages and
    // before `latest`.
    inbox: (viewer, { unread, kind, limit, offset }) =>
      transaction(async queries => {
        await queries.execute(sql`set transaction isolation level repeatable read, read only`)
        const matches = and(visibleTo(viewer), kind && eq(notifications.kind, kind), unread === undefined ? undefined : unread ? isNull(notifications.readAt) : isNotNull(notifications.readAt))
        const rows = await queries.select().from(notifications).where(matches).orderBy(desc(notifications.createdAt)).limit(limit).offset(offset)
        return { notices: rows.map(toNotice), total: await queries.$count(notifications, matches), latest: await latestOf(queries, viewer) }
      }),
    latest: viewer => translated(() => latestOf(db, viewer)),

    async countUnread(viewer) {
      const rows = await translated(() =>
        db.select({ kind: notifications.kind, unread: count() }).from(notifications).where(and(visibleTo(viewer), isNull(notifications.readAt))).groupBy(notifications.kind),
      )
      return Object.fromEntries(rows.map(({ kind, unread }) => [kind, unread]))
    },

    async setRead(viewer, id, readAt) {
      const change = readAt === null ? null : sql`coalesce(${notifications.readAt}, ${readAt.toISOString()}::timestamptz)`
      const [row] = await translated(() => db.update(notifications).set({ readAt: change }).where(and(visibleTo(viewer), eq(notifications.id, id))).returning())
      return row ? toNotice(row) : null
    },

    async readUntil(viewer, before, readAt) {
      const isMeant = and(visibleTo(viewer), isNull(notifications.readAt), lt(notifications.createdAt, before))
      const read = await translated(() => db.update(notifications).set({ readAt: readAt.toISOString() }).where(isMeant).returning({ id: notifications.id }))
      return read.length
    },

    async existing(targets) {
      const of = <T extends NoticeTarget["type"]>(type: T) => targets.filter((target): target is Extract<NoticeTarget, { type: T }> => target.type === type)
      const [about, beliefs, documents, changes] = [of("ticket"), of("belief"), of("document"), of("pull_request")]
      const pairs = (values: [string, number][]) => sql.join(values.map(([name, number]) => sql`(${name}::text, ${number}::int)`), sql`, `)
      const found: NoticeTarget[] = []
      const label = ""
      await translated(async () => {
        if (about.length > 0) {
          const rows = await db.select({ ticketId: tickets.id }).from(tickets).where(inArray(tickets.id, about.map(({ ticketId }) => ticketId)))
          found.push(...rows.map(row => ({ type: "ticket" as const, ...row, label })))
        }
        if (beliefs.length > 0) {
          const { beliefId: belief_id, revision } = beliefRevisions
          const rows = await db.select({ belief_id, revision }).from(beliefRevisions).where(sql`(${belief_id}, ${revision}) in (${pairs(beliefs.map(({ belief }) => [belief.belief_id, belief.revision]))})`)
          found.push(...rows.map(belief => ({ type: "belief" as const, belief, label })))
        }
        if (documents.length > 0) {
          const { document, version } = versions
          const rows = await db.select({ document, version }).from(versions).where(sql`(${document}, ${version}) in (${pairs(documents.map(target => [target.document, target.version]))})`)
          found.push(...rows.map(row => ({ type: "document" as const, ...row, label })))
        }
        if (changes.length > 0) {
          const { repository, number } = pullRequests
          const rows = await db.select({ repository, number }).from(pullRequests).where(sql`(${repository}, ${number}) in (${pairs(changes.map(target => [target.repository, target.number]))})`)
          found.push(...rows.map(row => ({ type: "pull_request" as const, ...row, label })))
        }
      })
      return new Set(found.map(targetKey))
    },

    async disabledBy(personId) {
      const rows = await translated(() => db.select({ kind: preferences.kind }).from(preferences).where(and(eq(preferences.personId, personId), not(preferences.isEnabled))))
      return rows.map(({ kind }) => kind)
    },
    async setPreferences(personId, change) {
      const rows = (Object.entries(change) as [NoticeKind, boolean][]).map(([kind, isEnabled]) => ({ personId, kind, isEnabled }))
      if (rows.length === 0) return
      await translated(() =>
        db
          .insert(preferences)
          .values(rows)
          .onConflictDoUpdate({ target: [preferences.personId, preferences.kind], set: { isEnabled: sql`excluded.is_enabled` } }),
      )
    },
  }
}

const toNotice = ({ id, kind, at, actor, excerpt, target, readAt }: typeof notifications.$inferSelect): StoredNotice => ({ id, kind, at, actor, excerpt, target, isRead: readAt !== null })

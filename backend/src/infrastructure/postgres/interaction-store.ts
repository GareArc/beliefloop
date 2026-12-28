import { and, asc, desc, eq, exists, gte, inArray, isNull, lt, lte, not, or, type SQL, sql } from "drizzle-orm"
import {
  ActorKind,
  type AdmissionResult,
  AdmissionStatus,
  type BeliefRef,
  BeliefState,
  Classification,
  type DiscussionTurn,
  type Id,
  PublicationStatus,
  ReadStatus,
  ReviewDelivery,
  type Ticket,
  type TicketRecord,
  type Timestamp,
} from "@beliefloop/contracts"
import { type CitedEvidence, type Finding, type FindingFilters, FindingOrder, HandoffState, type InteractionStore, type Processing } from "../../modules/interaction"
import { wordsOf } from "../../shared/ranked"
import { beliefsIn, lockSpace } from "./canonical-stores"
import type { Database } from "./database"
import { translated } from "./errors"
import { contains, rankedSearch } from "./ranked-search"
import { failureOccurrences } from "../../../db/core/schema/failures"
import { ticketReceipts, ticketResolutions, tickets, ticketTurns } from "../../../db/core/schema/interaction"
import type { Queries } from "./transaction"

type TicketRow = typeof tickets.$inferSelect
type ResolutionRow = typeof ticketResolutions.$inferSelect

// The ID breaks a tie, so that pages neither repeat nor lose a row.
const SORTING: Record<FindingOrder, SQL[]> = {
  [FindingOrder.Newest]: [desc(tickets.publishedAt), desc(tickets.id)],
  [FindingOrder.Oldest]: [asc(tickets.publishedAt), asc(tickets.id)],
  [FindingOrder.LastResolved]: [sql`(${ticketResolutions.snapshot} ->> 'resolvedAt')::timestamptz desc nulls last`, desc(tickets.id)],
}

export function createInteractionStore({ db, transaction }: Pick<Database, "db" | "transaction">): InteractionStore {
  const resolutionOf = db.select().from(ticketResolutions).where(eq(ticketResolutions.ticketId, tickets.id))
  const receiptOf = (personId: Id) =>
    db
      .select()
      .from(ticketReceipts)
      .where(and(eq(ticketReceipts.ticketId, tickets.id), eq(ticketReceipts.personId, personId)))

  const turnsWith = (personId: Id) => {
    const isSpeaker = sql`${ticketTurns.turn} -> 'speaker' ->> 'id' = ${personId}`
    const isMentioned = sql`${ticketTurns.turn} -> 'mentions' @> ${asJson([{ id: personId }])}`
    return db.select().from(ticketTurns).where(and(eq(ticketTurns.ticketId, tickets.id), or(isSpeaker, isMentioned)))
  }
  const resolutionBy = (personId: Id) =>
    db
      .select()
      .from(ticketResolutions)
      .where(and(eq(ticketResolutions.ticketId, tickets.id), sql`${ticketResolutions.snapshot} -> 'resolver' ->> 'id' = ${personId}`))

  const admittedAs = (statuses: (AdmissionStatus | null)[]) => {
    const status = sql`${ticketResolutions.admission} ->> 'status'`
    const known = statuses.flatMap(each => each ?? [])
    const isOne = or(known.length > 0 ? inArray(status, known) : undefined, statuses.includes(null) ? isNull(status) : undefined)
    return db.select().from(ticketResolutions).where(and(eq(ticketResolutions.ticketId, tickets.id), isOne ?? sql`false`))
  }

  // The one place that says what a filter means, so that a page, its total and the counts cannot disagree.
  function matching({ ids, personId, unread, delivery, classification, resolved, proposer, admission, text = "", anyOf, noneOf, participant, from, to }: FindingFilters) {
    const having = (wanted: boolean, condition: SQL) => (wanted ? condition : not(condition))
    return and(
      ids && inArray(tickets.id, ids),
      delivery && eq(tickets.delivery, delivery),
      classification && eq(tickets.classification, classification),
      resolved === undefined ? undefined : having(resolved, exists(resolutionOf)),
      proposer && eq(tickets.proposerKind, proposer),
      admission && exists(admittedAs(admission)),
      unread === undefined || personId === undefined ? undefined : having(!unread, exists(receiptOf(personId))),
      ...wordsOf(text).map(word => or(contains(sql`${tickets.question}`, word), contains(sql`${tickets.reason}`, word))),
      anyOf && carriesOneOf(anyOf),
      noneOf && not(carriesOneOf(noneOf)),
      participant ? or(exists(turnsWith(participant)), exists(resolutionBy(participant))) : undefined,
      from ? gte(tickets.publishedAt, from) : undefined,
      to ? lt(tickets.publishedAt, to) : undefined,
    )
  }

  const readFindings = (personId?: Id, queries: Queries = db) =>
    queries
      .select({
        ticket: tickets,
        resolution: ticketResolutions,
        isRead: personId === undefined ? sql<null>`null` : sql<boolean>`${exists(receiptOf(personId))}`,
        comments: sql<number>`(select count(*)::int from ${ticketTurns} where ${eq(ticketTurns.ticketId, tickets.id)})`,
      })
      .from(tickets)
      .leftJoin(ticketResolutions, eq(ticketResolutions.ticketId, tickets.id))
      .$dynamic()

  const presentClaim = ({ ticket, claim }: { ticket: Ticket; claim: Id }) =>
    and(eq(ticketResolutions.ticketId, ticket.id), eq(ticketResolutions.claim, claim))

  return {
    // The lock on the Belief Space keeps retirements out until the Ticket is stored, and lets two publications of one
    // candidate take turns.
    publish: (ticket, premises) =>
      transaction(async queries => {
        await lockSpace(queries)
        const { operationId, output } = ticket.candidate
        const [earlier] = await queries
          .select()
          .from(tickets)
          .where(
            and(
              eq(tickets.operationId, operationId),
              eq(tickets.resultIndex, output.resultIndex),
              eq(tickets.outputIndex, output.outputIndex),
            ),
          )
        if (earlier) return { status: PublicationStatus.Published, ticket: toTicket(earlier) }
        const outdated = await findOutdated(queries, premises)
        if (outdated.length > 0) return { status: PublicationStatus.Outdated, outdated }
        await queries.insert(tickets).values(toTicketRow(ticket))
        return { status: PublicationStatus.Published, ticket }
      }),

    async find(ticketId, personId) {
      const [row] = await translated(() => readFindings(personId).where(eq(tickets.id, ticketId)))
      if (!row) return null
      const discussion = row.resolution?.snapshot.discussion ?? (await translated(() => readTurns(db, ticketId)))
      const processing = row.resolution && toProcessing(row.resolution)
      return { ...toFinding(row), discussion, processing }
    },

    async findByOperations(operationIds) {
      const rows = await translated(() =>
        readFindings()
          .where(inArray(tickets.operationId, operationIds))
          .orderBy(asc(tickets.operationId), asc(tickets.resultIndex), asc(tickets.outputIndex)),
      )
      return rows.map(row => toRecord(row.ticket, row.resolution))
    },

    // Both reads see one snapshot, so that the total is that of the page also while a Ticket is being published.
    list: ({ order, limit, offset, ...filters }) =>
      transaction(async queries => {
        await queries.execute(sql`set transaction isolation level repeatable read, read only`)
        const matches = matching(filters)
        const rows = await readFindings(filters.personId, queries)
          .where(matches)
          .orderBy(...SORTING[order])
          .limit(limit)
          .offset(offset)
        return { findings: rows.map(toFinding), total: await queries.$count(tickets, matches) }
      }),

    search: ({ text, exact, isTyped, order, limit, ...filters }) =>
      rankedSearch(
        { transaction },
        { from: sql`${tickets}`, filters: matching(filters), id: sql`${tickets.id}`, at: sql`${tickets.publishedAt}`, title: sql`${tickets.question}`, texts: [sql`${tickets.reason}`] },
        { text, exact, isTyped, order, limit },
      ),

    async handoffs({ state, ticketId, limit, now }) {
      const { admission, claim, claimableAt, lastFailure, attempts, snapshot, settledAt } = ticketResolutions
      const resolvedAt = sql<Timestamp>`(${snapshot} ->> 'resolvedAt')`
      const present = sql<HandoffState>`case
        when ${admission} is null and ${claim} is not null and ${claimableAt} > ${now.toISOString()}::timestamptz then ${HandoffState.Running}
        when ${admission} is null then ${HandoffState.Pending}
        when ${isFailedAdmission} then ${HandoffState.Failed}
        else ${HandoffState.Succeeded} end`
      const rows = await translated(() =>
        db
          .select({ ticketId: tickets.id, question: tickets.question, resolvedAt, state: present, attempts, admission, lastFailure, claimableAt, settledAt })
          .from(ticketResolutions)
          .innerJoin(tickets, eq(tickets.id, ticketResolutions.ticketId))
          .where(and(state && eq(present, state), ticketId === undefined ? undefined : eq(tickets.id, ticketId)))
          .orderBy(sql`${resolvedAt}::timestamptz desc`, desc(tickets.id))
          .limit(limit),
      )
      return rows.map(({ admission, claimableAt, lastFailure, ...row }) => ({
        ...row,
        lastFailure: admission?.status === AdmissionStatus.Failed ? admission.failure : lastFailure,
        nextAttemptAt: row.state === HandoffState.Pending ? claimableAt : null,
      }))
    },

    async count(filters) {
      const { personId } = filters
      const isUnread = personId === undefined ? undefined : not(exists(receiptOf(personId)))
      const isPriority = eq(tickets.delivery, ReviewDelivery.Notify)
      const where = (...conditions: SQL[]) => sql<number>`(count(*) filter (where ${and(...conditions)}))::int`
      const [counts] = await translated(() =>
        db
          .select({
            total: sql<number>`count(*)::int`,
            unread: isUnread ? where(isUnread) : sql<null>`null`,
            priority: where(isPriority),
            priorityUnread: isUnread ? where(isPriority, isUnread) : sql<null>`null`,
            resolved: where(exists(resolutionOf)),
            difference: where(eq(tickets.classification, Classification.Difference)),
          })
          .from(tickets)
          .where(matching(filters)),
      )
      return counts!
    },

    async citing(evidence, { except = {}, limit, order = FindingOrder.Oldest } = {}) {
      const named = isNaming(evidence)
      if (!named) return []
      const refused = isNaming(except)
      const rows = await translated(() => {
        const found = db
          .select({ id: tickets.id })
          .from(tickets)
          .where(and(named, refused && not(refused)))
          .orderBy(...SORTING[order])
        return limit === undefined ? found : found.limit(limit)
      })
      return rows.map(({ id }) => id)
    },

    async tagged(tagIds, personId) {
      if (tagIds?.length === 0) return []
      const wanted = sql.join((tagIds ?? []).map(id => sql`${id}::text`), sql`, `)
      const carries = tagIds ? sql`${tickets.tags} ?| array[${wanted}]` : sql`jsonb_array_length(${tickets.tags}) > 0`
      const rows = await translated(() => readFindings(personId).where(carries))
      return rows.map(({ ticket: { id, tags, target, basis, delivery }, isRead }) => ({
        id,
        tags,
        adopted: [target, ...basis.premise_refs],
        isUnreadPriority: delivery === ReviewDelivery.Notify && isRead === false,
      }))
    },

    async findOpen(beliefs, limit) {
      if (beliefs.length === 0) return []
      const shared = sharedWith(beliefs)
      const rows = await translated(() =>
        db
          .select()
          .from(tickets)
          .where(and(not(exists(resolutionOf)), sql`${shared} > 0`))
          .orderBy(desc(shared), asc(tickets.publishedAt), asc(tickets.id))
          .limit(limit),
      )
      return rows.map(toTicket)
    },

    // Reads every discussion, so ask only when a directory or an unknown ID needs it.
    async participants() {
      const speakers = sql`select ${ticketTurns.turn} -> 'speaker' as person from ${ticketTurns}`
      const mentioned = sql`select jsonb_array_elements(${ticketTurns.turn} -> 'mentions') from ${ticketTurns}`
      const resolvers = sql`select (${ticketResolutions.snapshot} -> 'resolver')::jsonb from ${ticketResolutions}`
      const named = sql`(${speakers} union all ${mentioned} union all ${resolvers}) as named`
      const rows = await translated(() => db.execute<{ id: Id }>(sql`select distinct person ->> 'id' as id from ${named} where person ->> 'kind' = ${ActorKind.Human} order by id`))
      return [...rows].map(({ id }) => id)
    },

    async setRead(ticketIds, personId, isRead) {
      const rows = await translated(() => db.select({ id: tickets.id }).from(tickets).where(inArray(tickets.id, ticketIds)))
      const found = rows.map(({ id }) => id)
      if (found.length === 0) return []
      const receipts = and(inArray(ticketReceipts.ticketId, found), eq(ticketReceipts.personId, personId))
      await translated<unknown>(() =>
        isRead
          ? db.insert(ticketReceipts).values(found.map(ticketId => ({ ticketId, personId }))).onConflictDoNothing()
          : db.delete(ticketReceipts).where(receipts),
      )
      return found
    },

    discuss: (ticketId, work) =>
      transaction(async queries => {
        const [row] = await queries.select().from(tickets).where(eq(tickets.id, ticketId)).for("update")
        if (!row) return null
        // Read after the lock, so that they hold everything that was stored before it.
        const [resolved] = await queries.select().from(ticketResolutions).where(eq(ticketResolutions.ticketId, ticketId))
        const discussion = await readTurns(queries, ticketId)
        return work({
          ticket: toTicket(row),
          resolution: resolved?.snapshot ?? null,
          discussion,
          async add(turn) {
            await queries.insert(ticketTurns).values({ ticketId, position: discussion.length, turn })
          },
          async close(snapshot) {
            await queries.insert(ticketResolutions).values({ ticketId, snapshot, attempts: 0, claimableAt: snapshot.resolvedAt })
          },
        })
      }),

    claim: ({ now, leaseEnd }) =>
      transaction(async queries => {
        const [next] = await queries
          .select({ ticketId: ticketResolutions.ticketId })
          .from(ticketResolutions)
          .where(and(isNull(ticketResolutions.admission), lte(ticketResolutions.claimableAt, now.toISOString())))
          .orderBy(asc(ticketResolutions.claimableAt), asc(ticketResolutions.ticketId))
          .limit(1)
          .for("update", { skipLocked: true })
        if (!next) return null
        const [ticket] = await queries.select().from(tickets).where(eq(tickets.id, next.ticketId))
        const claim = crypto.randomUUID()
        const [taken] = await queries
          .update(ticketResolutions)
          .set({ claim, attempts: sql`${ticketResolutions.attempts} + 1`, claimableAt: leaseEnd.toISOString() })
          .where(eq(ticketResolutions.ticketId, next.ticketId))
          .returning()
        return { ticket: toTicket(ticket!), resolution: taken!.snapshot, attempts: taken!.attempts, claim }
      }),

    async renew(handoff, leaseEnd) {
      const renewed = await translated(() =>
        db
          .update(ticketResolutions)
          .set({ claimableAt: leaseEnd.toISOString() })
          .where(presentClaim(handoff))
          .returning({ ticketId: ticketResolutions.ticketId }),
      )
      return renewed.length > 0
    },

    settle(handoff, settlement) {
      const change =
        "admission" in settlement
          ? { admission: settlement.admission, settledAt: settlement.settledAt.toISOString(), lastFailure: null }
          : {
              ...(settlement.lastFailure && { lastFailure: settlement.lastFailure }),
              claimableAt: settlement.claimableAt.toISOString(),
              ...(!settlement.countsAttempt && { attempts: sql`${ticketResolutions.attempts} - 1` }),
            }
      return transaction(async queries => {
        const settled = await queries
          .update(ticketResolutions)
          .set({ ...change, claim: null })
          .where(presentClaim(handoff))
          .returning({ ticketId: ticketResolutions.ticketId })
        if (settled.length === 0) return false
        if ("admission" in settlement && isFailure(settlement.admission)) {
          const { admission, settledAt } = settlement
          await queries.insert(failureOccurrences).values({ at: settledAt.toISOString(), failed: { type: "conclusion_failed", ticketId: handoff.ticket.id, admission } })
        }
        return true
      })
    },

    async restart(ticketId, now) {
      await translated(() =>
        db
          .update(ticketResolutions)
          .set({ admission: null, settledAt: null, attempts: 0, claimableAt: now.toISOString() })
          .where(and(eq(ticketResolutions.ticketId, ticketId), isFailedAdmission)),
      )
    },
  }
}

// How many of these Beliefs a Ticket is about or rests on as a premise.
function sharedWith(beliefs: BeliefRef[]): SQL {
  const cited = sql`jsonb_array_elements(${tickets.basis} -> 'premise_refs' || jsonb_build_array(${tickets.target}))`
  const wanted = sql.join(beliefs.map(ref => sql`${ref.belief_id}::text`), sql`, `)
  return sql`(select count(distinct ref) from ${cited} as ref where ref ->> 'belief_id' in (${wanted}))`
}

async function findOutdated(queries: Queries, premises: BeliefRef[]): Promise<BeliefRef[]> {
  const beliefs = beliefsIn(queries)
  const outdated: BeliefRef[] = []
  for (const ref of premises) {
    const read = await beliefs.get(ref)
    if (read.status !== ReadStatus.Ok || read.value.state === BeliefState.Retired) outdated.push(ref)
  }
  return outdated
}

const readTurns = async (queries: Queries, ticketId: Id): Promise<DiscussionTurn[]> => {
  const rows = await queries
    .select({ turn: ticketTurns.turn })
    .from(ticketTurns)
    .where(eq(ticketTurns.ticketId, ticketId))
    .orderBy(asc(ticketTurns.position))
  return rows.map(({ turn }) => turn)
}

// Whether a Ticket names any of this evidence. Undefined if there is none to look for.
function isNaming({ beliefs = [], sourceIds = [] }: CitedEvidence): SQL | undefined {
  const citedBeliefs = sql`jsonb_array_elements(${tickets.basis} -> 'premise_refs' || jsonb_build_array(${tickets.target}))`
  const citedSources = sql`jsonb_array_elements(${tickets.basis} -> 'source_refs')`
  return or(
    beliefs.length > 0 ? sql`exists (select from ${citedBeliefs} as ref where ${asJson(beliefs)} @> jsonb_build_array(ref))` : undefined,
    sourceIds.length > 0 ? sql`exists (select from ${citedSources} as ref where ${asJson(sourceIds)} @> (ref -> 'source_id'))` : undefined,
  )
}
const asJson = (value: unknown): SQL => sql`${JSON.stringify(value)}::text::jsonb`

const isFailure = ({ status }: AdmissionResult) => status === AdmissionStatus.Failed || status === AdmissionStatus.Rejected
const isFailedAdmission = sql`${ticketResolutions.admission} ->> 'status' in (${AdmissionStatus.Failed}, ${AdmissionStatus.Rejected})`

const carriesOneOf = (tagIds: Id[]): SQL =>
  sql`exists (select from jsonb_array_elements(${tickets.tags}) as tag where ${asJson(tagIds)} @> tag)`

const toRecord = (ticket: TicketRow, resolution: ResolutionRow | null): TicketRecord => ({
  ticket: toTicket(ticket),
  resolution: resolution?.snapshot ?? null,
  intake: resolution && { ticketId: ticket.id, admission: resolution.admission },
})

type FindingRow = { ticket: TicketRow; resolution: ResolutionRow | null; isRead: boolean | null; comments: number }
const toFinding = ({ ticket, resolution, isRead, comments }: FindingRow): Finding => ({ ...toRecord(ticket, resolution), isRead, comments })

const toProcessing = ({ attempts, lastFailure, admission, claim, claimableAt, settledAt }: ResolutionRow): Processing => ({
  attempts,
  lastFailure,
  nextAttemptAt: admission === null && claim === null ? claimableAt : null,
  settledAt,
})

function toTicket(row: TicketRow): Ticket {
  const { operationId, resultIndex, outputIndex, proposerKind, proposerId, ...content } = row
  return {
    ...content,
    candidate: { operationId, output: { resultIndex, outputIndex } },
    proposer: { kind: proposerKind, id: proposerId },
  }
}

function toTicketRow({ candidate, proposer, ...content }: Ticket): typeof tickets.$inferInsert {
  const { operationId, output } = candidate
  return { ...content, operationId, ...output, proposerKind: proposer.kind, proposerId: proposer.id }
}

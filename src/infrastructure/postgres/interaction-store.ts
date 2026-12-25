import { and, asc, desc, eq, exists, isNull, lte, not, or, type SQL, sql } from "drizzle-orm"
import {
  AdmissionStatus,
  type BeliefRef,
  type DiscussionTurn,
  type Id,
  isCurrent,
  PublicationStatus,
  ReadStatus,
  ReviewDelivery,
  type Ticket,
  type TicketRecord,
} from "../../../contracts"
import type { InteractionStore, Processing } from "../../modules/interaction"
import { beliefsIn, lockSpace } from "./canonical-stores"
import type { Database } from "./database"
import { translated } from "./errors"
import { ticketReceipts, ticketResolutions, tickets, ticketTurns } from "./schema/interaction"
import type { Queries } from "./transaction"

type TicketRow = typeof tickets.$inferSelect
type ResolutionRow = typeof ticketResolutions.$inferSelect

export function createInteractionStore({ db, transaction }: Pick<Database, "db" | "transaction">): InteractionStore {
  const resolutionOf = db.select().from(ticketResolutions).where(eq(ticketResolutions.ticketId, tickets.id))
  const receiptOf = (personId: Id) =>
    db
      .select()
      .from(ticketReceipts)
      .where(and(eq(ticketReceipts.ticketId, tickets.id), eq(ticketReceipts.personId, personId)))

  const readFindings = (personId?: Id) =>
    db
      .select({
        ticket: tickets,
        resolution: ticketResolutions,
        isRead: personId === undefined ? sql<null>`null` : sql<boolean>`${exists(receiptOf(personId))}`,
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
      return { ...toRecord(row.ticket, row.resolution), isRead: row.isRead, discussion, processing }
    },

    async findByOperation(operationId) {
      const rows = await translated(() =>
        readFindings()
          .where(eq(tickets.operationId, operationId))
          .orderBy(asc(tickets.resultIndex), asc(tickets.outputIndex)),
      )
      return rows.map(row => toRecord(row.ticket, row.resolution))
    },

    async list({ personId, unread, delivery, classification, resolved, text, limit, offset }) {
      const having = (wanted: boolean, condition: SQL) => (wanted ? condition : not(condition))
      const matches = and(
        delivery && eq(tickets.delivery, delivery),
        classification && eq(tickets.classification, classification),
        resolved === undefined ? undefined : having(resolved, exists(resolutionOf)),
        unread === undefined || personId === undefined ? undefined : having(!unread, exists(receiptOf(personId))),
        text === undefined ? undefined : or(contains(tickets.question, text), contains(tickets.reason, text)),
      )
      const rows = await translated(() =>
        readFindings(personId).where(matches).orderBy(desc(tickets.publishedAt), desc(tickets.id)).limit(limit).offset(offset),
      )
      const total = await translated(() => db.$count(tickets, matches))
      return { findings: rows.map(row => ({ ...toRecord(row.ticket, row.resolution), isRead: row.isRead })), total }
    },

    async citing(beliefs) {
      if (beliefs.length === 0) return []
      const cited = sql`jsonb_array_elements(${tickets.basis} -> 'premise_refs' || jsonb_build_array(${tickets.target}))`
      const wanted = sql.join(beliefs.map(ref => sql`(${ref.belief_id}::text, ${ref.revision}::int)`), sql`, `)
      const rows = await translated(() =>
        db
          .select({ id: tickets.id })
          .from(tickets)
          .where(sql`exists (select from ${cited} as ref where (ref ->> 'belief_id', (ref ->> 'revision')::int) in (${wanted}))`)
          .orderBy(asc(tickets.publishedAt), asc(tickets.id)),
      )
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

    async setRead(ticketId, personId, isRead) {
      const [found] = await translated(() => db.select({ id: tickets.id }).from(tickets).where(eq(tickets.id, ticketId)))
      if (!found) return false
      const receipt = and(eq(ticketReceipts.ticketId, ticketId), eq(ticketReceipts.personId, personId))
      await translated<unknown>(() =>
        isRead
          ? db.insert(ticketReceipts).values({ ticketId, personId }).onConflictDoNothing()
          : db.delete(ticketReceipts).where(receipt),
      )
      return true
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

    async settle(handoff, settlement) {
      const change =
        "admission" in settlement
          ? { admission: settlement.admission, lastFailure: null }
          : {
              lastFailure: settlement.lastFailure,
              claimableAt: settlement.claimableAt.toISOString(),
              ...(!settlement.countsAttempt && { attempts: sql`${ticketResolutions.attempts} - 1` }),
            }
      const settled = await translated(() =>
        db
          .update(ticketResolutions)
          .set({ ...change, claim: null })
          .where(presentClaim(handoff))
          .returning({ ticketId: ticketResolutions.ticketId }),
      )
      return settled.length > 0
    },

    async restart(ticketId, now) {
      const failed = sql`${ticketResolutions.admission} ->> 'status' in (${AdmissionStatus.Failed}, ${AdmissionStatus.Rejected})`
      await translated(() =>
        db
          .update(ticketResolutions)
          .set({ admission: null, attempts: 0, claimableAt: now.toISOString() })
          .where(and(eq(ticketResolutions.ticketId, ticketId), failed)),
      )
    },
  }
}

async function findOutdated(queries: Queries, premises: BeliefRef[]): Promise<BeliefRef[]> {
  const beliefs = beliefsIn(queries)
  const outdated: BeliefRef[] = []
  for (const ref of premises) {
    const read = await beliefs.get(ref)
    if (read.status !== ReadStatus.Ok || !isCurrent(read.value)) outdated.push(ref)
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

// Not LIKE, so that no character of the text is a wildcard.
const contains = (column: typeof tickets.question | typeof tickets.reason, text: string): SQL =>
  sql`strpos(lower(${column}), lower(${text}::text)) > 0`

const toRecord = (ticket: TicketRow, resolution: ResolutionRow | null): TicketRecord => ({
  ticket: toTicket(ticket),
  resolution: resolution?.snapshot ?? null,
  intake: resolution && { ticketId: ticket.id, admission: resolution.admission },
})

const toProcessing = ({ attempts, lastFailure, admission, claim, claimableAt }: ResolutionRow): Processing => ({
  attempts,
  lastFailure,
  nextAttemptAt: admission === null && claim === null ? claimableAt : null,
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

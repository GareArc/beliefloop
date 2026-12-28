import { and, asc, desc, eq, gt, inArray, lt, type SQL, sql } from "drizzle-orm"
import type { Id } from "@beliefloop/contracts"
import { type Answer, type AnswerEnd, AnswerState, type AssistantStore, type ConversationRecord, type EndedAnswer, type Message } from "../../modules/assistant"
import type { Database } from "./database"
import { translated } from "./errors"
import { assistantConversations as conversations, assistantMessages as messages } from "../../../db/core/schema/assistant"
import type { Queries } from "./transaction"

type MessageRow = typeof messages.$inferSelect

const LOST_AT_ONCE = 100

function toAnswer({ id, text, citations, state, failure, createdAt, endedAt }: MessageRow): Answer {
  const written = { id, role: "assistant" as const, text, citations: citations ?? [], createdAt }
  if (state === AnswerState.Running) return { ...written, state }
  const end = (state === AnswerState.Failed ? { state, failure: failure! } : { state: state! }) as AnswerEnd
  return { ...written, ...end, endedAt: endedAt! }
}
const toMessage = (row: MessageRow): Message => (row.role === "member" ? { id: row.id, role: row.role, text: row.text, createdAt: row.createdAt } : toAnswer(row))

export function createAssistantStore({ db, transaction }: Pick<Database, "db" | "transaction">): AssistantStore {
  const own = (personId: Id, conversationId: Id) => and(eq(conversations.id, conversationId), eq(conversations.personId, personId))
  const isRunning = eq(messages.state, AnswerState.Running)

  // Whoever changes the messages of a conversation and its time locks the conversation first, so that none waits for another
  // in a circle.
  const lock = async (queries: Queries, which: SQL | undefined) => (await queries.select({ id: conversations.id }).from(conversations).where(which).for("update")).length > 0
  const touch = (queries: Queries, ids: Id[], updatedAt: string) => queries.update(conversations).set({ updatedAt }).where(inArray(conversations.id, ids))

  async function read(which: SQL | undefined, page?: { limit: number; offset: number }): Promise<ConversationRecord[]> {
    // Read by the unique index on the conversation and the position.
    const of = sql`from ${messages} where ${messages.conversationId} = ${conversations.id}`
    const query = db
      .select({
        id: conversations.id,
        title: conversations.title,
        createdAt: conversations.createdAt,
        updatedAt: conversations.updatedAt,
        firstQuestion: sql<string | null>`(select ${messages.text} ${of} and ${messages.position} = 0)`,
        messageCount: sql<number>`(select count(*)::int ${of})`,
        isAnswering: sql<boolean>`exists (select 1 ${of} and ${messages.state} = ${AnswerState.Running})`,
      })
      .from(conversations)
      .where(which)
      .orderBy(desc(conversations.updatedAt), desc(conversations.id))
    return translated(() => (page ? query.limit(page.limit).offset(page.offset) : query))
  }

  return {
    async list(personId, page) {
      const ofPerson = eq(conversations.personId, personId)
      const [found, [counted]] = await Promise.all([read(ofPerson, page), translated(() => db.select({ total: sql<number>`count(*)::int` }).from(conversations).where(ofPerson))])
      return { conversations: found, total: counted!.total }
    },

    async create({ id, personId, title, createdAt }) {
      await translated(() => db.insert(conversations).values({ id, personId, title, createdAt, updatedAt: createdAt }))
    },

    async find(personId, conversationId) {
      const [conversation] = await read(own(personId, conversationId))
      if (!conversation) return null
      const rows = await translated(() => db.select().from(messages).where(eq(messages.conversationId, conversationId)).orderBy(asc(messages.position)))
      // Something can have been said between the two reads. The messages are the later one.
      return { conversation: { ...conversation, firstQuestion: rows[0]?.text ?? null, messageCount: rows.length, isAnswering: rows.some(({ state }) => state === AnswerState.Running) }, messages: rows.map(toMessage) }
    },

    remove: async (personId, conversationId) => (await translated(() => db.delete(conversations).where(own(personId, conversationId)).returning({ id: conversations.id }))).length > 0,

    ask: ({ personId, conversationId, question, answerId, aliveUntil, limits }) =>
      transaction(async queries => {
        await queries.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`assistant:${personId}`}, 0))`)
        if (!(await lock(queries, own(personId, conversationId)))) return "not_found"
        const [known] = await queries
          .select({ count: sql<number>`count(*)::int`, isAnswering: sql<boolean>`coalesce(bool_or(${isRunning}), false)` })
          .from(messages)
          .where(eq(messages.conversationId, conversationId))
        const { count, isAnswering } = known!
        if (isAnswering) return "answering"
        if (count + 2 > limits.messages) return "full"
        // One whose process was not heard of in time is over, also if nobody has ended it yet.
        const others = queries.select({ id: messages.id }).from(messages).innerJoin(conversations, eq(conversations.id, messages.conversationId))
        if ((await others.where(and(eq(conversations.personId, personId), isRunning, gt(messages.aliveUntil, question.createdAt)))).length >= limits.answers) return "busy"
        const said = await queries.select({ role: messages.role, text: messages.text }).from(messages).where(eq(messages.conversationId, conversationId)).orderBy(desc(messages.position)).limit(limits.said)
        const { id, role, text, createdAt } = question
        await queries.insert(messages).values([
          { id, conversationId, position: count, role, text, createdAt },
          { id: answerId, conversationId, position: count + 1, role: "assistant", text: "", citations: [], state: AnswerState.Running, createdAt, aliveUntil },
        ])
        await touch(queries, [conversationId], createdAt)
        return { said: said.reverse() }
      }),

    async save(answerId, { text, citations, aliveUntil }) {
      const [saved] = await translated(() =>
        db
          .update(messages)
          .set({ text, citations, aliveUntil })
          .where(and(eq(messages.id, answerId), isRunning))
          .returning({ stopRequestedAt: messages.stopRequestedAt }),
      )
      if (!saved) return "ended"
      return saved.stopRequestedAt === null ? "running" : "stopped"
    },

    finish: (conversationId, answerId, end, written) =>
      transaction(async queries => {
        if (!(await lock(queries, eq(conversations.id, conversationId)))) return null
        const failure = end.state === AnswerState.Failed ? end.failure : null
        const which = and(eq(messages.id, answerId), eq(messages.conversationId, conversationId))
        const [ended] = await queries
          .update(messages)
          .set({ ...written, state: end.state, failure: failure ?? sql`null`, endedAt: end.endedAt, aliveUntil: null, stopRequestedAt: null })
          .where(and(which, isRunning))
          .returning()
        if (ended) await touch(queries, [conversationId], end.endedAt)
        const [stands] = ended ? [ended] : await queries.select().from(messages).where(which)
        return stands ? (toAnswer(stands) as EndedAnswer) : null
      }),

    async findAnswer(personId, conversationId, answerId) {
      const [found] = await translated(() =>
        db
          .select({ message: messages })
          .from(messages)
          .innerJoin(conversations, eq(conversations.id, messages.conversationId))
          .where(and(own(personId, conversationId), eq(messages.id, answerId), eq(messages.role, "assistant"))),
      )
      return found ? toAnswer(found.message) : null
    },

    async requestStop(answerId, at) {
      await translated(() => db.update(messages).set({ stopRequestedAt: at }).where(and(eq(messages.id, answerId), isRunning)))
    },

    async failLost(now, failure) {
      const isLost = and(isRunning, lt(messages.aliveUntil, now))
      const lost = await translated(() => db.select({ id: messages.conversationId }).from(messages).where(isLost).limit(LOST_AT_ONCE))
      if (lost.length === 0) return 0
      return transaction(async queries => {
        // One that somebody else ends right now needs nobody any more.
        const free = await queries.select({ id: conversations.id }).from(conversations).where(inArray(conversations.id, lost.map(({ id }) => id))).for("update", { skipLocked: true })
        if (free.length === 0) return 0
        const ended = await queries
          .update(messages)
          .set({ state: AnswerState.Failed, failure, endedAt: now, aliveUntil: null, stopRequestedAt: null })
          .where(and(inArray(messages.conversationId, free.map(({ id }) => id)), isLost))
          .returning({ id: messages.conversationId })
        if (ended.length > 0) await touch(queries, ended.map(({ id }) => id), now)
        return ended.length
      })
    },
  }
}

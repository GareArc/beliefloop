import { sql } from "drizzle-orm"
import { foreignKey, index, integer, pgTable, unique, uniqueIndex } from "drizzle-orm/pg-core"
import type { Id, OperationFailure } from "@beliefloop/contracts"
import type { AnswerState, Citation } from "../../../src/modules/assistant"
import { exactText, instant, jsonb } from "../../columns"

// The conversations of a member with the assistant. They are private and no Source. Deleting one deletes its messages.
export const assistantConversations = pgTable(
  "assistant_conversations",
  {
    id: exactText().$type<Id>().primaryKey(),
    personId: exactText("person_id").$type<Id>().notNull(),
    title: exactText(),
    createdAt: instant("created_at").notNull(),
    updatedAt: instant("updated_at").notNull(),
  },
  table => [index("assistant_conversations_person_index").on(table.personId, table.updatedAt)],
)

// `position` counts from zero: a question, then its answer.
export const assistantMessages = pgTable(
  "assistant_messages",
  {
    id: exactText().$type<Id>().primaryKey(),
    conversationId: exactText("conversation_id").$type<Id>().notNull(),
    position: integer().notNull(),
    role: exactText().$type<"member" | "assistant">().notNull(),
    text: exactText().notNull(),
    // The rest is null for a question.
    citations: jsonb().$type<Citation[]>(),
    state: exactText().$type<AnswerState>(),
    failure: jsonb().$type<OperationFailure>(),
    createdAt: instant("created_at").notNull(),
    endedAt: instant("ended_at"),
    // While it is running: when the process that writes it is taken for dead, unless it says otherwise before.
    aliveUntil: instant("alive_until"),
    stopRequestedAt: instant("stop_requested_at"),
  },
  table => [
    unique("assistant_messages_position_unique").on(table.conversationId, table.position),
    foreignKey({ name: "assistant_messages_conversation_fk", columns: [table.conversationId], foreignColumns: [assistantConversations.id] }).onDelete("cascade"),
    // At most one answer of a conversation is being written, in whatever process.
    uniqueIndex("assistant_messages_running_unique").on(table.conversationId).where(sql`${table.state} = 'running'`),
  ],
)

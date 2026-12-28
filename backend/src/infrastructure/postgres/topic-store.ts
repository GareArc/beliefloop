import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm"
import type { TopicStore } from "../../modules/topics"
import type { Database } from "./database"
import { translated } from "./errors"
import { tagPins, tags } from "../../../db/core/schema/topics"

// The least pg_trgm word similarity that counts as resembling.
const RESEMBLES = 0.3

export function createTopicStore({ db }: Pick<Database, "db">): TopicStore {
  return {
    // The insert waits for another one of the same key to end, and the read after it then sees that row.
    async add(tag) {
      await translated(() => db.insert(tags).values(tag).onConflictDoNothing({ target: tags.key }))
      const [stored] = await translated(() => db.select().from(tags).where(eq(tags.key, tag.key)))
      return stored!
    },

    find: async tagIds => translated(() => db.select().from(tags).where(tagIds === null ? undefined : inArray(tags.id, tagIds))),

    // A name counts if a part of the text resembles it, so that the long text of a Belief finds a short name. A short text
    // also finds a description that holds something like it.
    async resembling(text, limit) {
      const similarity = sql<number>`greatest(word_similarity(${tags.key}, ${text}::text), word_similarity(${text}::text, ${tags.key} || ' ' || ${tags.description}))`
      const rows = await translated(() =>
        db.select({ tag: tags }).from(tags).where(gte(similarity, RESEMBLES)).orderBy(desc(similarity), asc(tags.key)).limit(limit),
      )
      return rows.map(({ tag }) => tag)
    },

    async pinsOf(personId) {
      const rows = await translated(() => db.select({ tagId: tagPins.tagId }).from(tagPins).where(eq(tagPins.personId, personId)))
      return rows.map(({ tagId }) => tagId)
    },

    async setPin(tagId, personId, isPinned) {
      const pin = and(eq(tagPins.tagId, tagId), eq(tagPins.personId, personId))
      await translated<unknown>(() =>
        isPinned ? db.insert(tagPins).values({ tagId, personId }).onConflictDoNothing() : db.delete(tagPins).where(pin),
      )
    },
  }
}

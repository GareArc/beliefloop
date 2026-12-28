import { and, eq, gte, inArray, lt, type SQL, sql } from "drizzle-orm"
import type { Timestamp } from "@beliefloop/contracts"
import type { RecordSearch } from "../../application/discovery"
import { contained, isIn, listOf } from "./canonical-stores"
import type { Database } from "./database"
import { translated } from "./errors"
import { linesHolding, rankedSearch } from "./ranked-search"
import { beliefs, sources } from "../../../db/core/schema/cognition"

// Empty for a capture that is no text. The Providers admit a text only as valid UTF-8 without NUL.
const CONTENT = sql`case when ${sources.mediaType} like 'text/%' then convert_from(${sources.bytes}, 'UTF8') else '' end`
const within = (column: typeof beliefs.createdAt | typeof sources.capturedAt, from?: Timestamp, to?: Timestamp): (SQL | undefined)[] => [from ? gte(column, from) : undefined, to ? lt(column, to) : undefined]

// The search of the product over the canonical tables. It writes nothing, and nothing of the Cognitive Core uses it.
export function createRecordSearch({ db, transaction }: Pick<Database, "db" | "transaction">): RecordSearch {
  return {
    searchBeliefs({ state, kind, ids, from, to, near, ...query }) {
      const { id, createdAt, claim, subject, aspect, scope } = beliefs
      const filters = and(isIn(state), kind && eq(beliefs.kind, kind), ids && sql`${id} in ${listOf(ids)}`, ...within(createdAt, from, to))
      // The filters apply before the limit, so that the first few are of what they let through.
      const nearest = near && sql`(
        select wanted.id, row_number() over (order by wanted.place) as place
        from jsonb_array_elements_text(${contained(near.ids)}) with ordinality as wanted(id, place)
        inner join ${beliefs} on ${id} = wanted.id
        where ${filters ?? sql`true`} order by wanted.place limit ${near.limit}
      ) as nearest`
      return rankedSearch(
        { transaction },
        {
          from: nearest ? sql`${beliefs} left join ${nearest} on nearest.id = ${id}` : sql`${beliefs}`,
          filters,
          id: sql`${id}`,
          at: sql`${createdAt}`,
          title: sql`${claim}`,
          texts: [subject, aspect, scope].map(column => sql`${column}`),
          near: near && sql`nearest.place`,
        },
        query,
      )
    },

    searchSources({ from, to, ...query }) {
      const { id, capturedAt, originLocation, originVersion } = sources
      return rankedSearch(
        { transaction },
        {
          // Decoded once for each capture, and only if there is a text to look for.
          from: query.isTyped || query.text === undefined ? sql`${sources}` : sql`${sources} cross join lateral (select ${CONTENT} as text offset 0) as content`,
          filters: and(...within(capturedAt, from, to)),
          id: sql`${id}`,
          at: sql`${capturedAt}`,
          title: sql`${originLocation}`,
          texts: [sql`coalesce(${originVersion}, '')`, sql`content.text`],
        },
        query,
      )
    },

    linesOf: (sourceIds, words) =>
      sourceIds.length === 0 ? Promise.resolve(new Map()) : translated(() => linesHolding(db, sql`select ${sources.id} as id, ${CONTENT} as text from ${sources} where ${inArray(sources.id, sourceIds)}`, words)),
  }
}

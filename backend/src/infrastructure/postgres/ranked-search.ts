import { and, or, type SQL, sql } from "drizzle-orm"
import { type Ranked, type RankedQuery, type RankedRows, RankOrder, Tier, UNSPACED, wordsOf } from "../../shared/ranked"
import type { Database } from "./database"

// A search reads the text of every record that the filters let through. It gives up early, so that a large Workspace
// cannot hold the connections of the server.
const SEARCH_LIMIT_MS = 5_000

export type Searched = {
  from: SQL
  // What the filters of the owner let through.
  filters?: SQL
  id: SQL
  // Breaks a tie. The ID, unless the public key holds more than that.
  key?: SQL
  at: SQL
  title: SQL
  // What is searched beside the title. Read only if there are words.
  texts?: SQL[]
  // The place in another search that found it, from 1 on, or null.
  near?: SQL
}

// Not LIKE, so that no character of the text is a wildcard.
export const contains = (text: SQL, word: string): SQL => sql`strpos(lower(${text}), lower(${word}::text)) > 0`

const startsWord = (title: SQL, start: string): SQL => {
  if (new RegExp(`^[${UNSPACED}]`).test(start)) return contains(title, start)
  const literal = start.toLowerCase().replace(/[!-/:-@[-`{-~]/g, "\\$&")
  return sql`lower(${title}) ~ ${`(^|[^[:alnum:]]|[${UNSPACED}])${literal}`}::text`
}

// The first records in the order that `compareRanked` describes, and how many there are, in one statement.
export function rankedSearch(database: Pick<Database, "transaction">, { from, filters, id, key = id, at, title, texts = [], near }: Searched, { text, exact = null, isTyped = false, order, limit }: RankedQuery): Promise<RankedRows> {
  const words = wordsOf(text)
  const inTitle = and(...words.map(word => contains(title, word))) ?? sql`true`
  const isExact = exact === null ? sql`false` : sql`${id} = ${exact}`
  const isFound = isTyped ? and(inTitle, startsWord(title, words.at(-1) ?? "")) : and(...words.map(word => or(...[title, ...texts].map(each => contains(each, word)))))
  const isNear = near && sql`${near} is not null`
  const matches = words.length === 0 ? undefined : isTyped ? isFound : or(isExact, isFound, isNear)
  const tier = isTyped
    ? sql`case when starts_with(lower(${title}), lower(${text!.trim()}::text)) then ${Tier.Exact}::int else ${Tier.Title}::int end`
    : words.length === 0
      ? sql`${Tier.Title}::int`
      : sql`case when ${isExact} then ${Tier.Exact}::int when ${inTitle} then ${Tier.Title}::int when ${isFound} then ${Tier.Text}::int else ${Tier.Near}::int + coalesce(${near ?? sql`0`}, 0)::int end`
  const compared = order === RankOrder.Title ? sql`lower(${title})` : sql`''`
  const sorting = {
    [RankOrder.Relevance]: sql`tier, "at" desc`,
    [RankOrder.Newest]: sql`"at" desc`,
    [RankOrder.Oldest]: sql`"at"`,
    [RankOrder.Title]: sql`title collate "C"`,
  }[order]
  return database.transaction(async queries => {
    await queries.execute(sql`select set_config('statement_timeout', ${String(SEARCH_LIMIT_MS)}, true)`)
    const rows = await queries.execute<Omit<Ranked, "at"> & { at: string | Date; total: number }>(sql`
      select id, tier, "at", title, (count(*) over ())::int as total
      from (select ${id} as id, ${key} as key, ${tier} as tier, ${at} as "at", ${compared} as title from ${from} where ${and(filters, matches) ?? sql`true`}) as found
      order by ${sorting}, key collate "C"
      limit ${limit}`)
    return { rows: [...rows].map(({ id, tier, at, title }) => ({ id, tier, at: new Date(at).toISOString(), title })), total: rows[0]?.total ?? 0 }
  })
}

const LINE = { before: 100, length: 300 }

// Of each text, a part of the line that holds the most of these words, as it stands there. `rows` selects `id` and `text`.
export async function linesHolding(queries: { execute: Database["db"]["execute"] }, rows: SQL, words: string[]): Promise<Map<string, string>> {
  if (words.length === 0) return new Map()
  const line = sql`line`
  const held = sql.join(words.map(word => sql`(${contains(line, word)})::int`), sql` + `)
  const first = sql`least(${sql.join(words.map(word => sql`nullif(strpos(lower(line), lower(${word}::text)), 0)`), sql`, `)})`
  const found = await queries.execute<{ id: string; line: string }>(sql`
    select id, substr(line, greatest(1, first - ${LINE.before}::int), ${LINE.length}::int) as line
    from (${rows}) as texts cross join lateral (
      select line, ${first} as first from unnest(string_to_array(text, E'\n')) with ordinality as lines(line, number)
      where ${or(...words.map(word => contains(line, word)))} order by ${held} desc, number limit 1
    ) as best`)
  return new Map([...found].map(({ id, line }) => [id, line]))
}

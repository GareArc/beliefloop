// The ranked search in PostgreSQL and the one over records in memory have to agree, because one list mixes both.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { type Database, openDatabase } from "../../src/infrastructure/postgres/database"
import { linesHolding, rankedSearch } from "../../src/infrastructure/postgres/ranked-search"
import { rankInMemory, RankOrder } from "../../src/shared/ranked"
import { createEmptyDatabase } from "./support"

let empty: Awaited<ReturnType<typeof createEmptyDatabase>>
let database: Database
beforeAll(async () => {
  empty = await createEmptyDatabase()
  database = openDatabase(empty.url)
})
afterAll(async () => {
  await database.close()
  await empty.drop()
})

const TITLES = ["Upload limits", "The upload rules", "reupload", "Größe der Uploads", "élan (upload)", "100%_done", "a.b*c", "[draft] uploads", "上传限制", "文件上传 rules", "UPLOAD LIMITS", "Zebra", "über uploads", "x_y upload", "tab\tupload", "O'Neil \\ upload"]
// Three times each moment, so that ties are common.
const RECORDS = TITLES.map((title, index) => ({ id: `R-${(index * 7) % TITLES.length}`, at: new Date(Date.UTC(2026, 0, 1 + (index % 5))).toISOString(), title, texts: [index % 3 === 0 ? "Uploads are limited to 20 MB" : "Nothing else"] }))
const from = sql`jsonb_to_recordset(${JSON.stringify(RECORDS.map(({ texts, ...record }) => ({ ...record, body: texts[0] })))}::text::jsonb) as r(id text, at timestamptz, title text, body text)`
const TABLE = { from, id: sql`r.id`, at: sql`r.at`, title: sql`r.title`, texts: [sql`r.body`] }

test.each(["upload", "UPLOAD rules", "limits upl", "上传", "限制", "%", "_", "\\", "'", "a.b*", "[draft] up", "gr", "é", "ü", "(up", "20 mb", "R-7", "nowhere"])("both find, rank and count %j alike, in every order", async text => {
  for (const order of Object.values(RankOrder)) {
    for (const limit of [3, 100]) {
      const query = { text, exact: text, order, limit }
      expect([order, await rankedSearch(database, TABLE, query)]).toEqual([order, rankInMemory(RECORDS, query, id => id)])
      expect([order, await rankedSearch(database, TABLE, { ...query, isTyped: true })]).toEqual([order, rankInMemory(RECORDS, { ...query, isTyped: true }, id => id)])
    }
  }
})

test("without words both list everything", async () => {
  for (const order of Object.values(RankOrder)) {
    const query = { order, limit: 5 }
    expect(await rankedSearch(database, TABLE, query)).toEqual(rankInMemory(RECORDS, query, id => id))
  }
})

test("a line is the first of those that hold the most words, cut around them", async () => {
  const rows = (text: string) => sql`select 'T' as id, ${text}::text as text`
  const lineOf = async (text: string, ...words: string[]) => (await linesHolding(database.db, rows(text), words)).get("T")
  expect(await lineOf("limit\nthe Upload\nupload limit\nlimit upload", "upload", "LIMIT")).toBe("upload limit")
  expect(await lineOf("nothing\n\n", "upload")).toBeUndefined()
  const long = `${"😀".repeat(500)}upload${"x".repeat(500)}`
  expect(await lineOf(long, "upload")).toBe(`${"😀".repeat(100)}upload${"x".repeat(194)}`)
})

import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { eq, sql } from "drizzle-orm"
import { pgTable } from "drizzle-orm/pg-core"
import { OperationErrorCode } from "../../contracts"
import { bytes, exactText, instant, json, jsonb } from "../../src/infrastructure/postgres/columns"
import { createMigratedDatabase } from "./support"

const samples = pgTable("samples", {
  id: exactText().primaryKey(),
  data: bytes(),
  at: instant(),
  asJson: json("as_json"),
  asJsonb: jsonb("as_jsonb"),
})

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>

beforeAll(async () => {
  migrated = await createMigratedDatabase()
  await migrated.database.db.execute(
    sql`create table samples (id text primary key, data bytea, at timestamp(3) with time zone, as_json json, as_jsonb jsonb)`,
  )
})

afterAll(() => migrated.drop())

async function store(values: Omit<typeof samples.$inferInsert, "id">) {
  const id = crypto.randomUUID()
  await migrated.database.db.insert(samples).values({ id, ...values })
  const [row] = await migrated.database.db.select().from(samples).where(eq(samples.id, id))
  return { id, row: row! }
}

test.each<[string, Uint8Array<ArrayBuffer>]>([
  ["empty", new Uint8Array()],
  ["NUL", new Uint8Array([0])],
  ["not UTF-8", new Uint8Array([0xff, 0xfe, 0, 0xe9])],
  ["text that looks like a hex literal", new TextEncoder().encode("\\x00")],
  ["every byte", Uint8Array.from({ length: 256 }, (_, index) => index)],
  ["a view into a larger buffer", Uint8Array.from([1, 2, 3, 4, 5]).subarray(1, 3)],
])("returns the same bytes: %s", async (_, data) => {
  const { row } = await store({ data })
  expect(row.data).toEqual(new Uint8Array(data))
})

test.each(["2026-01-05T09:00:00.120Z", "0001-01-01T00:00:00.000Z", "1883-11-18T12:00:00.001Z", "9999-12-31T23:59:59.999Z"])(
  "returns the same instant: %s",
  async at => {
    expect((await store({ at })).row.at).toBe(at)
  },
)

describe("JSON", () => {
  test.each<[string, unknown]>([
    ["object", { a: [1, null], text: 'x"y' }],
    ["array", ["a", "b"]],
    ["array", []],
    ["string", "plain"],
    ["string", '{"a":1}'],
    ["number", 5],
    ["boolean", true],
  ])("stores a real %s: %j", async (type, value) => {
    const { id, row } = await store({ asJson: value, asJsonb: value })
    expect([row.asJson, row.asJsonb]).toEqual([value, value])
    const [types] = await migrated.database.db.execute(
      sql`select json_typeof(as_json) as json, jsonb_typeof(as_jsonb) as jsonb from samples where id = ${id}`,
    )
    expect(types).toEqual({ json: type, jsonb: type })
  })
})

describe("text that PostgreSQL cannot store exactly", () => {
  test.each([
    ["NUL", "secret\u0000"],
    ["a lone surrogate", "secret\ud800"],
  ])("is refused, and the transaction leaves nothing behind: %s", async (_, id) => {
    const before = await migrated.database.db.$count(samples)
    const failed = migrated.database.transaction(async queries => {
      await queries.insert(samples).values({ id: crypto.randomUUID() })
      await queries.insert(samples).values({ id })
    })
    const error = await failed.catch(error => error)
    expect(error.toFailure()).toMatchObject({ code: OperationErrorCode.InvalidInput, retryable: false })
    expect(Bun.inspect(error)).not.toContain("secret")
    expect(await migrated.database.db.$count(samples)).toBe(before)
  })

  test("keeps every well-formed character", async () => {
    const id = "é 中 \u{1F600} \u0001 \ufffd"
    await migrated.database.db.insert(samples).values({ id })
    expect(await migrated.database.db.select({ id: samples.id }).from(samples).where(eq(samples.id, id))).toEqual([{ id }])
  })
})

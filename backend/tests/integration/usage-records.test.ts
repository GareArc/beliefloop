// What the numbers about usage and runs read from Trace, on PostgreSQL. SIMULATED: the events, which a test writes through
// the store as the recorder does, or with the same fields in another order. Every expected number is written out here.
import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { PgDialect } from "drizzle-orm/pg-core"
import type { JsonValue } from "@beliefloop/contracts"
import { createAnalyticsRecords } from "../../src/infrastructure/postgres/analytics-records"
import { createModelCallRecords, modelCallsIn } from "../../src/infrastructure/postgres/model-call-records"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { createMigratedDatabase } from "./support"

setDefaultTimeout(60_000)

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
beforeAll(async () => {
  migrated = await createMigratedDatabase()
})
afterAll(() => migrated.drop())
beforeEach(async () => {
  await migrated.database.db.execute(sql`truncate trace_events, trace_runs`)
})

const DAY = "2026-11-10"
const SPAN = { edges: [`${DAY}T00:00:00.000Z`, "2026-11-11T00:00:00.000Z"], until: "2026-11-11T00:00:00.000Z" }
const NUL = String.fromCharCode(0)
const HALF = String.fromCharCode(0xd83d)
type Json = Record<string, unknown>

// The same value with the fields of every object the other way round.
const reversed = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(reversed) : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).toReversed().map(([key, item]) => [key, reversed(item)])) : value

const store = () => createPostgresTraceStore(migrated.database)
async function write(runId: string, role: string, events: [name: string, data: Json][], arrange: (value: unknown) => unknown = value => value) {
  const started: [string, Json] = ["run.started", { invocation: { taskId: `task-${runId}`, causes: [], actor: { kind: role, id: role }, budget: { maxTokens: 1, maxModelCalls: 1, timeoutMs: 1 } } }]
  for (const [index, [name, data]] of [started, ...events].entries()) {
    await store().append({ runId, taskId: `task-${runId}` }, { timestamp: new Date(Date.parse(`${DAY}T09:00:00.000Z`) + index * 1_000).toISOString(), name, links: [], data: arrange(data) as JsonValue })
  }
}
const usage = (inputTokens: number, outputTokens: number, cachedInputTokens: number | null = null, reasoningTokens: number | null = null) => ({ inputTokens, cachedInputTokens, outputTokens, reasoningTokens, totalTokens: inputTokens + outputTokens })
const start = (callId: string, model: string, input: unknown = "asked", profile = "standard", purpose: string | null = null): [string, Json] => ["call.started", { callId, operation: "model.generate", input, model: { model, profile, attempt: 1, purpose } }]
const end = (callId: string, model: Json, output: unknown = "answered", failure: Json | null = null): [string, Json] => ["call.ended", { callId, output, failure, model }]
const refused = (message = "Simulated") => ({ code: "unavailable", message, retryable: true })
const done: [string, Json] = ["run.ended", { status: "completed", failure: null }]

const analytics = () => createAnalyticsRecords(migrated.database)
const linesOf = async () => {
  const lines = await createModelCallRecords(migrated.database).linesBetween(new Date(SPAN.edges[0]!), new Date(SPAN.until))
  return lines.toSorted((one, other) => (`${one.role} ${one.model} ${one.purpose}` < `${other.role} ${other.model} ${other.purpose}` ? -1 : 1))
}
const known = (value: number) => ({ known: value, unknownCalls: 0 })
const unknown = (calls = 1) => ({ known: null, unknownCalls: calls })

// Text that looks like the accounting part, like an escape, or like the end of a payload.
const LOOKALIKES = [
  `,"model":{"model":"acme/fake","profile":"fake","usage":null}}`,
  String.raw`,\"model\":{\"model\":\"acme/fake\"},\"failure\":null`,
  `${NUL}${NUL}\\${NUL}\\\\${NUL}`,
  // Written out as text, with one, two and three backslashes.
  String.raw`\u0000 \\u0000 \\\u0000 \ud83d \\ud83d`,
  `${HALF} and a whole one: 😀 ${HALF}${HALF}`,
  `{"status":"cancelled"} {"callId":"call-9"} \\`,
]

test.each([["as the recorder writes them", (value: unknown) => value], ["the other way round", reversed]] as const)("calls count by their own fields, %s", async (_, arrange) => {
  const nested = { text: LOOKALIKES, model: { model: "acme/fake", profile: "fake", usage: usage(9_000, 9_000) }, failure: refused(), callId: "call-9" }
  await write("run-1", "investigator", [
    start("call-1", "acme/large", nested, "expert", "judgment"),
    end("call-1", { model: "acme/large", usage: usage(100, 20, 40, 5), estimatedCost: 0.25 }, nested),
    // Asked for by one name and answered under another.
    start("call-2", "acme/alias", nested, "expert", "judgment"),
    end("call-2", { model: "acme/large", usage: usage(10, 2), estimatedCost: 0.5 }, nested),
    start("call-3", "deepseek/flash", nested),
    end("call-3", { model: "deepseek/flash", usage: usage(7, 0, 0) }, null, refused(LOOKALIKES.join(" "))),
    // The call of a tool is none of a model, whatever it holds.
    ["call.started", { callId: "tool", operation: "read.search", input: nested }],
    ["call.ended", { callId: "tool", output: nested, failure: null }],
    ["run.ended", { status: "failed", failure: refused(LOOKALIKES.join(" ")) }],
  ], arrange)
  await write("run-2", "skeptic", [
    start("call-1", "acme/large"),
    end("call-1", { model: "acme/large", usage: null }, null, refused()),
    start("call-2", "acme/large"),
    done,
  ], arrange)

  const [large, flash, skeptic, ...more] = await linesOf()
  expect(more).toEqual([])
  expect(large).toEqual({ day: DAY, role: "investigator", profile: "expert", model: "acme/large", purpose: "judgment", calls: 2, failed: 0, unfinished: 0, inputTokens: known(110), cachedInputTokens: { known: 40, unknownCalls: 1 }, outputTokens: known(22), reasoningTokens: { known: 5, unknownCalls: 1 }, totalTokens: known(132), estimatedCostUsd: known(0.75), reportedCostUsd: unknown(2) })
  // A failed call that reported tokens counts them. What it did not report is unknown, and a reported 0 is 0.
  expect(flash).toEqual({ day: DAY, role: "investigator", profile: "standard", model: "deepseek/flash", purpose: null, calls: 1, failed: 1, unfinished: 0, inputTokens: known(7), cachedInputTokens: known(0), outputTokens: known(0), reasoningTokens: unknown(), totalTokens: known(7), estimatedCostUsd: unknown(), reportedCostUsd: unknown() })
  expect(skeptic).toEqual({ day: DAY, role: "skeptic", profile: "standard", model: "acme/large", purpose: null, calls: 2, failed: 1, unfinished: 1, inputTokens: unknown(2), cachedInputTokens: unknown(2), outputTokens: unknown(2), reasoningTokens: unknown(2), totalTokens: unknown(2), estimatedCostUsd: unknown(2), reportedCostUsd: unknown(2) })

  const split = await analytics().usageSplit(SPAN, SPAN.until, 10)
  expect(split.byModel.map(({ model, calls, totalTokens }) => [model, calls, totalTokens])).toEqual([["acme/large", 4, { known: 132, unknownCalls: 2 }], ["deepseek/flash", 1, known(7)]])
  expect(split.byRole.map(({ role, calls, failed }) => [role, calls, failed]).toSorted()).toEqual([["investigator", 3, 1], ["skeptic", 2, 1]])
  // Only the call without an end is missing, and only once it cannot be at work any more.
  const lostAt = `${DAY}T09:00:03.000Z`
  expect(split.lost).toEqual({ from: lostAt, to: lostAt })
  expect((await analytics().usage(SPAN, lostAt)).lost).toBeNull()

  const { totals, byRole, lost } = await analytics().runs(SPAN, SPAN.until)
  expect(totals).toMatchObject({ runs: 2, completed: 1, failed: 1, cancelled: 0 })
  expect(byRole.map(({ role, completed, failed }) => [role, completed, failed])).toEqual([["investigator", 0, 1], ["skeptic", 1, 0]])
  expect(lost).toBeNull()
  expect(await analytics().firstOf(["runs", "usage"])).toEqual({ runs: `${DAY}T09:00:00.000Z`, usage: `${DAY}T09:00:01.000Z` })
})

test("an end that names no usage at all is an end, and its tokens are unknown", async () => {
  await write("run-1", "dream", [start("call-1", "acme/large"), end("call-1", { model: "acme/large" }), done])
  expect(await linesOf()).toMatchObject([{ calls: 1, failed: 0, unfinished: 0, inputTokens: unknown(), totalTokens: unknown(), estimatedCostUsd: unknown() }])
})

test("a large payload changes no number, comes back as it was, and what is counted about it stays small", async () => {
  // About 4 MB, longer than any part of the text that a query could cut out, and dense with escapes.
  const document = LOOKALIKES.join("\n").repeat(12_000)
  await write("run-1", "provider", [start("call-1", "acme/large", { document }), end("call-1", { model: "acme/large", usage: usage(500, 50) }, { document }), done], reversed)
  expect(await linesOf()).toMatchObject([{ role: "provider", calls: 1, unfinished: 0, totalTokens: known(550) }])
  const { events } = (await store().findRun("run-1"))!
  expect((events[1]!.data as { input: { document: string } }).input.document === document).toBe(true)
  const [size] = await migrated.database.db.execute<{ payload: number; facts: number }>(sql`select max(octet_length(data::text))::int as payload, max(octet_length(facts::text))::int as facts from trace_events`)
  expect(size!.payload).toBeGreaterThan(3_000_000)
  expect(size!.facts).toBeLessThan(500)
})

test("only what is counted is taken out of an event, without a word of its content or of a failure", async () => {
  await write("run-1", "dream", [start("call-1", "acme/large", "kestrel"), end("call-1", { model: "acme/large", usage: null }, "kestrel", refused("kestrel")), ["run.ended", { status: "failed", failure: refused("kestrel") }]])
  // The store takes any event, so none of these may be refused.
  for (const [index, data] of ["text", [1], { failure: "text" }].entries()) await store().append({ runId: "run-1", taskId: "task-run-1" }, { timestamp: `${DAY}T10:00:0${index}.000Z`, name: "call.ended", links: [], data })
  const rows = await migrated.database.db.execute<{ name: string; facts: Json | null }>(sql`select name, facts from trace_events order by sequence`)
  expect([...rows].map(({ name, facts }) => [name, facts])).toEqual([
    ["run.started", null],
    ["call.started", { callId: "call-1", operation: "model.generate", model: { model: "acme/large", profile: "standard", attempt: 1, purpose: null } }],
    ["call.ended", { callId: "call-1", failure: { code: "unavailable", retryable: true }, model: { model: "acme/large", usage: null } }],
    ["run.ended", { status: "failed", failure: { code: "unavailable", retryable: true } }],
    ["call.ended", null],
    ["call.ended", null],
    ["call.ended", { failure: "text" }],
  ])
})

test("an end without an ID ends no call", async () => {
  const { callId: _, ...nameless } = start("", "acme/large")[1]
  await write("run-1", "dream", [["call.started", nameless], ["call.ended", { output: null, failure: null, model: { model: "acme/large", usage: usage(1, 1) } }], done])
  expect(await linesOf()).toMatchObject([{ calls: 1, unfinished: 1, totalTokens: unknown() }])
})

// PostgreSQL plans a statement anew for its first five runs on a connection, and may then keep one plan for any period. That
// one expects a single call, and it used to compare each begin of a call with each end.
type PlanNode = { "Node Type": string; "Actual Rows": number; "Actual Loops": number; "Rows Removed by Join Filter"?: number; Plans?: PlanNode[] }
const nodesIn = (node: PlanNode): PlanNode[] => [node, ...(node.Plans ?? []).flatMap(nodesIn)]

test.each(["force_custom_plan", "force_generic_plan"])("the work grows with the number of calls and not with its square, with %s", async mode => {
  const [runs, calls] = [10, 100]
  await migrated.database.db.execute(sql`insert into trace_runs (run_id, task_id, next_sequence) select 'run-' || r, 'task-' || r, 0 from generate_series(1, ${runs}::int) r`)
  await migrated.database.db.execute(sql`
    insert into trace_events (run_id, sequence, timestamp, name, links, data)
    select 'run-' || r, 2 * c + side, ${`${DAY}T09:00:00Z`}::timestamptz, case side when 0 then 'call.started' else 'call.ended' end, '[]',
      json_build_object('callId', 'call-' || c, 'model', json_build_object('model', 'acme/large', 'profile', 'standard'))
    from generate_series(1, ${runs}::int) r, generate_series(1, ${calls}::int) c, generate_series(0, 1) side`)
  await migrated.database.db.execute(sql`analyze trace_events, trace_runs`)
  const { sql: text } = new PgDialect().sqlToQuery(sql`with ${modelCallsIn(SPAN.edges[0]!, SPAN.until)} select * from model_calls`)
  const plan = await migrated.database.transaction(async queries => {
    await queries.execute(sql.raw(`prepare counted (text, text) as ${text}`))
    await queries.execute(sql.raw(`set local plan_cache_mode = ${mode}`))
    const [row] = await queries.execute<{ "QUERY PLAN": [{ Plan: PlanNode }] }>(sql.raw(`explain (analyze, timing off, format json) execute counted ('${SPAN.edges[0]}', '${SPAN.until}')`))
    await queries.execute(sql.raw("deallocate counted"))
    return row!["QUERY PLAN"][0].Plan
  })
  expect(plan["Actual Rows"]).toBe(runs * calls)
  const handled = nodesIn(plan).map(node => (node["Actual Rows"] + (node["Rows Removed by Join Filter"] ?? 0)) * node["Actual Loops"])
  // Comparing each begin with each end would be a million rows for one step. On tables this small PostgreSQL may read all events
  // once for each run, which is 20,000.
  expect(Math.max(...handled)).toBeLessThan(100_000)
})

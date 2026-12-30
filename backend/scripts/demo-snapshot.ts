import { SQL } from "bun"
import { TraceEventName } from "@beliefloop/contracts"
import { DOCUMENTS, PULL_REQUESTS } from "../evals/development/scenario"
import { migrateDatabase } from "../src/infrastructure/postgres/database"
import { MIGRATIONS_FOLDER } from "../tests/integration/support"

// The rows of one finished run of the development demo, for a replay without models.
type Row = Record<string, unknown>
export type Snapshot = { recordedAt: string; revision: string; tables: Record<string, Row[]> }

// The screens show judgments, dispositions, usage and, of all calls, what was searched, opened and waited for and what
// Dream checked. What a model was sent, what it answered and every other intermediate result is left out.
function sanitizeTrace(events: Row[]): Row[] {
  type Call = { callId?: string; operation?: string; model?: unknown }
  const callOf = ({ run_id, data }: Row) => `${run_id} ${(data as Call).callId}`
  const isStart = ({ name }: Row) => name === TraceEventName.CallStarted
  const isHidden = ({ data }: Row) => Boolean((data as Call).model) || !/^(read\.|projection\.wait$|dream\.maintain$)/.test((data as Call).operation ?? "")
  const hidden = new Set(events.filter(event => isStart(event) && isHidden(event)).map(callOf))
  return events.map(event => {
    if (event.name !== TraceEventName.CallStarted && event.name !== TraceEventName.CallEnded) return event
    if (!hidden.has(callOf(event))) return event
    return { ...event, data: { ...(event.data as object), ...(isStart(event) ? { input: "Left out of the replay" } : { output: null }) } }
  })
}

const FORBIDDEN = [/\bsk-[A-Za-z0-9_-]{16,}/, /\bBearer\s+\S/i, /proxy-injected/, /postgres(ql)?:\/\//, /reasoning_content/, /[\w.+-]+@[\w-]+\.[a-z]{2,}/i]

// Throws unless the run is finished, holds the invented scenario only and shows nothing that looks like a secret.
export function checkSnapshot({ tables }: Pick<Snapshot, "tables">): void {
  const documents = new Set<unknown>(Object.values(DOCUMENTS).map(({ name }) => name))
  const numbers = new Set<unknown>(Object.values(PULL_REQUESTS).map(({ number }) => number))
  const foreign = [
    ...(tables.intake_documents ?? []).filter(({ name }) => !documents.has(name)).map(({ name }) => `document ${name}`),
    ...(tables.intake_pull_requests ?? []).filter(({ number, repository }) => !numbers.has(number) || repository !== "example/harbor").map(({ repository, number }) => `${repository}#${number}`),
  ]
  if (foreign.length > 0) throw new Error(`Only the invented scenario may be captured. Found: ${foreign.join(", ")}`)
  const text = JSON.stringify(tables)
  const found = FORBIDDEN.flatMap(pattern => pattern.exec(text)?.[0].slice(0, 12) ?? [])
  if (found.length > 0) throw new Error(`The capture holds something that looks like a secret or an address: ${found.join(", ")}`)
  const pending = [...(tables.dispatches ?? []), ...(tables.intake_deliveries ?? [])].filter(({ state }) => state === "pending").length
  if (pending > 0) throw new Error(`${pending} tasks or deliveries are still pending. Capture a finished run.`)
}

// Reads one consistent state. What models were sent and answered is left out.
export async function readTables(url: string): Promise<Snapshot["tables"]> {
  const sql = new SQL(url, { max: 1 })
  try {
    const names: { name: string }[] = await sql`select table_name as name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`
    const tables: Snapshot["tables"] = {}
    await sql.begin("isolation level repeatable read read only", async tx => {
      for (const { name } of names) {
        const [found] = await tx.unsafe(`select coalesce(json_agg(t), '[]')::text as rows from "${name}" t`)
        const rows = JSON.parse(found.rows) as Row[]
        tables[name] = name === "trace_events" ? sanitizeTrace(rows) : rows
      }
    })
    return tables
  } finally {
    await sql.close()
  }
}

// Fills an empty database.
export async function restoreTables(url: string, tables: Snapshot["tables"]): Promise<void> {
  await migrateDatabase(url, MIGRATIONS_FOLDER)
  const sql = new SQL(url, { max: 1 })
  try {
    await sql.begin(async tx => {
      // The rows were consistent when they were captured, so neither their order nor a trigger matters.
      await tx.unsafe("set local session_replication_role = replica")
      // A migration may have written rows of its own. A later table that refers to one of these is empty like the rest.
      await tx.unsafe(`truncate ${Object.keys(tables).map(name => `"${name}"`).join(", ")} cascade`)
      for (const [name, rows] of Object.entries(tables)) {
        if (rows.length === 0) continue
        // PostgreSQL computes a generated column itself and takes no value for it. A column that came after the capture gets its
        // default, as in the rows of any other database.
        const columns: { name: string }[] = await tx`select column_name as name from information_schema.columns where table_schema = 'public' and table_name = ${name} and is_generated = 'NEVER'`
        const list = columns.filter(({ name }) => name in rows[0]!).map(({ name }) => `"${name}"`).join(", ")
        await tx.unsafe(`insert into "${name}" (${list}) overriding system value select ${list} from json_populate_recordset(null::"${name}", $1::text::json)`, [JSON.stringify(rows)])
      }
    })
    const identities: { table: string; column: string }[] =
      await sql`select table_name as table, column_name as column from information_schema.columns where table_schema = 'public' and is_identity = 'YES'`
    for (const { table, column } of identities) {
      await sql.unsafe(`select setval(pg_get_serial_sequence('"${table}"', '${column}'), (select coalesce(max("${column}"), 0) + 1 from "${table}"), false)`)
    }
  } finally {
    await sql.close()
  }
}

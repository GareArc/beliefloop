import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { gunzipSync } from "node:zlib"
import { SQL } from "bun"
import { ActorKind, TraceEventName } from "@beliefloop/contracts"
import { presentTables } from "../../evals/recordings"
import { checkSnapshot, readTables, restoreTables, type Snapshot } from "../../scripts/demo-snapshot"
import { compose } from "../../src/composition"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { MAINTAIN } from "../../src/modules/dream"
import { createTraceRecorder, tracedCall } from "../../src/modules/trace"
import { FakeGitHub } from "../github"
import { admitEvidence } from "../simulated-services"
import { createStoredCore } from "./canonical"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, createMigratedDatabase, memoryUrlOf } from "./support"
import { SIMULATED_IDENTITY } from "../identity"

setDefaultTimeout(60_000)
const drops: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const drop of drops.splice(0)) await drop()
})

test("a capture restores the same records and leaves out what models were sent and answered", async () => {
  const origin = await createMigratedDatabase()
  const copy = await createEmptyDatabase()
  drops.push(origin.drop, copy.drop)
  await admitEvidence(createStoredCore(origin.database), "evidence")
  const recorder = createTraceRecorder({ store: createPostgresTraceStore(origin.database) }, { runId: "run-1", taskId: "task-1", actor: { kind: ActorKind.Investigator, id: "investigator" } })
  const model = { model: "deepseek/deepseek-flash", profile: "default", attempt: 1, purpose: "judgment" } as const
  await recorder.record({ name: TraceEventName.CallStarted, data: { callId: "call-1", operation: "judgment", input: "SENT TO THE MODEL", model } })
  await recorder.record({ name: TraceEventName.CallEnded, data: { callId: "call-1", output: "ANSWER OF THE MODEL", failure: null } })
  await tracedCall(recorder, "read.search", "a search", async () => "a hit")
  await tracedCall(recorder, MAINTAIN, "a target of Dream", async () => "an outcome of Dream")

  const tables = await readTables(origin.url)
  checkSnapshot({ tables })
  const text = JSON.stringify(tables)
  for (const hidden of ["SENT TO THE MODEL", "ANSWER OF THE MODEL"]) expect(text).not.toContain(hidden)
  for (const kept of ["a search", "a hit", "a target of Dream", "an outcome of Dream"]) expect(text).toContain(kept)
  expect(tables.beliefs?.length).toBeGreaterThan(0)

  await restoreTables(copy.url, tables)
  expect(await readTables(copy.url)).toEqual(tables)
})

test("the committed run answers every list of the workspace", async () => {
  const { url, drop } = await createEmptyDatabase()
  drops.push(drop)
  const snapshot = JSON.parse(gunzipSync(await Bun.file(new URL("../../evals/demo/replay.json.gz", import.meta.url)).bytes()).toString()) as Snapshot
  await restoreTables(url, presentTables(snapshot.tables))
  const config = { databaseUrl: url, memoryDatabaseUrl: memoryUrlOf(url), host: "127.0.0.1", port: 0 }
  const app = await compose(config, { identity: SIMULATED_IDENTITY, log: () => {}, encoder: encoderA(), github: new FakeGitHub([]) })
  drops.unshift(app.close)
  for (const list of ["findings", "beliefs?state=active", "judgments", "activity", "topics", "documents"]) {
    const answer = await app.api.request(`/api/${list}`)
    expect([list, answer.status]).toEqual([list, 200])
  }
  const { counts } = (await (await app.api.request("/api/activity")).json()) as { counts: Record<string, number> }
  expect(Object.values(counts).every(count => count > 0)).toBe(true)
})

test("a capture is refused if it holds other documents, an address or unfinished work", async () => {
  const { url, drop } = await createMigratedDatabase()
  drops.push(drop)
  const sql = new SQL(url, { max: 1 })
  const refusal = async () => {
    const tables = await readTables(url)
    return () => checkSnapshot({ tables })
  }
  try {
    await sql`insert into intake_documents (name, guidance, added_at) values ('real-team-rules.md', true, now())`
    expect(await refusal()).toThrow("Only the invented scenario")
    await sql`delete from intake_documents`
    await sql`insert into trace_runs values ('someone@example.com', 'task', 0)`
    expect(await refusal()).toThrow("a secret or an address")
    await sql`delete from trace_runs`
    await sql`insert into intake_deliveries (id, state, attempts, claimable_at) values ('delivery', 'pending', 0, now())`
    expect(await refusal()).toThrow("still pending")
  } finally {
    await sql.close()
  }
})

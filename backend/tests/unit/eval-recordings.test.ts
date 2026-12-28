import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { gunzipSync } from "node:zlib"
import { Belief, BeliefState, Commit, TRACE_EVENT_DATA, TraceEventName } from "@beliefloop/contracts"
import { presentTables, withoutRevisions } from "../../evals/recordings"

type Tables = Parameters<typeof presentTables>[0]
const A = "B-11111111-1111-4111-8111-111111111111"
const B = "B-22222222-2222-4222-8222-222222222222"

const revision = (id: string, change: object = {}) => ({ belief_id: id, revision: 1, watermark: 1, position: 0, subject: "S", aspect: "A", claim: "C", scope: "X", kind: "inferred", state: "active", confidence: "low", basis: { reason: "R", source_refs: [], premise_refs: [{ belief_id: B, revision: 1 }] }, retirement_reason: null, recorded_at: "2026-12-25T15:00:00.000+00:00", replaced_by: null, ...change })
const retirement = { revision: 2, watermark: 3, position: 1, state: "retired", retirement_reason: "Replaced", recorded_at: "2026-12-25T16:00:00.000+00:00", replaced_by: { belief_id: B, revision: 1 } }

describe("references of a recording", () => {
  test("name the ID alone, at any depth and inside of a text", () => {
    const recorded = { hits: [{ belief_id: A, revision: 2 }], labels: [{ ref: `${A}@1` }], reason: `It rests on ${A}@1, and ${B}@12.` }
    expect(withoutRevisions(recorded)).toEqual({ hits: [{ belief_id: A }], labels: [{ ref: A }], reason: `It rests on ${A}, and ${B}.` } as never)
  })
  test("leave every other revision, address and present reference as it is", () => {
    const other = { revision: "2ad6edb", head: { revision: 3 }, mail: "someone@1", ref: { belief_id: A }, schema: { properties: { belief_id: { type: "string" }, revision: { type: "integer" } } } }
    expect(withoutRevisions(other)).toEqual(other)
  })
})

describe("the tables of a recording", () => {
  test("hold one row for a Belief and its retirement", () => {
    const { beliefs, ...others } = presentTables({ belief_revisions: [revision(A, retirement), revision(A)], belief_heads: [{ belief_id: A, revision: 2 }], seeds: [{ belief_id: A, revision: 1, role: "skeptic" }] })
    expect(beliefs).toEqual([{ id: A, created_watermark: 1, created_position: 0, created_at: "2026-12-25T15:00:00.000+00:00", subject: "S", aspect: "A", claim: "C", scope: "X", kind: "inferred", confidence: "low", basis: { reason: "R", source_refs: [], premise_refs: [{ belief_id: B }] }, retired_watermark: 3, retired_position: 1, retired_at: "2026-12-25T16:00:00.000+00:00", retirement_reason: "Replaced", replaced_by: B }])
    expect(others.seeds).toEqual([{ belief_id: A, role: "skeptic" }])
    expect(others).not.toHaveProperty("belief_heads")
  })
  test("refuse a revision that is no retirement", () => {
    for (const second of [{ ...retirement, claim: "Other words" }, { ...retirement, state: "active" }]) expect(() => presentTables({ belief_revisions: [revision(A), revision(A, second)] })).toThrow("no retirement")
    expect(() => presentTables({ belief_revisions: [revision(A), revision(A, retirement), revision(A, { ...retirement, revision: 3 })] })).toThrow("no retirement")
  })
  test("of the present schema come back untouched", () => {
    const tables = { beliefs: [{ id: A }], trace_events: [] }
    expect(presentTables(tables)).toBe(tables)
  })
})

describe("the committed run of the demo", () => {
  const recorded = JSON.parse(gunzipSync(readFileSync(new URL("../../evals/demo/replay.json.gz", import.meta.url))).toString()) as { tables: Tables }
  const tables = presentTables(recorded.tables)
  const events = tables.trace_events as { name: TraceEventName; run_id: string; sequence: number; data: { output?: { value?: { id?: string } } } }[]

  test("keeps every Belief and every retirement", () => {
    expect([tables.beliefs!.length, tables.beliefs!.filter(({ retired_at }) => retired_at !== null).length]).toEqual([49, 11])
    expect(JSON.stringify(tables)).not.toMatch(/B-[0-9a-f-]{36}@\d/)
  })
  test("has only events that the present contracts read", () => {
    const refused = events.flatMap(({ name, run_id, sequence, data }) => (TRACE_EVENT_DATA[name].safeParse(data).success ? [] : [`${name} ${run_id}/${sequence}`]))
    expect(refused).toEqual([])
    for (const { admission } of tables.ticket_resolutions as { admission: { commit: unknown } }[]) Commit.parse(admission.commit)
  })
  test("shows each Belief that was read as the run saw it", () => {
    const read = events.filter(({ name, data }) => name === TraceEventName.CallEnded && data.output?.value?.id).map(({ data }) => Belief.parse(data.output!.value))
    const states = Object.groupBy(read, ({ state }) => state)
    expect([states[BeliefState.Active]?.length, states[BeliefState.Retired]?.length]).toEqual([2664, 51])
  })
})

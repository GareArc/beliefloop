import { type Belief, BeliefState, MutationType, type Retirement, TraceEventName } from "@beliefloop/contracts"

// Reads recordings of an EARLIER FORMAT, and nothing else does. In the recorded files a Belief had numbered revisions: a
// reference named one, as `{belief_id, revision}` or `<id>@<number>`, and a retirement was a second revision with the same
// words. The files are evidence and stay as they are. The loaders of the evals and of the demo translate them here, into
// the present contracts, and everything behind a loader knows the present format alone.

type Row = Record<string, unknown>
const LABELS = /\b(B-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})@\d+\b/g

const isObject = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value)
const omit = (row: Row, ...names: string[]): Row => Object.fromEntries(Object.entries(row).filter(([name]) => !names.includes(name)))

// Every reference in a recorded value as the ID alone, at any depth. A value of the present format comes back equal.
export function withoutRevisions<T>(recorded: T): T {
  const translate = (value: unknown): unknown => {
    if (typeof value === "string") return value.replace(LABELS, "$1")
    if (Array.isArray(value)) return value.map(translate)
    if (!isObject(value)) return value
    const isReference = typeof value.belief_id === "string" && typeof value.revision === "number"
    return Object.fromEntries(Object.entries(isReference ? omit(value, "revision") : value).map(([name, content]) => [name, translate(content)]))
  }
  return translate(recorded) as T
}

type Tables = Record<string, Row[]>
type Revision = Row & { belief_id: string; revision: number; state: string; replaced_by: { belief_id: string } | null }
const CONTENT = ["subject", "aspect", "claim", "scope", "kind", "confidence", "basis"] as const
const contentOf = (row: Row): Row => Object.fromEntries(CONTENT.map(name => [name, row[name]]))

// One Belief for its first revision and the retirement that a second one recorded. Throws if a revision did anything else,
// because the present model has no way to say that.
function beliefRows(revisions: Row[]): Row[] {
  const byBelief = Map.groupBy(revisions as Revision[], ({ belief_id }) => belief_id)
  return [...byBelief].map(([id, recorded]) => {
    const [first, second, ...rest] = recorded.toSorted((a, b) => a.revision - b.revision)
    const isRetirement = !second || (second.state === BeliefState.Retired && Bun.deepEquals(contentOf(second), contentOf(first!)))
    if (first!.revision !== 1 || first!.state === BeliefState.Retired || !isRetirement || rest.length > 0) throw new Error(`The recording changed ${id} in a way that is no retirement`)
    return {
      id,
      created_watermark: first!.watermark,
      created_position: first!.position,
      created_at: first!.recorded_at,
      ...contentOf(first!),
      retired_watermark: second?.watermark ?? null,
      retired_position: second?.position ?? null,
      retired_at: second?.recorded_at ?? null,
      retirement_reason: second?.retirement_reason ?? null,
      replaced_by: second?.replaced_by?.belief_id ?? null,
    }
  })
}

// The Belief as the recorded read returned it. It was retired if the read named a second revision, the one it opened or
// the newest one. A retirement that came after the read stays out of it.
function beliefOfRead({ belief, head }: RecordedRead, rows: Map<string, Row>): Belief {
  const row = rows.get(belief.id)
  if (!row) throw new Error(`The recording read ${belief.id}, which it does not hold`)
  const at = (time: unknown) => new Date(time as string).toISOString()
  const created = { created_at: at(row.created_at), created_watermark: row.created_watermark }
  if (belief.revision === 1 && head.revision === 1) return { id: belief.id, ...contentOf(belief), state: BeliefState.Active, ...created } as Belief
  const retirement = {
    at: at(row.retired_at),
    watermark: row.retired_watermark,
    reason: row.retirement_reason,
    ...(row.replaced_by !== null && { replaced_by: { belief_id: row.replaced_by } }),
  } as Retirement
  return { id: belief.id, ...contentOf(belief), state: BeliefState.Retired, ...created, retirement } as Belief
}

type RecordedRead = { belief: Row & { id: string; revision: number }; head: { revision: number } }
type WithDraft = Row & { draft?: Row }
// A recorded draft named its state, which only the lifecycle decides.
const withoutState = (holder: WithDraft): WithDraft => (holder.draft ? { ...holder, draft: omit(holder.draft, "state") } : holder)

function traceEvent(event: Row, rows: Map<string, Row>): Row {
  const data = event.data as Row
  if (event.name === TraceEventName.JudgmentRecorded) {
    const results = (data.results as { outputs: WithDraft[] }[]).map(result => ({ ...result, outputs: result.outputs.map(withoutState) }))
    return { ...event, data: { ...data, results } }
  }
  if (event.name === TraceEventName.MaintenanceRecorded) {
    const changes = (data.changes as { mutation: WithDraft }[]).map(change => ({ ...change, mutation: withoutState(change.mutation) }))
    return { ...event, data: { ...data, changes } }
  }
  const { output } = data
  if (event.name !== TraceEventName.CallEnded || !isObject(output) || !isObject(output.value) || !("belief" in output.value && "head" in output.value)) return event
  return { ...event, data: { ...data, output: { ...output, value: beliefOfRead(output.value as RecordedRead, rows) } } }
}

// A recorded commit held the references before and after each change.
function resolutionRow(row: Row): Row {
  const admission = row.admission as { commit?: { changes: { before: unknown; after: unknown }[] } } | null
  if (!admission?.commit) return row
  const changes = admission.commit.changes.map(({ before, after }) => ({ type: before ? MutationType.Retire : MutationType.Create, belief: after }))
  return { ...row, admission: { ...admission, commit: { ...admission.commit, changes } } }
}

// The rows of a captured run for the present tables. A capture of the present tables comes back untouched.
export function presentTables(tables: Tables): Tables {
  const { belief_revisions: revisions, belief_heads: _, ...rest } = tables
  if (!revisions) return tables
  const beliefs = beliefRows(revisions)
  const rows = new Map(beliefs.map(row => [row.id as string, row]))
  return withoutRevisions({
    ...rest,
    beliefs,
    seeds: (tables.seeds ?? []).map(row => omit(row, "revision")),
    ticket_resolutions: (tables.ticket_resolutions ?? []).map(resolutionRow),
    trace_events: (tables.trace_events ?? []).map(event => traceEvent(event, rows)),
  })
}

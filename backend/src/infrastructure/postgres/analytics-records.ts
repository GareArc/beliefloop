import { type SQL, sql } from "drizzle-orm"
import { BeliefKind, Classification, type Id, ReviewDelivery, RunStatus, type Timestamp, TraceEventName } from "@beliefloop/contracts"
import { AnalyticsPart, AnalyzedRole, type UsageSourceKind } from "@beliefloop/contracts/http"
import type { AnalyticsRecords, InBucket, RunCounts, Span, UsageFilter } from "../../application/analytics"
import { ASSISTANT_TASK_PREFIX } from "../../modules/assistant"
import { PROVIDER_ACTORS } from "../../modules/ingestion"
import { DeliveryState } from "../../modules/sources"
import type { Database } from "./database"
import { translated } from "./errors"
import { isEvent, isModelStart, isNoReview, MEASURES, type MeasureRow, measuredFrom, modelCallsIn } from "./model-call-records"
import { beliefs as beliefTable, commits } from "../../../db/core/schema/cognition"
import { intakeDeliveries, intakeDocuments, intakeDocumentVersions, intakePullRequests, intakeRepositories } from "../../../db/core/schema/intake"
import { ticketResolutions, tickets } from "../../../db/core/schema/interaction"
import { tags } from "../../../db/core/schema/topics"
import { traceEvents, traceRuns } from "../../../db/core/schema/trace"

type Instant = string | Date | null
const toTimestamp = (value: Instant) => (value === null ? null : new Date(value).toISOString())
const listOf = (items: readonly string[], type: "text" | "timestamptz") => sql`array[${sql.join(items.map(item => sql`${item}`), sql`, `)}]::${sql.raw(type)}[]`
const tally = (where: SQL) => sql`(count(*) filter (where ${where}))::int`

const isBefore = (at: SQL, { until }: Span) => sql`${at} < ${until}::timestamptz`
const isIn = (at: SQL, span: Span) => sql`${at} >= ${span.edges[0]!}::timestamptz and ${isBefore(at, span)}`
// The begins of the buckets come from the application, so that the database never decides where a day begins.
const bucketOf = (at: SQL, { edges }: Span) => sql`width_bucket(${at}, ${listOf(edges, "timestamptz")}) - 1`
// What happened before the period makes up the number that it begins with. `BEFORE` is no bucket.
const BEFORE = -1
const bucketOrBefore = (at: SQL, span: Span) => sql`greatest(${bucketOf(at, span)}, ${BEFORE}::int)`

const ANALYZED = Object.values(AnalyzedRole)
// Conversations are private, and in a small team the moment of a question tells who asked it. So whatever the assistant did
// counts at the begin of its day in UTC, for everybody. A fixed day, because a period or a zone of the reader could narrow it.
// Its task tells it, also where the record of the run lost its begin and the role is unknown. No query here may let another
// moment of it out, also not by when an answer changes: what has no end is lost once that would hold for its whole day.
const DAY_MS = 86_400_000
const isAnswer = (taskId: SQL) => sql`starts_with(${taskId}, ${ASSISTANT_TASK_PREFIX})`
const shownAt = (at: SQL, taskId: SQL) => sql`case when ${isAnswer(taskId)} then date_trunc('day', ${at}, 'UTC') else ${at} end`
const isLostBefore = (before: Timestamp, at: SQL, taskId: SQL) => sql`case when ${isAnswer(taskId)} then ${shownAt(at, taskId)} + interval '24 hours' else ${at} end < ${before}::timestamptz`
const withinDays = ({ until }: Span) => new Date(Date.parse(until) + DAY_MS).toISOString()
const FOUND = [DeliveryState.Admitted, DeliveryState.Empty, DeliveryState.Failed, DeliveryState.Pending] as const
const foundCounts = (isFound: SQL) => sql.join([sql`${tally(isFound)} as found`, ...FOUND.map(state => sql`${tally(sql`${isFound} and d.state = ${state}`)} as ${sql.identifier(state)}`)], sql`, `)
type FoundRow = Record<"found" | (typeof FOUND)[number], number>
const foundIn = ({ found, admitted, empty, failed, pending }: FoundRow) => ({ found, admitted, empty, failed, pending })

type LostRow = { first_lost: Instant; last_lost: Instant }
const lostIn = ({ first_lost, last_lost }: LostRow) => (first_lost === null ? null : { from: toTimestamp(first_lost)!, to: toTimestamp(last_lost)! })

type RunRow = LostRow & Omit<RunCounts, "duration"> & { median_ms: number | null; p95_ms: number | null; longest_ms: number | null; bucket: number | null; role: AnalyzedRole | null }
const runCounts = ({ runs, completed, failed, cancelled, median_ms, p95_ms, longest_ms }: RunRow): RunCounts => ({
  runs,
  completed,
  failed,
  cancelled,
  duration: median_ms === null ? null : { medianMs: median_ms, p95Ms: p95_ms!, longestMs: longest_ms! },
})

const Split = { Total: "total", Bucket: "bucket", Role: "role", Model: "model", Profile: "profile", Task: "task", Source: "source", Shared: "shared", Unattributed: "unattributed" } as const
type SplitRow = MeasureRow & LostRow & { split: (typeof Split)[keyof typeof Split]; bucket: number | null; key: string | null; role: AnalyzedRole | null; kind: UsageSourceKind | null; members: number; shared_calls: number }

// The queries behind `/api/analytics`. Each one adds up in the database and answers with one row for each bucket, role or
// name. The numbers of one method come from one statement, so they always fit together. Usage is read by the same expression
// as `GET /api/settings/models/usage`.
export function createAnalyticsRecords({ db, transaction }: Pick<Database, "db" | "transaction">): AnalyticsRecords {
  const read = async <Row>(query: SQL): Promise<Row[]> => [...(await translated(() => db.execute(query)))] as Row[]

  // PostgreSQL would compile a query of many parts first, which takes longer than to run it.
  const readUncompiled = <Row>(query: SQL): Promise<Row[]> =>
    transaction(async queries => {
      await queries.execute(sql`set local jit = off`)
      return [...(await queries.execute(query))] as Row[]
    })

  const scopedCalls = (span: Span, { role, model }: UsageFilter) => sql`
    ${modelCallsIn(span.edges[0]!, withinDays(span))},
    scoped as materialized (
      select *, case when role = any(${listOf(ANALYZED, "text")}) then role end as analyzed, ${bucketOf(sql`shown_at`, span)} as bucket
      from (select *, ${shownAt(sql`started_at`, sql`task_id`)} as shown_at from model_calls) as shown
      where ${isIn(sql`shown_at`, span)} and ${role ? sql`role = ${role}` : sql`true`} and ${model ? sql`model = ${model}` : sql`true`}
    )`
  const lostCalls = (before: Timestamp) => {
    const isLost = sql`not has_ended and ${isLostBefore(before, sql`started_at`, sql`task_id`)}`
    return sql`min(shown_at) filter (where ${isLost}) as first_lost, max(shown_at) filter (where ${isLost}) as last_lost`
  }
  // The dearest first. Tokens decide while no price is known.
  const dearest = sql`sum(cost) desc nulls last, sum(total_tokens) desc nulls last, count(*) desc`

  return {
    async firstOf(parts) {
      const first: Record<AnalyticsPart, SQL> = {
        [AnalyticsPart.Tickets]: sql`select min(published_at) from ${tickets}`,
        [AnalyticsPart.Topics]: sql`select min(published_at) from ${tickets}`,
        [AnalyticsPart.Beliefs]: sql`select min(created_at) from ${beliefTable}`,
        [AnalyticsPart.Sources]: sql`select least((select min(found_at) from ${intakePullRequests}), (select min(added_at) from ${intakeDocumentVersions}))`,
        [AnalyticsPart.Runs]: sql`
          select min(${shownAt(sql`e.timestamp`, sql`r.task_id`)}) from ${traceEvents} e join ${traceRuns} r on r.run_id = e.run_id
          where ${isEvent(sql`e`, TraceEventName.RunStarted)} and ${isNoReview(sql`r.task_id`)}`,
        [AnalyticsPart.Usage]: sql`
          select min(${shownAt(sql`e.timestamp`, sql`r.task_id`)}) from ${traceEvents} e join ${traceRuns} r on r.run_id = e.run_id
          where ${isModelStart(sql`e`)} and ${isNoReview(sql`r.task_id`)}`,
      }
      const [row] = await read<Record<string, Instant>>(sql`select ${sql.join(parts.map(part => sql`(${first[part]}) as ${sql.identifier(part)}`), sql`, `)}`)
      return Object.fromEntries(parts.map(part => [part, toTimestamp(row![part]!)]))
    },

    async now() {
      const [row] = await read<Record<"published" | "resolved" | "beliefs" | "retired" | "repositories" | "documents", number>>(sql`
        select
          (select count(*) from ${tickets})::int as published,
          (select count(*) from ${ticketResolutions})::int as resolved,
          (select count(*) from ${beliefTable})::int as beliefs,
          (select count(*) from ${beliefTable} where retired_watermark is not null)::int as retired,
          (select count(*) from ${intakeRepositories} where archived_at is null)::int as repositories,
          (select count(*) from ${intakeDocuments})::int as documents
      `)
      const { published, resolved, beliefs, retired, repositories, documents } = row!
      return { tickets: { open: published - resolved, resolved }, beliefs: { active: beliefs - retired, retired }, repositories, documents }
    },

    async tickets(span, { topic, classification, delivery } = {}) {
      const isKept = [topic && sql`jsonb_exists(t.tags, ${topic})`, classification && sql`t.classification = ${classification}`, delivery && sql`t.delivery = ${delivery}`].flatMap(each => (each ? [each] : []))
      const isPublication = sql`what = 'published'`
      const kinds = [...Object.values(Classification).map(value => [value, sql`classification = ${value}`] as const), ...Object.values(ReviewDelivery).map(value => [value, sql`delivery = ${value}`] as const)]
      const rows = await read<InBucket<Record<"published" | "resolved" | Classification | ReviewDelivery, number>>>(sql`
        with matching as (
          select t.published_at, t.classification, t.delivery, (r.snapshot ->> 'resolvedAt')::timestamptz as resolved_at
          from ${tickets} t left join ${ticketResolutions} r on r.ticket_id = t.id
          where ${sql.join([sql`true`, ...isKept], sql` and `)}
        ), happened as (
          select 'published' as what, published_at as at, classification, delivery from matching
          union all select 'resolved', resolved_at, classification, delivery from matching where resolved_at is not null
        )
        select ${bucketOrBefore(sql`at`, span)} as bucket, ${tally(isPublication)} as published, ${tally(sql`what = 'resolved'`)} as resolved,
          ${sql.join(kinds.map(([name, is]) => sql`${tally(sql`${isPublication} and ${is}`)} as ${sql.identifier(name)}`), sql`, `)}
        from happened where ${isBefore(sql`at`, span)} group by 1
      `)
      const [before, buckets] = parted(rows)
      const sum = (name: Classification | ReviewDelivery) => buckets.reduce((total, row) => total + row[name], 0)
      return {
        openBefore: before ? before.published - before.resolved : 0,
        buckets,
        published: { difference: sum("difference"), open_question: sum("open_question"), notify: sum("notify"), board: sum("board") },
      }
    },

    async beliefs(span, kind) {
      const [isRecord, isRetirement] = [sql`what = 'recorded'`, sql`what = 'retired'`]
      const rows = await read<InBucket<Record<BeliefKind | "retired" | "replaced", number>>>(sql`
        with happened as (
          select 'recorded' as what, created_at as at, kind, replaced_by from ${beliefTable}
          union all select 'retired', retired_at, kind, replaced_by from ${beliefTable} where retired_at is not null
        )
        select ${bucketOrBefore(sql`at`, span)} as bucket,
          ${sql.join(Object.values(BeliefKind).map(each => sql`${tally(sql`${isRecord} and kind = ${each}`)} as ${sql.identifier(each)}`), sql`, `)},
          ${tally(isRetirement)} as retired, ${tally(sql`${isRetirement} and replaced_by is not null`)} as replaced
        from happened where ${isBefore(sql`at`, span)} and ${kind ? sql`kind = ${kind}` : sql`true`} group by 1
      `)
      const [before, buckets] = parted(rows)
      return {
        activeBefore: before ? before.observed + before.asserted + before.inferred - before.retired : 0,
        buckets: buckets.map(({ bucket, retired, replaced, observed, asserted, inferred }) => ({ bucket, retired, replaced, recorded: { observed, asserted, inferred } })),
      }
    },

    async intake(span) {
      // A Belief came from the delivery whose operation created it. Two versions with one text can share an operation.
      const recordedBy = (origin: SQL) => sql`
        select ${origin} as origin, count(distinct b.id)::int as beliefs
        from ${beliefTable} b join ${commits} c on c.watermark = b.created_watermark join ${intakeDeliveries} d on d.operation_id = c.operation_id
        left join ${intakePullRequests} p on p.delivery_id = d.id left join ${intakeDocumentVersions} v on v.delivery_id = d.id
        where ${isIn(sql`b.created_at`, span)} group by 1`
      const [settled, repositories, [documents]] = await Promise.all([
        read<InBucket<Record<"admitted" | "empty" | "failed", number>>>(sql`
          select ${bucketOf(sql`d.settled_at`, span)} as bucket, ${sql.join(FOUND.slice(0, 3).map(state => sql`${tally(sql`d.state = ${state}`)} as ${sql.identifier(state)}`), sql`, `)}
          from ${intakeDeliveries} d where ${isIn(sql`d.settled_at`, span)} group by 1
        `),
        read<FoundRow & { repository: string; last_synced_at: Instant; beliefs: number }>(sql`
          with recorded as (${recordedBy(sql`p.repository`)})
          select r.repository, r.last_synced_at, coalesce(max(recorded.beliefs), 0)::int as beliefs, ${foundCounts(sql`p.number is not null`)}
          from ${intakeRepositories} r
          left join ${intakePullRequests} p on p.repository = r.repository and ${isIn(sql`p.found_at`, span)}
          left join ${intakeDeliveries} d on d.id = p.delivery_id
          left join recorded on recorded.origin = r.repository
          group by r.repository having r.archived_at is null or count(p.number) > 0 or max(recorded.beliefs) > 0
          order by r.repository
        `),
        read<FoundRow & { last_added_at: Instant; beliefs: number }>(sql`
          with recorded as (${recordedBy(sql`v.document is not null`)})
          select max(v.added_at) as last_added_at, coalesce((select beliefs from recorded where origin), 0)::int as beliefs, ${foundCounts(isIn(sql`v.added_at`, span))}
          from ${intakeDocumentVersions} v join ${intakeDeliveries} d on d.id = v.delivery_id
        `),
      ])
      return {
        buckets: settled,
        repositories: repositories.map(row => ({ repository: row.repository, lastSyncedAt: toTimestamp(row.last_synced_at), pullRequests: foundIn(row), beliefsRecorded: row.beliefs })),
        documents: { lastAddedAt: toTimestamp(documents!.last_added_at), versions: foundIn(documents!), beliefsRecorded: documents!.beliefs },
      }
    },

    async topics(span, active) {
      const rows = await read<{ id: Id | null; name: string | null; published: number; open: number }>(sql`
        with published as (
          select t.tags, r.ticket_id is null as is_open from ${tickets} t left join ${ticketResolutions} r on r.ticket_id = t.id where ${isIn(sql`t.published_at`, span)}
        )
        select g.id, g.name, count(*)::int as published, ${tally(sql`is_open`)} as open
        from published join ${tags} g on g.id = any(${listOf(active, "text")}) and jsonb_exists(published.tags, g.id) group by g.id, g.name
        union all select null, null, count(*)::int, ${tally(sql`not jsonb_exists_any(tags, ${listOf(active, "text")})`)} from published
        order by published desc, name
      `)
      const all = rows.find(({ id }) => id === null)!
      return { topics: rows.flatMap(({ id, name, published, open }) => (id === null ? [] : [{ topic: { id, name: name! }, published, open }])), total: all.published, untagged: all.open }
    },

    async runs(span, lostBefore, role) {
      const kind = sql`e.data -> 'invocation' -> 'actor' ->> 'kind'`
      const isEnded = sql`ended_at is not null`
      const isLost = sql`ended_at is null and ${isLostBefore(lostBefore, sql`started_at`, sql`task_id`)}`
      const share = (part: number) => sql`(percentile_disc(${part}::float8) within group (order by ms) filter (where ${isEnded}))::float8`
      const rows = await read<RunRow>(sql`
        with recorded as materialized (
          select r.task_id, ${kind} as role, e.timestamp as started_at, ended.at as ended_at, ended.status,
            greatest(0, round(extract(epoch from ended.at - e.timestamp) * 1000)) as ms, ${shownAt(sql`e.timestamp`, sql`r.task_id`)} as shown_at
          from ${traceEvents} e join ${traceRuns} r on r.run_id = e.run_id
          left join lateral (
            select f.timestamp as at, f.facts ->> 'status' as status
            from ${traceEvents} f where f.run_id = e.run_id and ${isEvent(sql`f`, TraceEventName.RunEnded)} order by f.sequence limit 1
          ) as ended on true
          where ${isEvent(sql`e`, TraceEventName.RunStarted)} and e.sequence = 0 and ${isNoReview(sql`r.task_id`)} and e.timestamp >= ${span.edges[0]!}::timestamptz and e.timestamp < ${withinDays(span)}::timestamptz
            and ${kind} = any(${listOf(role ? [role] : ANALYZED, "text")})
        ), run as materialized (select *, ${bucketOf(sql`shown_at`, span)} as bucket from recorded where ${isIn(sql`shown_at`, span)})
        select bucket, role, count(*)::int as runs, ${sql.join(Object.values(RunStatus).map(status => sql`${tally(sql`status = ${status}`)} as ${sql.identifier(status)}`), sql`, `)},
          ${share(0.5)} as median_ms, ${share(0.95)} as p95_ms, ${share(1)} as longest_ms,
          min(shown_at) filter (where ${isLost}) as first_lost, max(shown_at) filter (where ${isLost}) as last_lost
        from run group by grouping sets ((), (bucket), (role))
      `)
      const totals = rows.find(({ bucket, role }) => bucket === null && role === null)!
      return {
        buckets: rows.flatMap(({ bucket, runs, failed }) => (bucket === null ? [] : [{ bucket, runs, failed }])),
        totals: runCounts(totals),
        byRole: ANALYZED.flatMap(role => rows.filter(row => row.role === role).map(row => ({ role, ...runCounts(row) }))),
        lost: lostIn(totals),
      }
    },

    // As `GET /api/judgments` counts them: a decision whose run is known.
    async judgments(span) {
      const [row] = await read<{ judgments: number }>(sql`
        select count(*)::int as judgments from ${traceEvents} e join ${traceEvents} s on s.run_id = e.run_id and ${isEvent(sql`s`, TraceEventName.RunStarted)}
        where e.decides_operation is not null and ${isNoReview(sql`e.decides_operation`)} and ${isIn(sql`e.timestamp`, span)}
      `)
      return row!.judgments
    },

    async usage(span, lostBefore, filter = {}) {
      const [row] = await read<MeasureRow & LostRow>(sql`with ${scopedCalls(span, filter)} select ${MEASURES}, ${lostCalls(lostBefore)} from scoped`)
      return { totals: measuredFrom(row!), lost: lostIn(row!) }
    },

    async usageSplit(span, lostBefore, limit, filter = {}) {
      const isDelivery = (operation: SQL) => sql`exists (select from ${intakeDeliveries} d where d.operation_id = ${operation})`
      const isHuman = (actorId: SQL) => sql`${actorId} = ${PROVIDER_ACTORS.human.id}`
      const row = (split: string, columns: Partial<Record<"bucket" | "key" | "role" | "kind" | "members" | "shared_calls", SQL>> = {}) => {
        const { bucket = sql`null::int`, key = sql`null::text`, role = sql`null::text`, kind = sql`null::text`, members = sql`0`, shared_calls = sql`0` } = columns
        return sql`select ${split}::text as split, ${bucket} as bucket, ${key} as key, ${role} as role, ${kind} as kind, ${members} as members, ${shared_calls} as shared_calls, ${lostCalls(lostBefore)}, ${MEASURES}`
      }
      // Where all further ones stand together. Part of the text, because the same place is selected and grouped by.
      const rest = sql.raw(String(limit + 1))
      // `caused` follows each task over the operations that caused it, as Trace does, until it comes to something that was read:
      // a delivery or a conclusion. `roots` is where that ended, with a null `kind` if nothing was read there.
      const rows = await readUncompiled<SplitRow>(sql`
        with recursive ${scopedCalls(span, filter)},
        tasks as materialized (
          select task_id, coalesce(bool_or(${isHuman(sql`actor_id`)}), false) as is_conclusion,
            coalesce((array_agg(causes::jsonb) filter (where causes is not null))[1], '[]'::jsonb) as causes
          from scoped group by task_id
        ),
        caused (task_id, operation_id) as (
          (
            select task_id, task_id from tasks
            union select t.task_id, cause from tasks t cross join lateral jsonb_array_elements_text(t.causes) as cause where not t.is_conclusion and not ${isDelivery(sql`t.task_id`)}
          )
          union
          select w.task_id, cause from caused w join ${commits} c on c.operation_id = w.operation_id cross join lateral jsonb_array_elements_text(c.causes) as cause
          where not ${isHuman(sql`c.actor_id`)} and not ${isDelivery(sql`w.operation_id`)}
        ),
        roots as materialized (
          select distinct w.task_id,
            case when p.repository is not null then 'repository' when v.document is not null then 'document' when t.is_conclusion or ${isHuman(sql`c.actor_id`)} then 'conclusions' end as kind,
            coalesce(p.repository, v.document) as name
          from caused w
          left join ${intakeDeliveries} d on d.operation_id = w.operation_id
          left join ${intakePullRequests} p on p.delivery_id = d.id
          left join ${intakeDocumentVersions} v on v.delivery_id = d.id
          left join ${commits} c on c.operation_id = w.operation_id
          left join tasks t on t.task_id = w.operation_id
          where d.id is not null or t.is_conclusion or ${isHuman(sql`c.actor_id`)} or coalesce(nullif(t.causes, '[]'::jsonb), c.causes, '[]'::jsonb) = '[]'::jsonb
        ),
        attributed as materialized (
          select task_id, case when count(kind) = 0 then 'unattributed' when count(*) = 1 then 'source' else 'shared' end as part, min(kind) as kind, min(name) as name
          from roots group by task_id
        ),
        owned as materialized (select scoped.*, a.part, a.kind, a.name from scoped join attributed a using (task_id)),
        ranked_tasks as (
          select task_id as id, case when ${isAnswer(sql`task_id`)} then ${rest} else row_number() over (partition by ${isAnswer(sql`task_id`)} order by ${dearest}, task_id) end as place
          from scoped group by task_id
        ),
        ranked_sources as (
          select s.source_kind, s.source_name, s.shared, row_number() over (order by ${dearest}, s.source_kind, s.source_name) as place
          from (
            select r.kind as source_kind, r.name as source_name, (count(o.task_id) filter (where o.part = 'shared'))::int as shared
            from roots r join owned o on o.task_id = r.task_id where r.kind is not null group by 1, 2
          ) as s
          left join owned o on o.part = 'source' and o.kind = s.source_kind and o.name is not distinct from s.source_name
          group by 1, 2, 3
        )
        ${row(Split.Total)} from scoped
        union all ${row(Split.Bucket, { bucket: sql`bucket` })} from scoped group by bucket
        union all ${row(Split.Role, { role: sql`analyzed` })} from scoped group by analyzed
        union all ${row(Split.Model, { key: sql`model` })} from scoped group by model
        union all ${row(Split.Profile, { key: sql`profile` })} from scoped group by profile
        union all ${row(Split.Task, { bucket: sql`least(place, ${rest})::int`, key: sql`min(id)`, role: sql`min(analyzed)`, members: sql`count(distinct id)::int` })}
          from ranked_tasks join scoped on task_id = id group by least(place, ${rest})
        union all ${row(Split.Source, { bucket: sql`least(place, ${rest})::int`, key: sql`min(source_name)`, kind: sql`min(source_kind)`, members: sql`count(distinct place)::int`, shared_calls: sql`max(shared)` })}
          from ranked_sources left join owned on part = 'source' and kind = source_kind and name is not distinct from source_name group by least(place, ${rest})
        union all ${row(Split.Shared)} from owned where part = 'shared'
        union all ${row(Split.Unattributed)} from owned where part = 'unattributed'
      `)
      const of = (split: SplitRow["split"]) => rows.filter(row => row.split === split)
      const byKey = (one: SplitRow, other: SplitRow) => (one.key! < other.key! ? -1 : 1)
      const listed = (split: SplitRow["split"]) => of(split).filter(({ bucket }) => bucket! <= limit).toSorted((one, other) => one.bucket! - other.bucket!)
      const others = (split: SplitRow["split"]) => of(split).find(({ bucket }) => bucket === limit + 1)
      const [otherTasks, otherSources] = [others(Split.Task), others(Split.Source)]
      const totals = of(Split.Total)[0]!
      return {
        totals: measuredFrom(totals),
        lost: lostIn(totals),
        buckets: of(Split.Bucket).map(row => ({ bucket: row.bucket!, ...measuredFrom(row) })),
        byRole: of(Split.Role).map(row => ({ role: row.role, ...measuredFrom(row) })),
        byModel: of(Split.Model).toSorted(byKey).map(row => ({ model: row.key!, ...measuredFrom(row) })),
        byProfile: of(Split.Profile).toSorted(byKey).map(row => ({ profile: row.key!, ...measuredFrom(row) })),
        tasks: listed(Split.Task).map(row => ({ taskId: row.key!, role: row.role, ...measuredFrom(row) })),
        otherTasks: otherTasks ? { tasks: otherTasks.members, ...measuredFrom(otherTasks) } : null,
        sources: listed(Split.Source).map(row => ({ kind: row.kind!, name: row.key, ...measuredFrom(row), sharedCalls: row.shared_calls })),
        otherSources: otherSources ? { sources: otherSources.members, ...measuredFrom(otherSources) } : null,
        shared: measuredFrom(of(Split.Shared)[0]!),
        unattributed: measuredFrom(of(Split.Unattributed)[0]!),
      }
    },
  }
}

const parted = <T>(rows: InBucket<T>[]): [InBucket<T> | undefined, InBucket<T>[]] => [rows.find(({ bucket }) => bucket === BEFORE), rows.filter(({ bucket }) => bucket !== BEFORE)]

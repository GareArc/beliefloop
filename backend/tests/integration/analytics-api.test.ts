// `/api/analytics` over HTTP on the composed application and PostgreSQL. SIMULATED: the history, whose rows a test writes
// at chosen moments, the sign-in, the model and GitHub. Every expected number is counted here from the plain list of what
// was written: days are named by the calendar of the platform and compared as text, and never by an edge of a bucket.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { ActorKind, type Judgment, type TraceRef } from "@beliefloop/contracts"
import { ANALYTICS_OPERATIONS, type ApiOperations, type ModelUsageReport, type OperationResult, type TrendInterval, type UsageTotals } from "@beliefloop/contracts/http"
import { createAnalyticsRecords } from "../../src/infrastructure/postgres/analytics-records"
import { openDatabase } from "../../src/infrastructure/postgres/database"
import { ControlledClock } from "../clock"
import { draft, prepared } from "../contract/examples"
import { type CallFact, CONCLUSIONS, NOTHING_KNOWN, seedHistory, writeRun } from "./analytics-support"
import { historian } from "./evidence-support"
import { startProcess } from "./operational-support"
import { createEmptyDatabase } from "./support"

setDefaultTimeout(60_000)

type Names = keyof typeof ANALYTICS_OPERATIONS
type Answer<K extends Names> = OperationResult<ApiOperations[K]>
type Started = Awaited<ReturnType<typeof startProcess>>
type Output = Extract<Judgment["results"][number], { outputs: unknown }>["outputs"][number]
type Period = { from: string; to: string; timeZone: string }

// Nothing listens there, and nothing may ask.
const NO_VENDOR = "http://127.0.0.1:9/v1"
// The clocks go back on 25 October in Berlin and on 1 November in New York.
const ZONES = ["Europe/Berlin", "America/New_York", "Asia/Kathmandu", "UTC"]
const INTERVALS: TrendInterval[] = ["day", "week", "month"]
const FIRST = Date.parse("2026-10-12T05:00:00.000Z")
const NOW = Date.parse("2026-11-06T15:00:00.000Z")
// The period cuts its first and its last day in every zone.
const PERIOD = { from: "2026-10-15T07:30:00.000Z", to: "2026-11-05T19:00:00.000Z" }

async function get<K extends Names>({ send }: Started, name: K, query: object, member?: string): Promise<Answer<K>> {
  const { status, body } = await send("GET", `${ANALYTICS_OPERATIONS[name].path}?${new URLSearchParams(query as Record<string, string>)}`, member)
  if (status !== 200) throw new Error(`${name}: ${status} ${JSON.stringify(body)}`)
  return ANALYTICS_OPERATIONS[name].response.parse(body) as Answer<K>
}

// The name of the day, the week or the month in the zone, found by the calendar alone.
function nameOf(at: number, timeZone: string, interval: TrendInterval): string {
  const day = new Date(at).toLocaleDateString("sv-SE", { timeZone })
  if (interval === "day") return day
  if (interval === "month") return day.slice(0, 7)
  const monday = new Date(`${day}T12:00:00Z`)
  while (monday.getUTCDay() !== 1) monday.setUTCDate(monday.getUTCDate() - 1)
  return monday.toISOString().slice(0, 10)
}
const isIn = ({ from, to }: { from: string; to: string }, at: number | null) => at !== null && at >= Date.parse(from) && at < Date.parse(to)
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)

// Every bucket is one whole day, week or month of the calendar, cut only by the period. `count` gets whether an event
// belongs to the bucket, by its name.
function expectBuckets<B extends { from: string; to: string }>(buckets: B[], { timeZone, ...period }: Period, interval: TrendInterval, expected: (within: (at: number | null) => boolean, bucket: B) => object) {
  const names = buckets.map(({ from }) => nameOf(Date.parse(from), timeZone, interval))
  expect(new Set(names).size).toBe(buckets.length)
  for (const [index, bucket] of buckets.entries()) {
    expect(nameOf(Date.parse(bucket.to) - 1, timeZone, interval)).toBe(names[index]!)
    expect(bucket).toMatchObject(expected(at => isIn(period, at) && nameOf(at!, timeZone, interval) === names[index], bucket))
  }
}

const near = (value: number | null) => (value === null ? null : Math.round(value * 1e9) / 1e9)
function usageOf(calls: CallFact[]) {
  const measured = (values: (number | null)[]) => {
    const known = values.filter(value => value !== null)
    return { known: values.length > 0 && known.length === 0 ? null : near(sum(known)), unknownCalls: values.length - known.length }
  }
  return {
    calls: calls.length,
    failed: calls.filter(({ isFailed }) => isFailed).length,
    inputTokens: measured(calls.map(({ tokens }) => tokens && tokens.input)),
    cachedInputTokens: measured(calls.map(({ tokens }) => tokens && tokens.cached)),
    outputTokens: measured(calls.map(({ tokens }) => tokens && tokens.output)),
    totalTokens: measured(calls.map(({ tokens }) => tokens && tokens.input + tokens.output)),
    estimatedCostUsd: measured(calls.map(({ cost }) => cost)),
    reportedCostUsd: measured(calls.map(({ model }) => (model.startsWith("transformers.js/") ? 0 : null))),
  }
}
const rounded = <T extends UsageTotals>(usage: T): T => ({ ...usage, estimatedCostUsd: { ...usage.estimatedCostUsd, known: near(usage.estimatedCostUsd.known) } })
const added = (parts: UsageTotals[]) => {
  const all = (pick: (part: UsageTotals) => UsageTotals["inputTokens"]) => ({ known: near(sum(parts.map(part => pick(part).known ?? 0))), unknownCalls: sum(parts.map(part => pick(part).unknownCalls)) })
  return { calls: sum(parts.map(({ calls }) => calls)), failed: sum(parts.map(({ failed }) => failed)), inputTokens: all(part => part.inputTokens), estimatedCostUsd: all(part => part.estimatedCostUsd) }
}

let empty: Awaited<ReturnType<typeof createEmptyDatabase>>
let started: Started
let database: ReturnType<typeof openDatabase>
let history: Awaited<ReturnType<typeof seedHistory>>
beforeAll(async () => {
  empty = await createEmptyDatabase()
  started = await startProcess(empty.url, NO_VENDOR, { clock: new ControlledClock(NOW) })
  database = openDatabase(empty.url)
  // Midnights of every zone, also of the days on which the clocks change, and the last instants before them.
  const midnights = ["2026-10-20T00:00+02:00", "2026-10-25T00:00+02:00", "2026-10-26T00:00+01:00", "2026-11-01T00:00-04:00", "2026-11-02T00:00-05:00", "2026-10-28T00:00+05:45", "2026-11-01T00:00Z", "2026-11-01T00:00+01:00", PERIOD.from, PERIOD.to]
  history = await seedHistory(database, [FIRST, NOW], midnights.flatMap(text => [Date.parse(text), Date.parse(text) - 1]))
})
afterAll(async () => {
  await database.close()
  await started.app.close()
  await empty.drop()
})

const views = ZONES.flatMap(timeZone => INTERVALS.map(interval => [timeZone, interval] as const))
describe.each(views)("in %s by %s", (timeZone, interval) => {
  const period = { ...PERIOD, timeZone }
  const query = { ...period, interval }

  test("Tickets, with every filter", async () => {
    const [uploads, , pending] = history.topicIds as [string, string, string]
    const filters = [{}, { topic: uploads }, { classification: "difference" }, { delivery: "board", topic: uploads }, { topic: pending }, { topic: "topic-of-nobody" }] as { topic?: string; classification?: string; delivery?: string }[]
    for (const filter of filters) {
      const isKept = ({ topics, classification, delivery }: (typeof history.tickets)[number]) =>
        (filter.topic === undefined || (filter.topic === uploads && topics.includes(uploads))) && (filter.classification ?? classification) === classification && (filter.delivery ?? delivery) === delivery
      const kept = history.tickets.filter(isKept)
      const { buckets, totals } = await get(started, "getTicketTrends", { ...query, ...filter })
      expectBuckets(buckets, period, interval, (within, { to }) => ({
        published: kept.filter(({ published }) => within(published)).length,
        resolved: kept.filter(({ resolved }) => within(resolved)).length,
        openAtEnd: kept.filter(({ published, resolved }) => published < Date.parse(to) && !(resolved !== null && resolved < Date.parse(to))).length,
      }))
      const published = kept.filter(({ published }) => isIn(period, published))
      const of = (is: (ticket: (typeof kept)[number]) => boolean) => published.filter(is).length
      expect(totals).toEqual({
        published: published.length,
        resolved: kept.filter(({ resolved }) => isIn(period, resolved)).length,
        byClassification: { difference: of(({ classification }) => classification === "difference"), open_question: of(({ classification }) => classification === "open_question") },
        byDelivery: { notify: of(({ delivery }) => delivery === "notify"), board: of(({ delivery }) => delivery === "board") },
      })
      expect([sum(buckets.map(({ published }) => published)), sum(buckets.map(({ resolved }) => resolved))]).toEqual([totals.published, totals.resolved])
    }
  })

  test("Beliefs, in all and of one kind", async () => {
    for (const kind of [undefined, "asserted"] as const) {
      const kept = history.beliefs.filter(belief => kind === undefined || belief.kind === kind)
      const recordedIn = (within: (at: number) => boolean) => {
        const of = (kind: string) => kept.filter(belief => belief.kind === kind && within(belief.recorded)).length
        return { observed: of("observed"), asserted: of("asserted"), inferred: of("inferred") }
      }
      const { buckets, totals } = await get(started, "getBeliefTrends", { ...query, ...(kind && { kind }) })
      expectBuckets(buckets, period, interval, (within, { to }) => ({
        recorded: recordedIn(within),
        retired: kept.filter(({ retired }) => within(retired)).length,
        activeAtEnd: kept.filter(({ recorded, retired }) => recorded < Date.parse(to) && !(retired !== null && retired < Date.parse(to))).length,
      }))
      const retired = kept.filter(({ retired }) => isIn(period, retired))
      expect(totals).toEqual({ recorded: recordedIn(at => isIn(period, at)), retired: retired.length, replaced: retired.filter(({ isReplaced }) => isReplaced).length })
    }
  })

  test("sources", async () => {
    const { buckets, repositories, documents } = await get(started, "getSourceStatistics", query)
    const settledAs = (state: string, within: (at: number | null) => boolean) => history.deliveries.filter(delivery => delivery.state === state && within(delivery.settled)).length
    expectBuckets(buckets, period, interval, within => ({ admitted: settledAs("admitted", within), empty: settledAs("empty", within), failed: settledAs("failed", within) }))
    const foundOf = (deliveries: typeof history.deliveries) => {
      const found = deliveries.filter(({ found }) => isIn(period, found))
      const of = (wanted: string) => found.filter(({ state }) => state === wanted).length
      return { found: found.length, admitted: of("admitted"), empty: of("empty"), failed: of("failed"), pending: of("pending") }
    }
    const beliefsOf = (deliveries: typeof history.deliveries) => history.beliefs.filter(({ operation, recorded }) => isIn(period, recorded) && deliveries.some(delivery => delivery.operation === operation)).length
    // The archived one that brought something in is there, and the other one is not.
    expect(repositories).toEqual(
      ["acme/gateway", "acme/old", "acme/web"].map(repository => {
        const own = history.deliveries.filter(({ name }) => name === repository)
        return { repository, lastSyncedAt: repository === "acme/gateway" ? new Date(NOW).toISOString() : null, pullRequests: foundOf(own), beliefsRecorded: beliefsOf(own) }
      }),
    )
    const versions = history.deliveries.filter(({ kind }) => kind === "document")
    expect(documents).toEqual({ lastAddedAt: new Date(Math.max(...versions.map(({ found }) => found))).toISOString(), versions: foundOf(versions), beliefsRecorded: beliefsOf(versions) })
  })

  test("runs, in all and of one role", async () => {
    for (const role of [undefined, "dream"] as const) {
      const kept = history.runs.filter(run => role === undefined || run.role === role)
      const { buckets, totals, byRole } = await get(started, "getRunStatistics", { ...query, ...(role && { role }) })
      expectBuckets(buckets, period, interval, within => ({ runs: kept.filter(({ started }) => within(started)).length, failed: kept.filter(({ started, status }) => within(started) && status === "failed").length }))
      const totalsOf = (runs: typeof kept) => {
        const of = (wanted: string | null) => runs.filter(({ status }) => status === wanted).length
        const lengths = runs.flatMap(({ started, ended }) => (ended === null ? [] : [ended - started])).toSorted((a, b) => a - b)
        const share = (part: number) => lengths.find((_, index) => (index + 1) / lengths.length >= part)!
        return { runs: runs.length, completed: of("completed"), failed: of("failed"), cancelled: of("cancelled"), unfinished: of(null), duration: lengths.length === 0 ? null : { medianMs: share(0.5), p95Ms: share(0.95), longestMs: lengths.at(-1)! } }
      }
      const present = kept.filter(({ started }) => isIn(period, started))
      expect(totals).toEqual(totalsOf(present))
      expect(byRole).toEqual((["provider", "investigator", "skeptic", "dream", "assistant"] as const).flatMap(role => {
        const own = present.filter(run => run.role === role)
        return own.length === 0 ? [] : [{ role, ...totalsOf(own) }]
      }))
    }
  })

  test("usage, in all, of one role and of one model", async () => {
    for (const filter of [{}, { role: "investigator" }, { model: "acme/large" }, { role: "dream", model: "deepseek/flash" }, { model: "acme/nobody" }] as { role?: string; model?: string }[]) {
      const kept = history.calls.filter(({ role, model }) => (filter.role ?? role) === role && (filter.model ?? model) === model)
      const present = kept.filter(({ at }) => isIn(period, at))
      const answer = await get(started, "getUsageStatistics", { ...query, ...filter })
      expectBuckets(answer.buckets.map(rounded), period, interval, within => usageOf(kept.filter(({ at }) => within(at))))
      expect(rounded(answer.totals)).toEqual(usageOf(present))
      const split = <T>(key: (call: CallFact) => T) => [...new Set(present.map(key))].filter(value => value !== null).toSorted().map(value => [value, usageOf(present.filter(call => key(call) === value))] as const)
      expect(answer.byModel.map(rounded)).toEqual(split(({ model }) => model).map(([model, usage]) => ({ model, isPaid: !model.startsWith("transformers.js/"), ...usage })))
      expect(answer.byProfile.map(rounded)).toEqual(split(({ profile }) => profile).map(([profile, usage]) => ({ profile, ...usage })))
      expect(answer.byRole.map(rounded).toSorted((a, b) => (a.role < b.role ? -1 : 1))).toEqual(split(({ role }) => role).map(([role, usage]) => ({ role, ...usage })) as never)
      expect(rounded(answer.withoutRole)).toEqual(usageOf(present.filter(({ role }) => role === null)))

      const { tasks, others } = answer.byTask
      const ids = new Set(present.map(({ taskId }) => taskId))
      const named = new Set(tasks.map(({ taskId }) => taskId))
      expect([named.size, others.tasks]).toEqual([tasks.length, ids.size - tasks.length])
      for (const { taskId, role, ...usage } of tasks) expect({ role, ...rounded(usage) }).toEqual({ role: present.find(call => call.taskId === taskId)!.role as never, ...usageOf(present.filter(call => call.taskId === taskId)) })
      expect(rounded(others)).toEqual({ tasks: others.tasks, ...usageOf(present.filter(({ taskId }) => !named.has(taskId))) })
      expect(JSON.stringify(answer)).not.toContain("assistant/")

      const { sources, shared, unattributed } = answer.bySource
      const isOnly = ({ sources: [only, ...more] }: { sources: [string?, ...string[]] }, key: string) => only === key && more.length === 0
      const causesOf = (call: CallFact) => ({ sources: [...call.sources] as [string?, ...string[]] })
      const keys = [...new Set(present.flatMap(({ sources }) => [...sources]))].filter(key => key !== NOTHING_KNOWN)
      expect(new Set(sources.map(({ kind, name }) => `${kind}:${name ?? ""}`))).toEqual(new Set(keys))
      for (const { kind, name, sharedCalls, ...usage } of sources) {
        const key = `${kind}:${name ?? ""}`
        expect({ sharedCalls, ...rounded(usage) }).toEqual({ sharedCalls: present.filter(({ sources }) => sources.has(key) && sources.size > 1).length, ...usageOf(present.filter(call => isOnly(causesOf(call), key))) })
      }
      expect(rounded(shared)).toEqual(usageOf(present.filter(({ sources }) => sources.size > 1)))
      expect(rounded(unattributed)).toEqual(usageOf(present.filter(({ sources }) => sources.size === 0 || (sources.size === 1 && sources.has(NOTHING_KNOWN)))))

      // Each split holds every call once.
      const { calls, failed, inputTokens, estimatedCostUsd } = answer.totals
      const all = { calls, failed, inputTokens: { ...inputTokens, known: inputTokens.known ?? 0 }, estimatedCostUsd: { ...estimatedCostUsd, known: near(estimatedCostUsd.known ?? 0) } }
      for (const parts of [answer.buckets, answer.byModel, answer.byProfile, [...answer.byRole, answer.withoutRole], [...tasks, others], [...sources, answer.bySource.others, shared, unattributed]]) expect(added(parts)).toEqual(all)
    }
  })

  test("Topics, where a Ticket with several counts for each and once in the total", async () => {
    const { topics, untagged, total } = await get(started, "getTopicDistribution", period)
    const published = history.tickets.filter(({ published }) => isIn(period, published))
    const [uploads, exports] = history.topicIds as [string, string]
    const expected = [uploads, exports].map(id => {
      const own = published.filter(({ topics }) => topics.includes(id))
      return { topic: { id, name: id.slice(6) }, published: own.length, open: own.filter(({ resolved }) => resolved === null).length }
    })
    expect(topics).toEqual(expected.toSorted((a, b) => b.published - a.published || (a.topic.name < b.topic.name ? -1 : 1)))
    expect({ untagged, total }).toEqual({ untagged: published.filter(({ topics }) => !topics.includes(uploads) && !topics.includes(exports)).length, total: published.length })
    expect(sum(topics.map(({ published }) => published))).toBeGreaterThan(total - untagged)
  })
})

test("the history holds what the questions are about", () => {
  const { calls, tickets, runs } = history
  const has = (is: (call: CallFact) => boolean) => calls.some(call => isIn(PERIOD, call.at) && is(call))
  expect(tickets.some(({ topics }) => topics.length > 1)).toBe(true)
  expect(runs.some(({ status }) => status === null)).toBe(true)
  expect([has(({ sources }) => sources.size > 1), has(({ sources }) => sources.size === 0), has(({ sources }) => sources.has(CONCLUSIONS)), has(({ sources }) => sources.has(NOTHING_KNOWN)), has(({ role }) => role === null)]).toEqual([true, true, true, true, true])
  expect([has(({ hasEnded }) => !hasEnded), has(({ isFailed }) => isFailed), has(({ tokens }) => tokens === null), has(({ tokens }) => tokens?.cached === null), has(({ tokens, cost }) => tokens !== null && cost === null)]).toEqual([true, true, true, true, true])
})

test("what is not named one by one is added up, for tasks and for sources", async () => {
  const records = createAnalyticsRecords(database)
  const span = { edges: [PERIOD.from, PERIOD.to], until: PERIOD.to }
  const [all, few] = [await records.usageSplit(span, PERIOD.to, 1_000), await records.usageSplit(span, PERIOD.to, 2)]
  // Answers of the assistant are never named.
  expect(all.otherTasks!.tasks).toBe(new Set(history.calls.filter(({ at, role }) => isIn(PERIOD, at) && role === "assistant").map(({ taskId }) => taskId)).size)
  expect([few.tasks, few.sources]).toEqual([all.tasks.slice(0, 2), all.sources.slice(0, 2)])
  expect(few.otherTasks!.tasks).toBe(all.tasks.length + all.otherTasks!.tasks - 2)
  expect([few.otherSources!.sources, all.otherSources]).toEqual([all.sources.length - 2, null])
  expect(added([...few.tasks, few.otherTasks!])).toEqual(added([all.totals]))
  expect(added([...few.sources, few.otherSources!, few.shared, few.unattributed])).toEqual(added([all.totals]))
  const costs = all.sources.map(({ estimatedCostUsd }) => estimatedCostUsd.known ?? -1)
  expect(costs).toEqual(costs.toSorted((a, b) => b - a))
})

test("the overview, the trends and the usage of the models tell the same numbers", async () => {
  // Whole days in UTC, because that report has no other ones.
  const whole = { from: "2026-10-12T00:00:00.000Z", to: "2026-11-07T00:00:00.000Z", timeZone: "UTC" }
  const { inPeriod, now, coverage } = await get(started, "getAnalyticsOverview", whole)
  const [ticketTrend, beliefTrend, sourceTrend, runTrend, usageTrend] = await Promise.all([
    get(started, "getTicketTrends", whole),
    get(started, "getBeliefTrends", whole),
    get(started, "getSourceStatistics", whole),
    get(started, "getRunStatistics", whole),
    get(started, "getUsageStatistics", whole),
  ])
  expect(inPeriod).toEqual({
    ticketsPublished: ticketTrend.totals.published,
    ticketsResolved: ticketTrend.totals.resolved,
    beliefsRecorded: sum(Object.values(beliefTrend.totals.recorded)),
    beliefsRetired: beliefTrend.totals.retired,
    sourcesAdmitted: sum(sourceTrend.buckets.map(({ admitted }) => admitted)),
    judgments: 0,
    runs: runTrend.totals,
    usage: usageTrend.totals,
  })
  expect(now).toMatchObject({ tickets: { open: ticketTrend.buckets.at(-1)!.openAtEnd, resolved: history.tickets.filter(({ resolved }) => resolved !== null).length }, beliefs: { active: beliefTrend.buckets.at(-1)!.activeAtEnd, retired: history.beliefs.filter(({ retired }) => retired !== null).length }, repositories: 2, documents: 2, topics: 2 })
  const { total } = (await started.send("GET", "/api/findings?limit=1")).body
  expect(total).toBe(now.tickets.open + now.tickets.resolved)
  expect((await started.send("GET", "/api/beliefs?limit=1&state=retired")).body.total).toBe(now.beliefs.retired)
  expect(now.members).toBe((await started.send("GET", "/api/members")).body.members.filter(({ isActive }: { isActive: boolean }) => isActive).length)
  expect(coverage.incomplete.filter(({ reason }) => reason === "records_missing").map(({ part }) => part)).toEqual(["runs", "usage"])

  // Settings can be read for 31 days at most.
  const { lines } = (await started.send("GET", "/api/settings/models/usage?from=2026-10-12&to=2026-11-06")).body as ModelUsageReport
  const count = (pick: (line: ModelUsageReport["lines"][number]) => number) => sum(lines.map(pick))
  const { calls, failed, inputTokens, cachedInputTokens, totalTokens, estimatedCostUsd } = usageTrend.totals
  expect([count(line => line.calls), count(line => line.failed)]).toEqual([calls, failed])
  expect({ known: count(line => line.inputTokens.known), unknownCalls: count(line => line.inputTokens.unknownCalls) }).toEqual(inputTokens as never)
  expect(count(line => line.cachedInputTokens.unknownCalls)).toBe(cachedInputTokens.unknownCalls)
  expect(count(line => line.totalTokens.known)).toBe(totalTokens.known!)
  expect(near(count(line => line.estimatedCostUsd?.known ?? 0))).toBe(near(estimatedCostUsd.known))
  expect(lines.filter(({ isPaid }) => !isPaid).every(({ estimatedCostUsd }) => estimatedCostUsd?.known === 0 && estimatedCostUsd.unknownCalls === 0)).toBe(true)
  for (const { day, calls } of usageTrend.buckets.map(({ from, calls }) => ({ day: from.slice(0, 10), calls }))) expect(sum(lines.filter(line => line.day === day).map(line => line.calls))).toBe(calls)
})

test("a bucket is partial if the period cuts it, if it is not over and if it begins before the first record", async () => {
  const { buckets, coverage, computedAt } = await get(started, "getTicketTrends", { from: "2026-10-09T22:00:00.000Z", to: "2026-11-09T23:00:00.000Z", timeZone: "Europe/Berlin" })
  const first = new Date(Math.min(...history.tickets.map(({ published }) => published))).toISOString()
  expect(computedAt).toBe(new Date(NOW).toISOString())
  expect(coverage).toEqual({ recordedSince: first, incomplete: [{ part: "tickets", reason: "not_recorded_yet", from: "2026-10-09T22:00:00.000Z", to: first }] })
  expect(buckets.filter(({ isPartial }) => !isPartial).map(({ from }) => from)).toEqual(buckets.map(({ from }) => from).filter(from => from >= first && from < "2026-11-05T23:00:00.000Z"))
  // Days that have not come yet hold nothing, and what is open now stays open.
  expect(new Set(buckets.slice(-3).map(({ published, resolved, openAtEnd }) => `${published} ${resolved} ${openAtEnd}`)).size).toBe(1)
  // A period in the future is only a number of empty buckets, and one before the first record says so.
  const [later, before] = [{ from: "2027-01-01T00:00:00.000Z", to: "2027-01-03T00:00:00.000Z" }, { from: "2026-09-01T00:00:00.000Z", to: "2026-09-03T00:00:00.000Z" }]
  for (const name of ["getTicketTrends", "getBeliefTrends", "getSourceStatistics", "getRunStatistics", "getUsageStatistics"] as const) {
    expect((await get(started, name, later)).buckets.map(({ isPartial }) => isPartial)).toEqual([true, true])
    expect((await get(started, name, before)).coverage.incomplete).toMatchObject([{ reason: "not_recorded_yet", ...before }])
  }
})

test("private reviews are in no number and no time, for a Member and for an Admin", async () => {
  const early = FIRST - 86_400_000
  const query = { from: "2026-10-01T00:00:00.000Z", to: "2026-11-07T00:00:00.000Z", timeZone: "Europe/Berlin" }
  const names = Object.keys(ANALYTICS_OPERATIONS) as Names[]
  const readAll = async (member: string) => {
    const answers = []
    for (const name of names) answers.push(await get(started, name, query, member))
    answers.push((await started.send("GET", "/api/settings/models/usage?from=2026-10-10&to=2026-11-06")).body)
    return JSON.stringify(answers)
  }
  const before = await readAll("robin")
  expect(await readAll("alex")).toBe(before)
  // One before everything else, a failed one, one without an end and one that an investigation caused.
  const call = { profile: "secret", model: "acme/secret", tokens: { input: 7_777, cached: 7, output: 77 }, cost: 77, isFailed: false, hasEnded: true }
  const actor = { kind: ActorKind.Skeptic, id: "skeptic" }
  const review = (index: number, start: number, status: "completed" | "failed" | null) =>
    writeRun(database, { runId: `review-run-${index}`, taskId: `review-investigate-${index}-0-0-1`, actor, causes: ["read-1"], start, end: status && { at: start + 9_000_000, status }, calls: [{ ...call, at: start }, { ...call, at: start + 1, isFailed: true }, { ...call, at: start + 2, hasEnded: false }] })
  await Promise.all([review(0, early, "completed"), review(1, FIRST + 5 * 86_400_000, "failed"), review(2, FIRST + 6 * 86_400_000, null)])
  expect(await readAll("robin")).toBe(before)
  expect(await readAll("alex")).toBe(before)
  expect(before).not.toContain("review-investigate")
})

test("a wrong period, zone, interval or filter is refused before anything is counted", async () => {
  const query = { ...PERIOD, timeZone: "UTC" }
  const wrong = [{ ...query, to: query.from }, { ...query, from: query.to, to: query.from }, { ...query, timeZone: "Europe/Atlantis" }, { ...query, timeZone: "+02:00" }, { ...query, to: "2027-10-15T07:30:00.000Z" }, { ...query, interval: "hour" }, { ...query, from: "yesterday" }]
  for (const bad of wrong) expect((await started.send("GET", `/api/analytics/tickets?${new URLSearchParams(bad)}`)).status).toBe(400)
  for (const role of ["human", "reviewer"]) expect((await started.send("GET", `/api/analytics/usage?${new URLSearchParams({ ...query, role })}`)).status).toBe(400)
  expect((await started.send("GET", `/api/analytics/overview?${new URLSearchParams(query)}`, "nobody")).status).toBe(400)
})

test("nobody can narrow down when the assistant was asked: only its day in UTC is told", async () => {
  const days = [...new Set(history.runs.filter(({ role }) => role === "assistant").map(({ started }) => started))]
  expect(days.length).toBeGreaterThan(1)
  const instant = (at: number) => new Date(at).toISOString()
  for (const day of days) {
    const own = history.runs.filter(({ role, started }) => role === "assistant" && started === day).length
    for (const timeZone of ["UTC", "Asia/Kathmandu"]) {
      const ask = { role: "assistant", interval: "day", timeZone }
      expect((await get(started, "getRunStatistics", { ...ask, from: instant(day), to: instant(day + 60_000) })).totals.runs).toBe(own)
      const rest = { ...ask, from: instant(day + 1), to: instant(day + 86_400_000) }
      expect((await get(started, "getRunStatistics", rest)).totals.runs).toBe(0)
      expect((await get(started, "getUsageStatistics", rest)).totals.calls).toBe(0)
    }
  }
})

// Two workspaces that differ only in the moment of a question must give the same answers, at every later time and for every
// period. So no number, time, gap or partial bucket can tell the moment, whichever field somebody looks at.
describe("the moment of a question shows nowhere", () => {
  const DAY = 86_400_000
  const day = Date.parse("2026-11-10T00:00:00.000Z")
  const instant = (at: number) => new Date(at).toISOString()
  // Just after midnight, in the middle, and the last instant of the day.
  const moments = [day + 61_007, day + 13 * 3_600_000 + 37 * 60_000 + 21_123, day + DAY - 1]
  const call = { profile: "standard", model: "acme/large", tokens: { input: 100, cached: null, output: 10 }, cost: 0.001, isFailed: false, hasEnded: true }
  const assistant = { kind: "assistant", id: "assistant" }

  type Told = { answers: Record<string, string>; since: (string | null)[]; lost: string[] }
  // Everything that adds up runs or calls, for periods whose ends go through the day, at one time of the server.
  async function tell(asked: Started): Promise<Told> {
    const told: Told = { answers: {}, since: [], lost: [] }
    const ends = [0, 1, 60_000, 6 * 3_600_000, 13 * 3_600_000 + 37 * 60_000, 13 * 3_600_000 + 38 * 60_000, DAY - 1, DAY].map(ms => day + ms)
    const periods = [[day - 3 * DAY, day + 4 * DAY], ...ends.slice(1).map(end => [day, end]), ...ends.slice(0, -1).map(begin => [begin, day + DAY])] as [number, number][]
    for (const timeZone of ["UTC", "Asia/Kathmandu"]) {
      for (const [from, to] of periods) {
        const period = { from: instant(from), to: instant(to), timeZone }
        for (const name of ["getAnalyticsOverview", "getRunStatistics", "getUsageStatistics"] as const) {
          for (const role of name === "getAnalyticsOverview" ? [undefined] : [undefined, "assistant"]) {
            const { computedAt: _, ...answer } = await get(asked, name, { ...period, ...(role && { role }) })
            told.answers[`${name} ${role} ${timeZone} ${from} ${to}`] = JSON.stringify(answer)
            told.since.push(answer.coverage.recordedSince)
            told.lost.push(...answer.coverage.incomplete.filter(({ reason }) => reason === "records_missing").map(({ part }) => part))
          }
        }
      }
    }
    told.answers.models = JSON.stringify((await asked.send("GET", "/api/settings/models/usage?from=2026-11-08&to=2026-11-13")).body)
    const { observedAt: _, ...status } = (await asked.send("GET", "/api/status")).body
    told.answers.status = JSON.stringify(status.model)
    return told
  }

  // The answers after the end of the day, before and after the last moment at which a call could still be at work.
  async function answersFor(at: number, hasEnded: boolean, more: Parameters<typeof writeRun>[1][], isCut = false) {
    const own = await createEmptyDatabase()
    const clock = new ControlledClock(day + DAY + 60_000)
    const asked = await startProcess(own.url, NO_VENDOR, { clock })
    const rows = openDatabase(own.url)
    try {
      await writeRun(rows, { runId: "run-answer", taskId: "assistant/answer", actor: assistant, start: at, end: hasEnded ? { at: at + 2_000, status: "completed" } : null, calls: [{ ...call, at: at + (at === day + DAY - 1 ? 0 : 500), hasEnded }], isCut })
      for (const run of more) await writeRun(rows, run)
      const told = [await tell(asked)]
      // An hour after the question of any moment, but the last one.
      clock.advance(3_500_000)
      told.push(await tell(asked))
      clock.advance(DAY)
      told.push(await tell(asked))
      return told as [Told, Told, Told]
    } finally {
      await rows.close()
      await asked.app.close()
      await own.drop()
    }
  }

  test.each([[true], [false]])("the only record is an answer, with an end: %p", async hasEnded => {
    const [first, ...others] = await Promise.all(moments.map(at => answersFor(at, hasEnded, [])))
    for (const other of others) for (const [step, told] of other.entries()) expect(told).toEqual(first![step]!)
    expect(new Set(first!.flatMap(({ since }) => since))).toEqual(new Set([instant(day)]))
    // It is lost once a question from the last instant of the day would be, for all of them at the same time.
    expect(first!.map(({ lost }) => new Set(lost))).toEqual([new Set(), new Set(), new Set(hasEnded ? [] : ["runs", "usage"])] as never)
  })

  test("an answer is earlier than all other work, or on the same day after it", async () => {
    const investigation = (at: number) => ({ runId: "run-other", taskId: "investigate-1", actor: { kind: "investigator", id: "investigator" }, start: at, end: { at: at + 9_000, status: "completed" as const }, calls: [{ ...call, at: at + 500 }] })
    for (const [other, since] of [[day + 2 * DAY + 5_000, day], [day + 8 * 3_600_000, day], [day - DAY + 5_000, day - DAY + 5_000]] as const) {
      const [first, second] = await Promise.all([moments[0]!, moments[1]!].map(at => answersFor(at, true, [investigation(other)])))
      expect(second!).toEqual(first!)
      const runs = Object.entries(first![2].answers).filter(([name]) => name.startsWith("getRunStatistics")).map(([, answer]) => JSON.parse(answer).coverage.recordedSince)
      expect(new Set(runs)).toEqual(new Set([instant(since)]))
    }
  })

  test("a record that lost its begin names no role, and still tells only its day and no task", async () => {
    const [first, second] = await Promise.all([moments[0]!, moments[1]!].map(at => answersFor(at, true, [], true)))
    expect(second!).toEqual(first!)
    const whole = JSON.parse(first![0].answers[`getUsageStatistics undefined UTC ${day - 3 * DAY} ${day + 4 * DAY}`]!)
    expect(whole).toMatchObject({ totals: { calls: 1 }, withoutRole: { calls: 1 }, byRole: [], byTask: { tasks: [], others: { tasks: 1, calls: 1 } }, coverage: { recordedSince: instant(day) } })
    expect(JSON.stringify(first)).not.toContain("assistant/")
  })
})

test("a new workspace: without a record everything is 0 and known, and a real question counts once it is published", async () => {
  const own = await createEmptyDatabase()
  // The recorder takes the time of the machine, so what it writes is before this moment.
  const clock = new ControlledClock(Date.now() + 60_000)
  const fresh = await startProcess(own.url, NO_VENDOR, { clock })
  try {
    const query = { from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 86_400_000).toISOString(), timeZone: "America/New_York" }
    const none = { known: 0, unknownCalls: 0 }
    const noUsage = { calls: 0, failed: 0, inputTokens: none, cachedInputTokens: none, outputTokens: none, totalTokens: none, estimatedCostUsd: none, reportedCostUsd: none }
    const noRuns = { runs: 0, completed: 0, failed: 0, cancelled: 0, unfinished: 0, duration: null }
    const nothing = await get(fresh, "getAnalyticsOverview", query, "robin")
    expect(nothing.coverage).toEqual({ recordedSince: null, incomplete: [] })
    expect(nothing.inPeriod).toEqual({ ticketsPublished: 0, ticketsResolved: 0, beliefsRecorded: 0, beliefsRetired: 0, sourcesAdmitted: 0, judgments: 0, runs: noRuns, usage: noUsage })
    const usage = await get(fresh, "getUsageStatistics", query)
    expect(usage).toMatchObject({ totals: noUsage, byRole: [], byModel: [], byProfile: [], withoutRole: noUsage, byTask: { tasks: [], others: { tasks: 0, ...noUsage } }, bySource: { sources: [], others: { sources: 0, ...noUsage }, shared: noUsage, unattributed: noUsage } })
    expect(usage.buckets.every(({ isPartial }) => isPartial)).toBe(true)
    expect((await get(fresh, "getSourceStatistics", query)).documents).toEqual({ lastAddedAt: null, versions: { found: 0, admitted: 0, empty: 0, failed: 0, pending: 0 }, beliefsRecorded: 0 })
    expect(await get(fresh, "getTopicDistribution", query)).toMatchObject({ topics: [], untagged: 0, total: 0 })

    const history = historian(fresh.app)
    const basis = { source_refs: [{ source_id: "S-rule", locator: "L1" }], premise_refs: [], reason: "The line says so" }
    const { changes } = await history.commit(ActorKind.Provider, "admit-rule", [{ type: "create", draft: draft({ basis }) }], [prepared("S-rule", "Exports are CSV\n")])
    const ref = changes[0]!.belief
    // The first attempt fails. The second one asks two questions.
    await history.run(ActorKind.Investigator, "investigate-1", async () => Promise.reject(new Error("simulated"))).catch(() => {})
    const ask = (question: string, trace: TraceRef[]): Output => ({ type: "review", classification: "open_question", intent: { target: { ref }, question, reason: "It is not said", delivery: "board" }, basis: { source_refs: [], premise_refs: [ref], reason: "The rule names no owner" }, reads: trace })
    await history.judge("investigate-1", [ref], reads => ({ results: [{ seed: ref, status: "covered", outputs: [ask("Who owns the exports?", reads(ref)), ask("Who reads the exports?", reads(ref))] }] }))
    const waiting = await get(fresh, "getAnalyticsOverview", query)
    expect(waiting.inPeriod).toMatchObject({ ticketsPublished: 0, beliefsRecorded: 1, judgments: 1, runs: { runs: 2, completed: 1, failed: 1, cancelled: 0, unfinished: 0 } })
    expect(waiting.now).toMatchObject({ tickets: { open: 0, resolved: 0 }, beliefs: { active: 1, retired: 0 } })

    // A question that its review drops changes nothing at all.
    await history.review("investigate-1", { resultIndex: 0, outputIndex: 0 }, [ref], "suppress", "It is known")
    expect(await get(fresh, "getAnalyticsOverview", query)).toEqual(waiting)
    await history.review("investigate-1", { resultIndex: 0, outputIndex: 1 }, [ref], "approve", "Nobody knows")
    const published = await get(fresh, "getAnalyticsOverview", query)
    expect(published).toMatchObject({ now: { tickets: { open: 1, resolved: 0 } }, inPeriod: { ...waiting.inPeriod, ticketsPublished: 1 } })
    for (const [path, count] of [["findings", 1], ["judgments", 1], ["beliefs", 1]] as const) expect((await fresh.send("GET", `/api/${path}?limit=5`)).body.total).toBe(count)
  } finally {
    await fresh.app.close()
    await own.drop()
  }
})

import { BeliefKind, Classification, type Id, OperationError, OperationErrorCode, ReviewDelivery, type Timestamp } from "@beliefloop/contracts"
import {
  type ANALYTICS_OPERATIONS,
  type AnalyticsCoverage,
  AnalyticsPart,
  AnalyzedRole,
  type Handlers,
  IncompleteReason,
  NOT_SHOWN,
  type RunTotals,
  type TopicRef,
  type TrendInterval,
  USAGE_EXCLUDES,
  USAGE_LINES,
  type UsageTotals,
} from "@beliefloop/contracts/http"
import type { MeasuredCalls } from "../models"
import type { People } from "../people"
import { type Bounds, type Bucket, bucketsOf } from "./periods"
import type { AnalyticsRecords, InBucket, Lost, RunCounts, Span, TicketCounts } from "./ports"

export type { AnalyticsRecords, InBucket, RunCounts, Span, UsageFilter } from "./ports"

// The topics module decides which Topics are active.
export interface ActiveTopics {
  activeOf(tagIds: Id[]): Promise<TopicRef[]>
  activeIds(): Promise<Id[]>
}
export type AnalyticsPorts = { records: AnalyticsRecords; topics: ActiveTopics; people: Pick<People, "directory">; isCharged(model: string): boolean; now(): Date }

// Longer than any run or call may take, so what has no end by then never gets one.
const LOST_AFTER_MS = 3_600_000
const NO_TICKETS: TicketCounts = { openBefore: 0, buckets: [], published: { difference: 0, open_question: 0, notify: 0, board: 0 } }

const NOTHING = { known: 0, unknownCalls: 0 }
const NO_CALLS: MeasuredCalls = { calls: 0, failed: 0, unfinished: 0, inputTokens: NOTHING, cachedInputTokens: NOTHING, outputTokens: NOTHING, reasoningTokens: NOTHING, totalTokens: NOTHING, estimatedCostUsd: NOTHING, reportedCostUsd: NOTHING }

type Period = Bounds & { timeZone: string }
type Gap = AnalyticsCoverage["incomplete"][number]
type Firsts = Partial<Record<AnalyticsPart, Timestamp | null>>

const later = (at: Timestamp, ms: number): Timestamp => new Date(Date.parse(at) + ms).toISOString()
const earliest = (instants: (Timestamp | null | undefined)[]): Timestamp | null => instants.flatMap(at => (at ? [at] : [])).toSorted()[0] ?? null

// Counts what the other modules recorded, for everybody the same. It stores nothing and calls no model. What only a review
// did is in no number, because the records leave it out.
export function createAnalyticsHandlers({ records, topics, people, isCharged, now }: AnalyticsPorts): Handlers<typeof ANALYTICS_OPERATIONS> {
  // Everything of one answer is counted up to one moment.
  function begin({ from, to, timeZone }: Period) {
    const computedAt = now().toISOString()
    const after = later(computedAt, 1)
    const until = to < after ? to : after
    const answer = (firsts: Firsts, gaps: Gap[] = []) => ({
      period: { from, to, timeZone },
      computedAt,
      coverage: { recordedSince: earliest(Object.values(firsts)), incomplete: [...notYet({ from, to }, firsts), ...gaps] },
      notShown: NOT_SHOWN,
    })
    return { computedAt, lostBefore: later(computedAt, -LOST_AFTER_MS), whole: { edges: [from, to], until } satisfies Span, until, answer }
  }

  function beginTrend(query: Period & { interval: TrendInterval }) {
    const begun = begin(query)
    const buckets = bucketsOf(query, query.interval)
    const span: Span = { edges: [query.from, ...buckets.map(({ to }) => to)], until: begun.until }
    // One entry for each bucket, with `none` where nothing happened.
    const fill = <T, R>(counted: InBucket<T>[], first: Timestamp | null, none: T, view: (counts: T) => R) => {
      const at = new Map(counted.map(counts => [counts.bucket, counts]))
      return buckets.map((bucket, index) => ({ from: bucket.from, to: bucket.to, isPartial: isPartial(bucket, begun.computedAt, first), ...view(at.get(index) ?? none) }))
    }
    return { ...begun, buckets, span, interval: query.interval, fill }
  }

  return {
    async getAnalyticsOverview({ query }) {
      const { whole, answer, lostBefore } = begin(query)
      const { Tickets, Beliefs, Sources, Runs, Usage } = AnalyticsPart
      const [firsts, present, ticketCounts, beliefCounts, intake, judgments, active, { members }, runs, usage] = await Promise.all([
        records.firstOf([Tickets, Beliefs, Sources]),
        records.now(),
        records.tickets(whole),
        records.beliefs(whole),
        records.intake(whole),
        records.judgments(whole),
        topics.activeIds(),
        people.directory(),
        ifReadable(() => Promise.all([records.firstOf([Runs]), records.runs(whole, lostBefore)])),
        ifReadable(() => Promise.all([records.firstOf([Usage]), records.usage(whole, lostBefore)])),
      ])
      const { from, to } = query
      const gapsOf = (part: AnalyticsPart, read: [Firsts, { lost: Lost }] | null): Gap[] =>
        read === null ? [{ part, reason: IncompleteReason.Unavailable, from, to }] : read[1].lost ? [{ part, reason: IncompleteReason.RecordsMissing, from, to }] : []
      const recorded = total(beliefCounts.buckets, ({ recorded }) => sumOf(recorded))
      return {
        ...answer({ ...firsts, ...runs?.[0], ...usage?.[0] }, [...gapsOf(Runs, runs), ...gapsOf(Usage, usage)]),
        now: { ...present, topics: active.length, members: members.filter(({ isActive }) => isActive).length },
        inPeriod: {
          ticketsPublished: total(ticketCounts.buckets, ({ published }) => published),
          ticketsResolved: total(ticketCounts.buckets, ({ resolved }) => resolved),
          beliefsRecorded: recorded,
          beliefsRetired: total(beliefCounts.buckets, ({ retired }) => retired),
          sourcesAdmitted: total(intake.buckets, ({ admitted }) => admitted),
          judgments,
          runs: runs && runTotals(runs[1].totals),
          usage: usage && usageTotals(usage[1].totals),
        },
      }
    },

    async getTicketTrends({ query }) {
      const { span, answer, fill, interval } = beginTrend(query)
      const { topic, classification, delivery } = query
      // A pending Topic is private, so it gets the same answer as one that does not exist.
      const isKnown = topic === undefined || (await topics.activeOf([topic])).length > 0
      const [firsts, counts] = await Promise.all([records.firstOf([AnalyticsPart.Tickets]), isKnown ? records.tickets(span, { topic, classification, delivery }) : NO_TICKETS])
      const { difference, open_question, notify, board } = counts.published
      let openAtEnd = counts.openBefore
      return {
        ...answer(firsts),
        interval,
        buckets: fill(counts.buckets, firsts.tickets!, { published: 0, resolved: 0 }, ({ published, resolved }) => ({ published, resolved, openAtEnd: (openAtEnd += published - resolved) })),
        totals: {
          published: total(counts.buckets, ({ published }) => published),
          resolved: total(counts.buckets, ({ resolved }) => resolved),
          byClassification: { [Classification.Difference]: difference, [Classification.OpenQuestion]: open_question },
          byDelivery: { [ReviewDelivery.Notify]: notify, [ReviewDelivery.Board]: board },
        },
      }
    },

    async getBeliefTrends({ query }) {
      const { span, answer, fill, interval } = beginTrend(query)
      const [firsts, { activeBefore, buckets }] = await Promise.all([records.firstOf([AnalyticsPart.Beliefs]), records.beliefs(span, query.kind)])
      const none = { recorded: { observed: 0, asserted: 0, inferred: 0 }, retired: 0, replaced: 0 }
      const recordedOf = (kind: BeliefKind) => total(buckets, ({ recorded }) => recorded[kind])
      let activeAtEnd = activeBefore
      return {
        ...answer(firsts),
        interval,
        buckets: fill(buckets, firsts.beliefs!, none, ({ recorded, retired }) => ({ recorded, retired, activeAtEnd: (activeAtEnd += sumOf(recorded) - retired) })),
        totals: {
          recorded: { observed: recordedOf(BeliefKind.Observed), asserted: recordedOf(BeliefKind.Asserted), inferred: recordedOf(BeliefKind.Inferred) },
          retired: total(buckets, ({ retired }) => retired),
          replaced: total(buckets, ({ replaced }) => replaced),
        },
      }
    },

    async getSourceStatistics({ query }) {
      const { span, answer, fill, interval } = beginTrend(query)
      const [firsts, { buckets, repositories, documents }] = await Promise.all([records.firstOf([AnalyticsPart.Sources]), records.intake(span)])
      return {
        ...answer(firsts),
        interval,
        buckets: fill(buckets, firsts.sources!, { admitted: 0, empty: 0, failed: 0 }, ({ admitted, empty, failed }) => ({ admitted, empty, failed })),
        repositories,
        documents,
      }
    },

    async getTopicDistribution({ query }) {
      const { whole, answer } = begin(query)
      const [firsts, counts] = await Promise.all([records.firstOf([AnalyticsPart.Topics]), topics.activeIds().then(active => records.topics(whole, active))])
      return { ...answer(firsts), ...counts }
    },

    async getRunStatistics({ query }) {
      const { span, answer, fill, interval, buckets, lostBefore } = beginTrend(query)
      const [firsts, counts] = await Promise.all([records.firstOf([AnalyticsPart.Runs]), records.runs(span, lostBefore, query.role)])
      return {
        ...answer(firsts, missing(AnalyticsPart.Runs, counts.lost, buckets)),
        interval,
        buckets: fill(counts.buckets, firsts.runs!, { runs: 0, failed: 0 }, ({ runs, failed }) => ({ runs, failed })),
        totals: runTotals(counts.totals),
        byRole: counts.byRole.map(({ role, ...counts }) => ({ role, ...runTotals(counts) })),
      }
    },

    async getUsageStatistics({ query }) {
      const { span, answer, fill, interval, buckets, lostBefore } = beginTrend(query)
      const { role, model } = query
      const [firsts, usage] = await Promise.all([records.firstOf([AnalyticsPart.Usage]), records.usageSplit(span, lostBefore, USAGE_LINES, { role, model })])
      const { tasks, otherTasks, sources, otherSources } = usage
      return {
        ...answer(firsts, missing(AnalyticsPart.Usage, usage.lost, buckets)),
        interval,
        buckets: fill(usage.buckets, firsts.usage!, NO_CALLS, usageTotals),
        totals: usageTotals(usage.totals),
        byRole: Object.values(AnalyzedRole).flatMap(role => usage.byRole.filter(line => line.role === role).map(line => ({ role, ...usageTotals(line) }))),
        byModel: usage.byModel.map(line => ({ model: line.model, isPaid: isCharged(line.model), ...usageTotals(line) })),
        byProfile: usage.byProfile.map(line => ({ profile: line.profile, ...usageTotals(line) })),
        withoutRole: usageTotals(usage.byRole.find(({ role }) => role === null) ?? NO_CALLS),
        byTask: { tasks: tasks.map(line => ({ taskId: line.taskId, role: line.role, ...usageTotals(line) })), others: { tasks: otherTasks?.tasks ?? 0, ...usageTotals(otherTasks ?? NO_CALLS) } },
        bySource: {
          sources: sources.map(line => ({ kind: line.kind, name: line.name, ...usageTotals(line), sharedCalls: line.sharedCalls })),
          others: { sources: otherSources?.sources ?? 0, ...usageTotals(otherSources ?? NO_CALLS) },
          shared: usageTotals(usage.shared),
          unattributed: usageTotals(usage.unattributed),
        },
        excludes: [...USAGE_EXCLUDES],
      }
    },
  }
}

// The part of the period before the first record. Without any record there is nothing to wait for, and 0 is right.
const notYet = ({ from, to }: Bounds, firsts: Firsts): Gap[] =>
  Object.values(AnalyticsPart).flatMap(part => {
    const first = firsts[part]
    return first && from < first ? [{ part, reason: IncompleteReason.NotRecordedYet, from, to: first < to ? first : to }] : []
  })

const isPartial = ({ from, to, isCut }: Bucket, computedAt: Timestamp, first: Timestamp | null) => isCut || to > computedAt || first === null || from < first

// Told by whole buckets, because one that holds a record without an end can hold more of them.
function missing(part: AnalyticsPart, lost: Lost, buckets: Bucket[]): Gap[] {
  if (!lost) return []
  const holding = (at: Timestamp) => buckets.find(({ from, to }) => from <= at && at < to)!
  return [{ part, reason: IncompleteReason.RecordsMissing, from: holding(lost.from).from, to: holding(lost.to).to }]
}

// A dashboard is still of use without the numbers of Trace, which are the slowest to count.
async function ifReadable<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read()
  } catch (error) {
    if (error instanceof OperationError && (error.code === OperationErrorCode.Unavailable || error.code === OperationErrorCode.Timeout)) return null
    throw error
  }
}

const total = <T>(items: T[], count: (item: T) => number) => items.reduce((sum, item) => sum + count(item), 0)
const sumOf = (counts: Record<string, number>) => total(Object.values(counts), count => count)

const runTotals = ({ runs, completed, failed, cancelled, duration }: RunCounts): RunTotals => ({ runs, completed, failed, cancelled, unfinished: runs - completed - failed - cancelled, duration })
const usageTotals = ({ calls, failed, inputTokens, cachedInputTokens, outputTokens, totalTokens, estimatedCostUsd, reportedCostUsd }: MeasuredCalls): UsageTotals => ({
  calls,
  failed,
  inputTokens,
  cachedInputTokens,
  outputTokens,
  totalTokens,
  estimatedCostUsd,
  reportedCostUsd,
})

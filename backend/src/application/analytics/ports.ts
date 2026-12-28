import type { BeliefKind, Classification, Id, ReviewDelivery, Timestamp } from "@beliefloop/contracts"
import type { AnalyticsPart, AnalyzedRole, UsageSourceKind } from "@beliefloop/contracts/http"
import type { MeasuredCalls } from "../models"
import type { Bounds } from "./periods"

// `edges` are the begins of the buckets and the end of the last one, in order. Nothing from `until` on is counted, so an
// answer holds what there was at one moment.
export type Span = { edges: Timestamp[]; until: Timestamp }
// Only buckets in which something happened. The first one is 0.
export type InBucket<T> = T & { bucket: number }

export type TicketFilter = { topic?: Id; classification?: Classification; delivery?: ReviewDelivery }
export type TicketCounts = {
  // Those that were open when the period began.
  openBefore: number
  buckets: InBucket<{ published: number; resolved: number }>[]
  published: Record<Classification | ReviewDelivery, number>
}

export type BeliefCounts = { activeBefore: number; buckets: InBucket<{ recorded: Record<BeliefKind, number>; retired: number; replaced: number }>[] }

export type FoundCounts = Record<"found" | "admitted" | "empty" | "failed" | "pending", number>
export type IntakeCounts = {
  // Pull requests and versions together, by when their processing ended.
  buckets: InBucket<{ admitted: number; empty: number; failed: number }>[]
  // An archived one only if the period has something of it.
  repositories: { repository: string; lastSyncedAt: Timestamp | null; pullRequests: FoundCounts; beliefsRecorded: number }[]
  documents: { lastAddedAt: Timestamp | null; versions: FoundCounts; beliefsRecorded: number }
}

export type TopicCounts = { topics: { topic: { id: Id; name: string }; published: number; open: number }[]; untagged: number; total: number }

// Runs or calls without a recorded end that can no longer be at work: when the first and the last of them started. One of the
// assistant is lost once its whole day is, because the moment of its loss would tell when it began.
export type Lost = Bounds | null
export type RunCounts = {
  runs: number
  completed: number
  failed: number
  cancelled: number
  duration: { medianMs: number; p95Ms: number; longestMs: number } | null
}
export type RunsInPeriod = { buckets: InBucket<{ runs: number; failed: number }>[]; totals: RunCounts; byRole: (RunCounts & { role: AnalyzedRole })[]; lost: Lost }

export type UsageFilter = { role?: AnalyzedRole; model?: string }
export type UsageSplit = {
  buckets: InBucket<MeasuredCalls>[]
  // Null for calls whose record does not say who made them.
  byRole: (MeasuredCalls & { role: AnalyzedRole | null })[]
  byModel: (MeasuredCalls & { model: string })[]
  byProfile: (MeasuredCalls & { profile: string })[]
  // At most `limit` of each. The next line adds up the rest, and is null if there is none.
  tasks: (MeasuredCalls & { taskId: Id; role: AnalyzedRole | null })[]
  otherTasks: (MeasuredCalls & { tasks: number }) | null
  sources: (MeasuredCalls & { kind: UsageSourceKind; name: string | null; sharedCalls: number })[]
  otherSources: (MeasuredCalls & { sources: number }) | null
  shared: MeasuredCalls
  unattributed: MeasuredCalls
}

export type Now = { tickets: { open: number; resolved: number }; beliefs: { active: number; retired: number }; repositories: number; documents: number }

// Every method adds up in the database and answers with a bounded number of rows. A review is in no number.
export interface AnalyticsRecords {
  // When the first record of each part was made. Null if there is none. What the assistant did has no moment here and in no
  // other answer, only its day in UTC.
  firstOf(parts: AnalyticsPart[]): Promise<Partial<Record<AnalyticsPart, Timestamp | null>>>
  now(): Promise<Now>
  tickets(span: Span, filter?: TicketFilter): Promise<TicketCounts>
  beliefs(span: Span, kind?: BeliefKind): Promise<BeliefCounts>
  intake(span: Span): Promise<IntakeCounts>
  topics(span: Span, active: Id[]): Promise<TopicCounts>
  // `lostBefore`: what started before it and has no end is lost.
  runs(span: Span, lostBefore: Timestamp, role?: AnalyzedRole): Promise<RunsInPeriod>
  judgments(span: Span): Promise<number>
  // The totals alone, for a period as a whole.
  usage(span: Span, lostBefore: Timestamp, filter?: UsageFilter): Promise<{ totals: MeasuredCalls; lost: Lost }>
  usageSplit(span: Span, lostBefore: Timestamp, limit: number, filter?: UsageFilter): Promise<UsageSplit & { totals: MeasuredCalls; lost: Lost }>
}

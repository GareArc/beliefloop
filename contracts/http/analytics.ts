import { z } from "zod"
import { BeliefKind } from "../cognition/belief"
import { Classification, ReviewDelivery } from "../judgment"
import { Id, Text, Timestamp, type ValueOf } from "../primitives"
import { NotShown } from "./entity"
import { UsageExcludes } from "./models"
import { HttpMethod, operation } from "./operation"
import { TopicRef } from "./workspace"

// Counts and trends over time, so that no client loads whole lists to add them up. See #101. Owner: a read model over the
// records of the other modules, which it adds up in the database. It stores nothing of its own and calls no model. Single
// events are in `listActivity`, the present state is in `getStatus`, and the usage of one judgment stands with that
// judgment. The texts of `describe` are part of the OpenAPI document.
//
// Time
// - A period is half open: it holds what happened at or after `from` and before `to`.
// - `timeZone` decides where a day, a week or a month begins. A week begins on Monday. A day in which the clocks change
//   has 23 or 25 hours. `from` and `to` are instants and can cut the first and the last bucket.
// - Buckets follow each other without a hole. One without any event is there with 0.
// Unknown and incomplete
// - 0 means that it was counted and there was none. What nobody reported is null beside the number of calls that did not
//   report it, and it is never 0.
// - `coverage` says since when there are records and which part is incomplete, and why.
// Private
// - A total could tell that a question waits for its review or was dropped by it. So neither such a question nor a run, a
//   call, a token or a cost of any review is counted, for nobody. `notShown` says so in every answer.

const Count = z.int().nonnegative()
const DAY_MS = 86_400_000

export const TrendInterval = { Day: "day", Week: "week", Month: "month" } as const
export type TrendInterval = ValueOf<typeof TrendInterval>
// The longest period of each interval in days, which limits an answer to about 120 buckets.
export const PERIOD_LIMIT_DAYS: Readonly<Record<TrendInterval, number>> = { day: 93, week: 735, month: 3660 }

const isTimeZone = (name: string) => {
  try {
    return new Intl.DateTimeFormat("en", { timeZone: name }).resolvedOptions().timeZone !== ""
  } catch {
    return false
  }
}
export const TimeZone = Text.refine(name => /^[A-Za-z]/.test(name) && isTimeZone(name), "must be an IANA time zone, such as Europe/Berlin")
  .describe("The IANA name of the time zone in which days, weeks and months begin")

const periodQuery = {
  from: Timestamp.describe("The first instant that counts"),
  to: Timestamp.describe("The first instant that no longer counts. After `from`"),
  timeZone: TimeZone.default("UTC"),
}
const trendQuery = {
  ...periodQuery,
  interval: z.enum(TrendInterval).default(TrendInterval.Day).describe("One bucket for each. A period has at most 93 days by day, 735 by week and 3660 by month"),
}
type PeriodQuery = { from: string; to: string; interval?: TrendInterval }
const daysOf = ({ from, to }: PeriodQuery) => (Date.parse(to) - Date.parse(from)) / DAY_MS
// Refuses a period that ends before it starts or that has too many buckets, before anything is counted.
const forPeriod = <O extends { query: z.ZodObject }>(definition: O): O => ({
  ...definition,
  query: definition.query
    .refine(query => daysOf(query as PeriodQuery) > 0, { path: ["to"], error: "must be after `from`" })
    .refine(query => daysOf(query as PeriodQuery) <= PERIOD_LIMIT_DAYS[(query as PeriodQuery).interval ?? TrendInterval.Month], { path: ["to"], error: "is too far from `from` for this interval" }),
})

export const AnalyticsPart = { Tickets: "tickets", Beliefs: "beliefs", Sources: "sources", Topics: "topics", Runs: "runs", Usage: "usage" } as const
export type AnalyticsPart = ValueOf<typeof AnalyticsPart>
export const IncompleteReason = { NotRecordedYet: "not_recorded_yet", RecordsMissing: "records_missing", Unavailable: "unavailable" } as const
export type IncompleteReason = ValueOf<typeof IncompleteReason>

export const AnalyticsCoverage = z.strictObject({
  recordedSince: Timestamp.nullable().describe("The first record of this workspace that such an answer counts. Null if there is none yet. Before it, 0 only means that nobody counted. If that is work of the assistant, it is the begin of its day in UTC"),
  incomplete: z
    .array(
      z.strictObject({
        part: z.enum(AnalyticsPart),
        reason: z.enum(IncompleteReason).describe(
          "`not_recorded_yet`: this part of the period lies before the first record. `records_missing`: some records cannot be found or have no end, so the numbers are a lower limit. `unavailable`: the part could not be read, and null stands in place of its numbers",
        ),
        from: Timestamp,
        to: Timestamp,
      }),
    )
    .describe("Which part of the period cannot be trusted as a total. Empty if everything is counted"),
})
export type AnalyticsCoverage = z.infer<typeof AnalyticsCoverage>

const periodAnswer = {
  period: z.strictObject({ from: Timestamp, to: Timestamp, timeZone: TimeZone }).describe("What was asked for"),
  computedAt: Timestamp.describe("When it was counted. Whatever happens later is not in it, also if `to` is in the future"),
  coverage: AnalyticsCoverage,
  notShown: NotShown,
}

type Bounds = { from: string; to: string }
// The buckets fill the period without a hole and in order.
const fills = ({ period, buckets }: { period: Bounds; buckets: Bounds[] }) =>
  buckets.length > 0 && buckets[0]!.from === period.from && buckets.at(-1)!.to === period.to && buckets.every(({ from, to }, index) => from < to && (index === 0 || buckets[index - 1]!.to === from))
const bucketOf = <S extends z.ZodRawShape>(counts: S) =>
  z.strictObject({
    from: Timestamp.describe("The begin of the day, week or month in the time zone, or that of the period if it cuts the first one"),
    to: Timestamp.describe("The begin of the next one, or the end of the period"),
    isPartial: z.boolean().describe("Whether it holds less than its whole day, week or month: the period cuts it, it is not over yet, or it begins before the first record"),
    ...counts,
  })
const trendOf = <S extends z.ZodRawShape, T extends z.ZodRawShape>(counts: S, more: T) =>
  z
    .strictObject({ ...periodAnswer, interval: z.enum(TrendInterval), buckets: z.array(bucketOf(counts)).min(1).describe("The earliest first. One without any event is there too"), ...more })
    .refine(answer => fills(answer as unknown as { period: Bounds; buckets: Bounds[] }), { path: ["buckets"], error: "must fill the period without a hole" })

const byKind = z.strictObject({ observed: Count, asserted: Count, inferred: Count })
const byClassification = z.strictObject({ difference: Count, open_question: Count })
const byDelivery = z.strictObject({ notify: Count, board: Count })

// `calls`, `failed` and the names of the counters are those of `ModelUsageView`.
const measured = (value: z.ZodType<number, number>, meaning: string) =>
  z
    .strictObject({
      known: value.nullable().describe("The sum over the calls that are known. Null if there were calls and none is known. 0 without any call"),
      unknownCalls: Count.describe("How many calls did not report it. If there are any, `known` is a lower limit"),
    })
    .describe(meaning)
const Tokens = measured(Count, "Tokens that the providers reported")
export const UsageTotals = z.strictObject({
  calls: Count.describe("Requests that were sent to a provider, repetitions included"),
  failed: Count,
  inputTokens: Tokens,
  cachedInputTokens: Tokens.describe("The part of the input that the provider took from its cache"),
  outputTokens: Tokens,
  totalTokens: Tokens,
  estimatedCostUsd: measured(z.number().nonnegative(), "An estimate in US dollars, from the reported tokens and the price that was known when the call was made. It is no bill. A model without a price is unknown and not free. A model that runs on the server itself costs 0"),
  reportedCostUsd: measured(z.number().nonnegative(), "What the provider itself said that it charged for these calls, in US dollars. Never add it to the estimate, because both are about the same calls. Most providers say nothing, and then it is unknown"),
})
export type UsageTotals = z.infer<typeof UsageTotals>

// Who works by itself. The final review is left out, see above, so `skeptic` stands for its search for conflicts.
export const AnalyzedRole = { Provider: "provider", Investigator: "investigator", Skeptic: "skeptic", Dream: "dream", Assistant: "assistant" } as const
export type AnalyzedRole = ValueOf<typeof AnalyzedRole>
const role = z.enum(AnalyzedRole).describe("`provider` reads documents, pull requests and conclusions. `skeptic` stands for its search for conflicts only, because its reviews are private. `assistant` answers questions of members. Its work counts at the begin of its day in UTC, because the moment would tell who asked")

// What work belongs to: whatever was read to begin it, followed back over everything that it caused.
// - repository: its pull requests. document: its versions.
// - conclusions: what members concluded in Tickets, all together.
export const UsageSourceKind = { Repository: "repository", Document: "document", Conclusions: "conclusions" } as const
export type UsageSourceKind = ValueOf<typeof UsageSourceKind>
// The most lines that a split by task or by source names one by one.
export const USAGE_LINES = 50

const Milliseconds = z.int().nonnegative()
export const RunTotals = z.strictObject({
  runs: Count.describe("Attempts that started in the period. A task that was repeated has several"),
  completed: Count,
  failed: Count,
  cancelled: Count,
  unfinished: Count.describe("Without a recorded end: still running, or interrupted"),
  duration: z
    .strictObject({ medianMs: Milliseconds, p95Ms: Milliseconds, longestMs: Milliseconds })
    .nullable()
    .describe("From start to end in milliseconds, over the runs that ended. Null if none did"),
})
export type RunTotals = z.infer<typeof RunTotals>

const IntakeCounts = z
  .strictObject({ found: Count, admitted: Count, empty: Count, failed: Count, pending: Count })
  .describe("Pull requests or document versions that were found in the period, by where they stand now. `found` is the sum of the others")

export const ANALYTICS_OPERATIONS = {
  getAnalyticsOverview: forPeriod(
    operation({
      method: HttpMethod.Get,
      path: "/api/analytics/overview",
      summary: "The numbers of a dashboard: what there is now, and what happened in a period. The last events themselves are `GET /api/activity`",
      query: periodQuery,
      response: z.strictObject({
        ...periodAnswer,
        now: z
          .strictObject({
            tickets: z.strictObject({ open: Count, resolved: Count }),
            beliefs: z.strictObject({ active: Count, retired: Count }),
            repositories: Count.describe("Without archived ones"),
            documents: Count,
            topics: Count.describe("Active ones"),
            members: Count.describe("Active accounts"),
          })
          .describe("At `computedAt`, whatever the period is"),
        inPeriod: z.strictObject({
          ticketsPublished: Count,
          ticketsResolved: Count,
          beliefsRecorded: Count,
          beliefsRetired: Count,
          sourcesAdmitted: Count.describe("Pull requests and document versions that were read to their end and held at least one Belief"),
          judgments: Count,
          runs: RunTotals.nullable().describe("Null if they could not be read, see `coverage`"),
          usage: UsageTotals.nullable().describe("Null if it could not be read, see `coverage`"),
        }),
      }),
    }),
  ),
  getTicketTrends: forPeriod(
    operation({
      method: HttpMethod.Get,
      path: "/api/analytics/tickets",
      summary: "Published and resolved Tickets over time. Every filter narrows it",
      query: { ...trendQuery, topic: Id.optional(), classification: z.enum(Classification).optional(), delivery: z.enum(ReviewDelivery).optional() },
      response: trendOf(
        { published: Count, resolved: Count, openAtEnd: Count.describe("Open at the end of the bucket, or now if it is not over") },
        {
          totals: z.strictObject({
            published: Count,
            resolved: Count.describe("Resolved in the period, whenever they were published"),
            byClassification: byClassification.describe("Of the published ones"),
            byDelivery: byDelivery.describe("Of the published ones"),
          }),
        },
      ),
    }),
  ),
  getBeliefTrends: forPeriod(
    operation({
      method: HttpMethod.Get,
      path: "/api/analytics/beliefs",
      summary: "Recorded and retired Beliefs over time. More of them are not better: the numbers say nothing about their quality",
      query: { ...trendQuery, kind: z.enum(BeliefKind).optional() },
      response: trendOf({ recorded: byKind, retired: Count, activeAtEnd: Count }, { totals: z.strictObject({ recorded: byKind, retired: Count, replaced: Count.describe("How many of the retired ones name a replacement") }) }),
    }),
  ),
  getSourceStatistics: forPeriod(
    operation({
      method: HttpMethod.Get,
      path: "/api/analytics/sources",
      summary: "What each repository and all documents brought in, and how current each one is",
      query: trendQuery,
      response: trendOf(
        { admitted: Count, empty: Count, failed: Count },
        {
          repositories: z.array(
            z.strictObject({
              repository: Text,
              lastSyncedAt: Timestamp.nullable().describe("When GitHub was last read completely. Null if it never was"),
              pullRequests: IntakeCounts,
              beliefsRecorded: Count,
            }),
          ),
          documents: z.strictObject({ lastAddedAt: Timestamp.nullable(), versions: IntakeCounts, beliefsRecorded: Count }),
        },
      ),
    }),
  ),
  getTopicDistribution: forPeriod(
    operation({
      method: HttpMethod.Get,
      path: "/api/analytics/topics",
      summary: "How the Tickets that were published in a period spread over the active Topics",
      query: periodQuery,
      response: z.strictObject({
        ...periodAnswer,
        topics: z.array(z.strictObject({ topic: TopicRef, published: Count, open: Count.describe("How many of them are open now") })).describe("Those with the most Tickets first. A Ticket with several Topics counts for each, so the sum can be higher than `total`"),
        untagged: Count.describe("Tickets without an active Topic"),
        total: Count.describe("Each Ticket once"),
      }),
    }),
  ),
  getRunStatistics: forPeriod(
    operation({
      method: HttpMethod.Get,
      path: "/api/analytics/runs",
      summary: "The runs of each role: how many, how they ended and how long they took. Without the reviews of questions, which are private",
      query: { ...trendQuery, role: role.optional() },
      response: trendOf({ runs: Count, failed: Count }, { totals: RunTotals, byRole: z.array(z.strictObject({ role, ...RunTotals.shape })).describe("Only roles that ran") }),
    }),
  ),
  getUsageStatistics: forPeriod(
    operation({
      method: HttpMethod.Get,
      path: "/api/analytics/usage",
      summary: "Tokens and estimated cost of the models by role, by model and over time. The provider can bill more: calls for the review of questions are left out, because their number would tell about private questions",
      query: { ...trendQuery, role: role.optional(), model: Text.optional() },
      response: trendOf(UsageTotals.shape, {
        totals: UsageTotals,
        byRole: z.array(z.strictObject({ role, ...UsageTotals.shape })),
        byModel: z
          .array(z.strictObject({ model: Text, isPaid: z.boolean().describe("False for a model that runs on the server itself"), ...UsageTotals.shape }))
          .describe("By the name of the model that answered, with its provider in front"),
        byProfile: z.array(z.strictObject({ profile: Text, ...UsageTotals.shape })).describe("By the profile at the time of the call, also if it was changed or removed since"),
        withoutRole: UsageTotals.describe("Calls whose record does not say who made them. `byRole` and this add up to `totals`"),
        byTask: z
          .strictObject({
            tasks: z
              .array(z.strictObject({ taskId: Id.describe("The same for every attempt, and the ID of the judgment if it made one"), role: role.nullable(), ...UsageTotals.shape }))
              .describe(`The ${USAGE_LINES} that cost the most. While no cost is known, those with the most tokens`),
            others: z.strictObject({ tasks: Count, ...UsageTotals.shape }).describe("All other ones together. Answers of the assistant are always here, because a conversation belongs to one member"),
          })
          .describe("Every call counts for exactly one task, so both parts add up to `totals`"),
        bySource: z
          .strictObject({
            sources: z
              .array(
                z.strictObject({
                  kind: z.enum(UsageSourceKind).describe("`repository`: its pull requests. `document`: all its versions. `conclusions`: the conclusions of all Tickets together"),
                  name: Text.nullable().describe("The repository or the document. Null for `conclusions`"),
                  ...UsageTotals.shape,
                  sharedCalls: Count.describe("Calls that it caused together with something else. They are in `shared` and not in the other numbers here. Two sources can both name the same call, so never add these up"),
                }),
              )
              .describe(`What was caused by one source alone: the ${USAGE_LINES} that cost the most`),
            others: z.strictObject({ sources: Count, ...UsageTotals.shape }).describe("All further sources together"),
            shared: UsageTotals.describe("Work with several causes, such as an investigation of Beliefs from two sources. It is not divided, because nothing says which part belongs to which"),
            unattributed: UsageTotals.describe("Work that no source caused, such as periodic exploration and answers of the assistant, or whose cause is not recorded"),
          })
          .describe("Every call counts in exactly one of the four parts, so they add up to `totals`. A source counts for its own reading and for everything that followed from it"),
        excludes: UsageExcludes,
      }),
    }),
  ),
}

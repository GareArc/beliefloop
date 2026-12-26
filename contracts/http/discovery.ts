import { z } from "zod"
import { BeliefKind, BeliefState } from "../cognition/belief"
import { Classification } from "../judgment"
import { hasDuplicates, Id, Text, Timestamp, type ValueOf } from "../primitives"
import { EntityKey, EntityKind, EntityLink } from "./entity"
import { HttpMethod, operation, pageOf, pageQuery, queryNumber } from "./operation"
import { FindingStatus } from "./workspace"

// One search over everything that a member may open, suggestions while somebody types, and what is related to a record.
// See #102. Owner: a read model over the public ports of the other modules. The live `search` stays as it is: keywords in
// four kinds, five hits each and no pages. The texts of `describe` are part of the OpenAPI document.
//
// - Every hit names a stable reference and the operation that opens it. An index can be rebuilt or replaced, and both stay.
// - The search works without the optional index for meaning, the Memory Projection. Then it finds by words only, and
//   `coverage` says so. The shape of the answer is the same.
// - No hit does not prove that there is nothing, also with a complete coverage. The words can be others.
// - `q` can also be an ID, as it stands in a reference or in a key. Then that record comes first.
// - Only published records are searched. A question that waits for its review is in no result, no count and no suggestion.

const Count = z.int().nonnegative()

export const SearchMethod = { Words: "words", Meaning: "meaning" } as const
export type SearchMethod = ValueOf<typeof SearchMethod>
export const CoverageState = { Complete: "complete", Degraded: "degraded", NotSearched: "not_searched" } as const
export type CoverageState = ValueOf<typeof CoverageState>
export const CoverageReason = {
  NotAsked: "not_asked",
  FilterExcludes: "filter_excludes",
  MeaningUnavailable: "meaning_unavailable",
  IndexBehind: "index_behind",
  Unavailable: "unavailable",
} as const
export type CoverageReason = ValueOf<typeof CoverageReason>

export const KindCoverage = z
  .strictObject({
    kind: z.enum(EntityKind),
    state: z.enum(CoverageState).describe("`complete`: every record of the kind was searched in each way that there is for it. `degraded`: it was searched, and a hit can be missing. `not_searched`: it was not"),
    methods: z.array(z.enum(SearchMethod)).describe("How it was searched. `words` finds the words themselves, and `meaning` also finds what says the same in other words. Only Beliefs have an index for `meaning`, and it adds at most the ten nearest ones, which come after every hit by words. `words` searches the title and: the reason of a Ticket, the subject, aspect and scope of a Belief, the version and the text of a capture, the newest version of a document, the claims, reasons and published questions of a judgment, the description of a Topic, the title and address of a member"),
    reason: z.enum(CoverageReason).nullable().describe(
      "Why it is not complete, or null. `not_asked`: `kinds` leaves it out. `filter_excludes`: a filter only lets other kinds through. `meaning_unavailable`: the index for meaning is out of reach or not part of this server. `index_behind`: the index has not read the last records yet. `unavailable`: the records could not be read",
    ),
  })
  .refine(({ state, reason }) => (state === CoverageState.Complete) === (reason === null), { path: ["reason"], error: "must be there exactly when the coverage is not complete" })
  .refine(({ state, methods }) => (state === CoverageState.NotSearched) === (methods.length === 0), { path: ["methods"], error: "must be empty exactly when nothing was searched" })
export type KindCoverage = z.infer<typeof KindCoverage>
export const SearchCoverage = z
  .array(KindCoverage)
  .length(Object.keys(EntityKind).length)
  .refine(kinds => !hasDuplicates(kinds, ({ kind }) => kind), "must name every kind once")
  .describe("Every kind once, also those that were not searched. Even if all are complete, no hit proves no absence")
export type SearchCoverage = z.infer<typeof SearchCoverage>

export const DiscoveryHit = z.strictObject({
  entity: EntityLink,
  excerpt: Text.nullable().describe("A part of the recorded text that shows why it was found, as it stands there, or its ID if `q` names that. Null if the title shows it, and for a hit by `meaning`"),
  matched: z.enum(["words", "meaning", "filter"]).describe("`filter`: nothing was searched for, and the filters let it through"),
  at: Timestamp.nullable().describe("When it was published, recorded, captured or added. Null for a Topic and a member"),
  status: z.enum(["open", "resolved", "active", "retired"]).nullable().describe("Of a Ticket or a Belief. A retired Belief is found too, and this marks it. Null for every other kind"),
})
export type DiscoveryHit = z.infer<typeof DiscoveryHit>

export const DiscoverySort = { Relevance: "relevance", Newest: "newest", Oldest: "oldest", Title: "title" } as const
export type DiscoverySort = ValueOf<typeof DiscoverySort>

const KINDS = Object.values(EntityKind)
const isKindList = (text: string) => {
  const kinds = text.split(",")
  return kinds.every(kind => (KINDS as string[]).includes(kind)) && !hasDuplicates(kinds, kind => kind)
}
const kinds = z.string().refine(isKindList, `must be some of ${KINDS.join(", ")}, each once and separated by commas`).describe(`Some of ${KINDS.map(kind => `\`${kind}\``).join(", ")}, separated by commas. All of them if it is left out`)

export const RelationType = {
  Cites: "cites",
  CitedBy: "cited_by",
  Replaces: "replaces",
  ReplacedBy: "replaced_by",
  AskedBy: "asked_by",
  AnsweredWith: "answered_with",
  VersionOf: "version_of",
  HasTopic: "has_topic",
  SameTopic: "same_topic",
  TakesPart: "takes_part",
} as const
export type RelationType = ValueOf<typeof RelationType>

export const RelatedEntities = z.strictObject({
  entity: EntityLink.describe("What was asked for"),
  groups: z
    .array(
      z.strictObject({
        relation: z.enum(RelationType).describe(
          [
            "Read it from the record that was asked for.",
            "`cites` and `cited_by`: direct evidence of a Belief, a Ticket or a judgment. A document is cited where any version of it is. The questions of a judgment are in `getJudgment`. The whole way is in the graph of the Belief explorer.",
            "`replaces` and `replaced_by`: Beliefs.",
            "`asked_by`: the judgment behind a Ticket. `answered_with`: the Beliefs that its resolution led to.",
            "`version_of`: the document that a capture is a version of.",
            "`has_topic`: the active Topics of a Ticket. `same_topic`: the Tickets of a Topic, or other ones that share a Topic.",
            "`takes_part`: who commented on, was mentioned in or resolved a Ticket, or the Tickets of a member.",
          ].join(" "),
        ),
        entities: z.array(EntityLink).min(1).describe("The newest first"),
        total: Count.describe("How many there are. `entities` holds the first `limit`"),
      }),
    )
    .describe("Only relations that a record shows, and only those that there are. Nothing is guessed from similar words"),
})
export type RelatedEntities = z.infer<typeof RelatedEntities>

export const DISCOVERY_OPERATIONS = {
  discover: operation({
    method: HttpMethod.Get,
    path: "/api/discovery",
    summary:
      "One list over Tickets, Beliefs, captures, documents, judgments, Topics and members. Every filter narrows it, and a filter that a kind does not know leaves the whole kind out. Without `q` it lists what the filters let through. Hits of the same rank are in the order of their key, so pages are stable",
    query: {
      q: Text.max(200).optional(),
      kinds: kinds.optional(),
      topic: Id.optional().describe("Tickets of this active Topic, and the Beliefs that they adopted"),
      status: z.enum(FindingStatus).optional().describe("Of Tickets"),
      classification: z.enum(Classification).optional().describe("Of Tickets"),
      state: z.enum(BeliefState).optional().describe("Of Beliefs"),
      beliefKind: z.enum(BeliefKind).optional().describe("Of Beliefs"),
      participant: Id.optional().describe("Tickets in which this member commented, was mentioned or resolved"),
      from: Timestamp.optional().describe("What has a time at or after it"),
      to: Timestamp.optional().describe("What has a time before it"),
      sort: z.enum(DiscoverySort).default(DiscoverySort.Relevance).describe("`relevance`: the record whose ID is `q`, then those with every word in the title, then those with a word elsewhere in the text, then those near in meaning, and the newest first among equals. It is `newest` if there is no `q`. What has no time comes last"),
      ...pageQuery,
    },
    response: z.strictObject({
      ...pageOf(DiscoveryHit).shape,
      counts: z.record(z.enum(EntityKind), Count.nullable()).describe("How many hits each kind has, whatever `kinds` asks for, so also of a kind that `coverage` calls `not_asked`. Null if the kind could not be searched. That is not 0. `total` counts the kinds that were asked for"),
      coverage: SearchCoverage,
    }),
  }),
  suggest: operation({
    method: HttpMethod.Get,
    path: "/api/discovery/suggestions",
    summary: "The best few records whose title has a word that begins like the last one of `q`, for a field while somebody types. It searches titles by words only, and it leaves retired Beliefs out, because a suggestion cannot mark them. Cancel the request before the last one",
    query: { q: Text.max(200), kinds: kinds.optional(), limit: queryNumber(z.int().min(1).max(20)).default(8) },
    response: z.strictObject({ q: Text.describe("What the answer belongs to, for a client that receives answers out of order"), suggestions: z.array(EntityLink) }),
  }),
  listRelated: operation({
    method: HttpMethod.Get,
    path: "/api/discovery/related/:key",
    summary: "What the records connect directly with one record, by relation. `key` is that of its reference",
    params: { key: EntityKey },
    query: { limit: queryNumber(z.int().min(1).max(50)).default(10).describe("For each relation") },
    response: RelatedEntities,
  }),
}

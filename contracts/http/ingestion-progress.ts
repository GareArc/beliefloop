import { z } from "zod"
import { Text, Timestamp, type ValueOf } from "../primitives"
import { BackfillState, RepositoryStatus } from "./intake"
import { HttpMethod, operation } from "./operation"

// How far the reading of what was handed in is, for a screen that shows the progress of an import. Owner: M2. It follows from
// the records of every pull request and document version, stores nothing, and survives a closed page and a restart as they do.
// The texts of `describe` are part of the OpenAPI document.

const Count = z.int().nonnegative()

export const IngestionCounts = z
  .strictObject({
    accepted: Count.describe("Everything that was found or handed in so far. It is always the sum of the nine next ones. Accepted is not read"),
    queued: Count.describe("Waits for its turn"),
    retrying: Count.describe("Failed at least once and is tried again by itself"),
    awaitingModel: Count.describe("Waits until the model is configured or corrected"),
    awaitingAuthorization: Count.describe("Waits until an Admin allows paid model calls. See `paidCalls`"),
    held: Count.describe("Waits because its repository is disabled, or rests until GitHub answers again"),
    processing: Count.describe("Is being read now"),
    admitted: Count.describe("Read, with Beliefs"),
    empty: Count.describe("Read to its end, and it holds no Belief. That is no failure"),
    failed: Count.describe("Failed for good. Nothing happens before a person retries it"),
    retryable: Count.describe("How many of the failed ones a person can retry now, each on its own. Not those that a disabled or archived repository holds, and not a document version that a later one replaced"),
    beliefs: Count.describe("How many Beliefs came from it, whatever became of them since"),
  })
  .describe("There is no percentage on purpose: `accepted` can still grow")
export type IngestionCounts = z.infer<typeof IngestionCounts>

// - allowed: a model call can start.
// - paused: an Admin paused them.
// - awaiting_start: the first model was set up, and no Admin has started them since.
export const PaidCallState = { Allowed: "allowed", Paused: "paused", AwaitingStart: "awaiting_start" } as const
export type PaidCallState = ValueOf<typeof PaidCallState>

export const RepositoryProgress = z.strictObject({
  repository: Text,
  status: RepositoryStatus,
  continuousSync: z.boolean(),
  lastSyncedAt: Timestamp.nullable(),
  counts: IngestionCounts.describe("Every pull request of it, whatever found it"),
  backfill: z
    .strictObject({
      since: Timestamp.nullable(),
      until: Timestamp.nullable(),
      startedAt: Timestamp,
      finishedAt: Timestamp.nullable(),
      state: z.enum(BackfillState),
      isTotalKnown: z.boolean().describe("Whether GitHub was read to the end of the period. Before that, `counts.accepted` is what was found so far and no total"),
      counts: IngestionCounts.describe("Only the pull requests that were merged in the period"),
    })
    .nullable()
    .describe("The last import of a period that a person asked for. Null if there was none"),
})
export type RepositoryProgress = z.infer<typeof RepositoryProgress>

export const IngestionProgress = z.strictObject({
  at: Timestamp,
  paidCalls: z.enum(PaidCallState).describe("`allowed`, `paused` by an Admin, or `awaiting_start` because nobody started them since the first model was set up. `resumePaidCalls` starts them"),
  isModelReady: z.boolean().describe("Whether the model that reads sources is configured and was not refused"),
  total: IngestionCounts.describe("Of the whole workspace: `documents` and every repository in the list"),
  documents: IngestionCounts.describe("One for each version of a document"),
  repositories: z.array(RepositoryProgress).describe("By name. Archived ones are left out, here and in `total`"),
})
export type IngestionProgress = z.infer<typeof IngestionProgress>

export const INGESTION_PROGRESS_OPERATIONS = {
  getIngestionProgress: operation({
    method: HttpMethod.Get,
    path: "/api/integrations/progress",
    summary: "How far everything that was handed in is read: the workspace, each repository, and the last import of each. It reads records only. Which items they are say `listPullRequests` and `listDocuments`",
    response: IngestionProgress,
  }),
}

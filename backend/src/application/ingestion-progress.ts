import { type Handlers, type INGESTION_PROGRESS_OPERATIONS, type IngestionCounts, PaidCallState } from "@beliefloop/contracts/http"
import type { Sources } from "../modules/sources"
import { backfillOf, createMoment, type Moment, type MomentPorts, repositoryStatus } from "./intake-state"

// What is recorded about some pull requests or versions. The first seven are a partition of `accepted`. `waiting` could go on,
// and `retrying` are those among them that failed before.
export type IngestionFacts = Record<"accepted" | "waiting" | "held" | "processing" | "admitted" | "empty" | "failed" | "retrying" | "retryable" | "beliefs", number>
export type IngestionRecord = {
  // Null for the versions of the documents.
  repository: string | null
  // Merged in the period of the last backfill of the repository.
  inBackfill: boolean
  facts: IngestionFacts
}
export type IngestionRecords = {
  // Without what belongs to an archived repository. A repository without a pull request has no entry.
  progress(now: Date): Promise<IngestionRecord[]>
}

const NOTHING: IngestionFacts = { accepted: 0, waiting: 0, held: 0, processing: 0, admitted: 0, empty: 0, failed: 0, retrying: 0, retryable: 0, beliefs: 0 }
const NAMES = Object.keys(NOTHING) as (keyof IngestionFacts)[]
const sum = (all: IngestionFacts[]) => Object.fromEntries(NAMES.map(name => [name, all.reduce((total, facts) => total + facts[name], 0)])) as IngestionFacts

// Everything that waits waits for the same thing, because a pause and the model stop all of it.
function countsOf({ waiting, retrying, ...facts }: IngestionFacts, { paidCalls, isModelReady }: Moment): IngestionCounts {
  const none = { queued: 0, retrying: 0, awaitingModel: 0, awaitingAuthorization: 0 }
  if (paidCalls !== PaidCallState.Allowed) return { ...facts, ...none, awaitingAuthorization: waiting }
  if (!isModelReady) return { ...facts, ...none, awaitingModel: waiting }
  return { ...facts, ...none, queued: waiting - retrying, retrying }
}

export type IngestionProgressPorts = MomentPorts & { sources: Pick<Sources, "isHalted" | "repositories">; records: IngestionRecords }

// How far the reading of what was handed in is. It follows from the records of every item, so it outlasts a closed page and a
// restart, and nothing about an import is stored a second time.
export function createIngestionProgressHandlers({ sources, records, hasModelKey, paidCalls, now }: IngestionProgressPorts): Handlers<typeof INGESTION_PROGRESS_OPERATIONS> {
  const present = createMoment({ sources, hasModelKey, paidCalls, now })
  return {
    async getIngestionProgress() {
      const [moment, repositories, found] = await Promise.all([present(), sources.repositories(), records.progress(now())])
      const shown = repositories.filter(({ archivedAt }) => archivedAt === null)
      const names = new Set(shown.map(({ repository }) => repository))
      // The two are read one after the other, so an archived one can still be in the counts.
      const own = found.filter(({ repository }) => repository === null || names.has(repository))
      const count = (matches: (record: IngestionRecord) => boolean) => countsOf(sum(own.filter(matches).map(({ facts }) => facts)), moment)
      return {
        at: moment.now,
        paidCalls: moment.paidCalls,
        isModelReady: moment.isModelReady,
        total: count(() => true),
        documents: count(({ repository }) => repository === null),
        repositories: shown.map(repository => {
          const { repository: name, continuousSync, lastSyncedAt } = repository
          const backfill = backfillOf(repository)
          return {
            repository: name,
            status: repositoryStatus(repository, moment),
            continuousSync,
            lastSyncedAt,
            counts: count(record => record.repository === name),
            backfill: backfill && {
              since: backfill.since,
              until: backfill.until,
              startedAt: backfill.startedAt,
              finishedAt: backfill.finishedAt,
              state: backfill.state,
              isTotalKnown: backfill.finishedAt !== null,
              counts: count(record => record.repository === name && record.inBackfill),
            },
          }
        }),
      }
    },
  }
}

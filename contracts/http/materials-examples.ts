import type { Examples, NamedExamples } from "./examples"
import type { INGESTION_PROGRESS_OPERATIONS, IngestionCounts, IngestionProgress } from "./ingestion-progress"
import type { IntakeFixture } from "./intake-examples"
import type { Material, MATERIAL_OPERATIONS } from "./materials"

type Names = keyof typeof MATERIAL_OPERATIONS | keyof typeof INGESTION_PROGRESS_OPERATIONS
type Story = { at(minute: number): string; fixture: Pick<IntakeFixture, "repositories" | "pullRequests" | "versions"> }
type Item = Pick<IntakeFixture["pullRequests"][number], "status" | "processing" | "beliefCount" | "allowedActions">

const DIFF = "diff --git a/src/helper.ts b/src/helper.ts\n--- a/src/helper.ts\n+++ b/src/helper.ts\n@@ -1 +1 @@\n-export const oldName = () => 1\n+export const newName = () => 1\n"

// How far the items of a list are. The fixture server counts its records with it too.
export function countItems(items: Item[]): IngestionCounts {
  const count = (matches: (item: Item) => boolean) => items.filter(matches).length
  const because = (...reasons: string[]) => count(({ status }) => reasons.includes(status.reason))
  return {
    accepted: items.length,
    queued: because("queued"),
    retrying: because("retry_scheduled"),
    awaitingModel: because("model_unconfigured"),
    awaitingAuthorization: because("paid_calls_paused", "awaiting_start"),
    held: because("disabled", "access_refused", "rate_limited"),
    processing: because("processing"),
    admitted: because("admitted"),
    empty: because("empty"),
    failed: because("failed"),
    retryable: count(({ status, processing }) => status.reason === "failed" && processing.canRetry),
    beliefs: items.reduce((sum, { beliefCount }) => sum + beliefCount, 0),
  }
}

export function progressOf(at: string, { repositories, pullRequests, versions }: Story["fixture"]): IngestionProgress {
  const shown = repositories.filter(({ archivedAt }) => archivedAt === null)
  const of = (name: string) => pullRequests.filter(({ repository }) => repository === name)
  const documents = versions.map(({ version }) => version)
  return {
    at,
    paidCalls: "allowed",
    isModelReady: true,
    total: countItems([...documents, ...shown.flatMap(({ repository }) => of(repository))]),
    documents: countItems(documents),
    repositories: shown.map(({ repository, status, continuousSync, lastSyncedAt, backfill }) => ({
      repository,
      status,
      continuousSync,
      lastSyncedAt,
      counts: countItems(of(repository)),
      backfill: backfill && {
        since: backfill.since,
        until: backfill.until,
        startedAt: backfill.startedAt,
        finishedAt: backfill.finishedAt,
        state: backfill.state,
        isTotalKnown: backfill.finishedAt !== null,
        counts: countItems(of(repository).filter(({ mergedAt }) => (backfill.since === null || mergedAt >= backfill.since) && mergedAt <= (backfill.until ?? backfill.startedAt))),
      },
    })),
  }
}

export function materialExamples({ at, fixture }: Story) {
  const pullRequest = fixture.pullRequests.find(({ number }) => number === 57)!
  const read: Material = {
    type: "pull_request",
    reference: "pull-request/acme/toolkit/57@9f1c2d3",
    title: pullRequest.title,
    origin: { location: "acme/toolkit/pull/57", url: pullRequest.url, version: pullRequest.headRevision },
    isTakenIn: false,
    sourceId: null,
    text: DIFF,
    contentHash: `sha256:${"7".repeat(64)}`,
    lines: 6,
    bytes: DIFF.length,
    shownLines: 6,
    isComplete: true,
    locators: "lines",
    coverage: "The whole diff of the pull request, merged into main: 1 changed file. Merged does not mean deployed.",
    limitations: [],
    readAt: at(41),
    pullRequest: { repository: "acme/toolkit", number: 57, state: "merged", isDraft: false, baseBranch: "main", headRevision: pullRequest.headRevision, mergedAt: pullRequest.mergedAt, changedFiles: 1, importRefusal: null, record: null },
  }
  const text = "# Notes\n\nAsk about the retention of uploads.\n"
  const upload: Material = {
    ...read,
    type: "upload",
    reference: `upload/sha256:${"8".repeat(64)}`,
    title: "notes.md",
    origin: { location: "notes.md", url: null, version: null },
    text,
    contentHash: `sha256:${"8".repeat(64)}`,
    lines: 3,
    bytes: text.length,
    shownLines: 3,
    coverage: "The whole text of the document.",
    pullRequest: null,
  }
  const stored = fixture.versions.find(({ admitted }) => admitted.sources.length > 0)!
  const document: Material = {
    ...upload,
    type: "document",
    reference: `document/${stored.version.document}/${stored.version.version}`,
    title: stored.version.document,
    origin: { location: stored.version.document, url: null, version: String(stored.version.version) },
    isTakenIn: true,
    sourceId: stored.admitted.sources[0]!.source_id,
    text: stored.text,
    contentHash: stored.version.contentHash,
    lines: stored.version.lines,
    bytes: stored.version.bytes,
    shownLines: stored.version.lines,
    coverage: stored.version.coverage,
  }
  const open: Material = {
    ...read,
    coverage: "The whole diff of the pull request into main, which is not merged: 1 changed file.",
    limitations: ["It is not merged, so its content can still change."],
    pullRequest: { ...read.pullRequest!, state: "open", mergedAt: null, importRefusal: "This pull request is not merged. Only what was merged into main can be taken in" },
  }
  const progress = progressOf(at(41), fixture)
  // Everything that would wait for its turn waits for the start of paid calls instead.
  const held = ({ queued, retrying, ...counts }: IngestionCounts): IngestionCounts => ({ ...counts, queued: 0, retrying: 0, awaitingAuthorization: counts.awaitingAuthorization + queued + retrying })
  const nothing = countItems([])

  const examples: Pick<Examples, Names> = {
    readMaterial: { body: { type: "document", document: stored.version.document, version: stored.version.version }, response: document },
    getIngestionProgress: { response: progress },
  }
  const named: Pick<NamedExamples, Names> = {
    readMaterial: {
      responses: {
        pullRequest: { summary: "One that is not known here, as an Admin sees it before importing it", value: read },
        known: { summary: "It is known here, and `record` says how far it is", value: { ...read, pullRequest: { ...read.pullRequest!, record: pullRequest } } },
        open: { summary: "One that is not merged can be read and not taken in", value: open },
        upload: { summary: "An uploaded text. It is not kept", value: upload },
      },
      failures: {
        invalid_input: { noAddress: "This is no address of a pull request. It looks like https://github.com/<owner>/<name>/pull/<number>" },
        not_found: { unknown: "GitHub does not know pull request 57 of this repository, or the token may not see it" },
        unsupported: { otherFormat: "Only these files can be read: .md, .markdown, .txt" },
        unavailable: { rateLimited: `The rate limit of GitHub is used up until ${at(50)}`, noAnswer: "GitHub did not answer in time", keepsChanging: "The pull request changed whenever it was read. Read it again" },
      },
    },
    getIngestionProgress: {
      responses: {
        nothing: { summary: "Nothing was handed in", value: { ...progress, total: nothing, documents: nothing, repositories: [] } },
        awaitingStart: {
          summary: "The first model was set up, and nobody has started paid model calls yet",
          value: { ...progress, paidCalls: "awaiting_start", total: held(progress.total), documents: held(progress.documents), repositories: progress.repositories.map(({ counts, backfill, ...rest }) => ({ ...rest, counts: held(counts), backfill: backfill && { ...backfill, counts: held(backfill.counts) } })) },
        },
      },
    },
  }
  return { examples, named, material: { read, upload } }
}

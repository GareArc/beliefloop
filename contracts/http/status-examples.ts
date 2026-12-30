import type { Examples } from "./examples"
import type { STATUS_OPERATIONS } from "./status"

const ready = { state: "idle" as const, reason: "ready" as const, action: null }
const none = { waiting: 0, retrying: 0, held: 0, running: 0, admitted: 0, empty: 0, failed: 0 }

// Two minutes after the merge was found: the document and the pull request are read, and an investigation runs.
export const STATUS_EXAMPLES: Pick<Examples, keyof typeof STATUS_OPERATIONS> = {
  getStatus: {
    response: {
      pollSeconds: 3,
      database: { core: ready, memory: ready },
      model: {
        state: "idle",
        reason: "last_call_succeeded",
        action: null,
        isConfigured: true,
        providersWithoutKey: [],
        pauseKind: null,
        lastCall: { at: "2026-12-20T09:13:10.000Z", succeeded: true, failureCode: null },
      },
      backgroundWork: { state: "running", reason: "switched_on", action: null, mode: "full" },
      github: {
        state: "idle",
        reason: "nothing_left",
        action: null,
        until: null,
        lastActivityAt: "2026-12-20T09:12:00.000Z",
        hasToken: false,
        repositories: { total: 1, enabled: 1, connected: 1, refused: 0, paused: 0, syncing: 0 },
      },
      documents: { state: "idle", reason: "nothing_left", action: null, until: null, lastActivityAt: "2026-12-20T09:01:00.000Z", counts: { ...none, admitted: 1 } },
      pullRequests: {
        state: "degraded",
        reason: "some_failed",
        action: { code: "retry_pull_requests", by: "admin", operation: "retryPullRequest" },
        until: null,
        lastActivityAt: "2026-12-20T09:12:30.000Z",
        counts: { ...none, admitted: 1, failed: 1 },
      },
      conclusions: { state: "idle", reason: "nothing_added", action: null, until: null, lastActivityAt: null, counts: none },
      beliefs: { active: 3, retired: 1, lastActivityAt: "2026-12-20T09:12:30.000Z" },
      investigation: {
        state: "running",
        reason: "working",
        action: null,
        until: null,
        isConfigured: true,
        lastFinishedAt: "2026-12-20T09:05:00.000Z",
        counts: { waitingBeliefs: 0, waiting: 0, retrying: 0, running: 1, completed: 1, failed: 0 },
      },
      review: { state: "unknown", reason: "withheld", action: null, lastPublishedAt: null },
    },
  },
}

import type { Examples, NamedExamples } from "./examples"
import { GITHUB_ANSWER_MEANINGS, type GITHUB_DIAGNOSTICS_OPERATIONS, type GitHubAnswerReason, type SyncAttempt, type VisibleRepositoryView } from "./github-diagnostics"

type Names = keyof typeof GITHUB_DIAGNOSTICS_OPERATIONS

const at = (minute: number) => `2026-12-20T09:${String(minute).padStart(2, "0")}:00.000Z`
const said = (reason: GitHubAnswerReason, retryAt: string | null = null) => ({ askedAt: at(41), reason, meaning: GITHUB_ANSWER_MEANINGS[reason], retryAt })
const credential = { isSet: true, isReadable: true }
const missing = { isSet: false, isReadable: true }

const visible = (name: string, rest: Partial<VisibleRepositoryView> = {}): VisibleRepositoryView => ({
  repository: `acme/${name}`,
  url: `https://github.com/acme/${name}`,
  defaultBranch: "main",
  visibility: "private",
  isArchivedOnGitHub: false,
  subscription: null,
  ...rest,
})
// In the order of GitHub, by name.
export const VISIBLE_REPOSITORIES = [
  visible("design", { visibility: "public" }),
  visible("gateway", { subscription: { enabled: true, continuousSync: true, archivedAt: null } }),
  visible("legacy", { subscription: { enabled: false, continuousSync: true, archivedAt: at(20) } }),
  visible("reports", { defaultBranch: "master" }),
]
const connection = { ...said("available"), credential, account: { login: "acme-reader", kind: "user" as const, url: "https://github.com/acme-reader" }, reach: "public_and_private" as const }
const discovered = { ...said("available"), reach: "public_and_private" as const, items: VISIBLE_REPOSITORIES, page: 1, limit: 50, hasNext: false }
const undiscovered = (reason: GitHubAnswerReason, retryAt?: string) => ({ ...said(reason, retryAt), reach: null, items: [], page: 1, limit: 50, hasNext: false })
const inspected = { ...said("available"), repository: "acme/gateway", collectedBranch: "main", subscription: { enabled: true, continuousSync: true, archivedAt: null }, remote: { defaultBranch: "main", visibility: "private" as const, isArchivedOnGitHub: false }, collectsDefaultBranch: true }

const attempt = (id: number, from: number, rest: Partial<SyncAttempt> = {}): SyncAttempt => ({ id, kind: "sync", outcome: "completed", startedAt: at(from), endedAt: at(from), durationMs: 0, found: 0, failure: null, pullRequests: [], ...rest })
const pageOf = (items: SyncAttempt[]) => ({ items, total: items.length, limit: 50, offset: 0 })
export const SYNCS = [
  attempt(13, 28),
  attempt(12, 10, { found: 1, pullRequests: [{ number: 412, taskId: "pull-request/acme/gateway/412" }] }),
  attempt(11, 5, { outcome: "failed", failure: { code: "unavailable", message: "GitHub could not be reached or did not answer in time", retryable: true } }),
]

const path = { owner: "acme", name: "gateway" }
export const GITHUB_DIAGNOSTICS_EXAMPLES: Pick<Examples, Names> = {
  getGitHubConnection: { response: connection },
  discoverRepositories: { query: {}, response: discovered },
  inspectRepository: { params: path, response: inspected },
  listRepositorySyncs: { params: path, query: {}, response: pageOf(SYNCS) },
}
export const GITHUB_DIAGNOSTICS_NAMED: Pick<NamedExamples, Names> = {
  getGitHubConnection: {
    responses: {
      noCredential: { summary: "No token is stored. Public repositories still work", value: { ...said("credential_missing"), credential: missing, account: null, reach: null } },
      refused: { summary: "GitHub does not accept the token", value: { ...said("credential_refused"), credential, account: null, reach: null } },
    },
  },
  discoverRepositories: {
    responses: {
      publicOnly: { summary: "A classic token without the scope for private repositories", value: { ...discovered, reach: "public_only", items: VISIBLE_REPOSITORIES.filter(({ visibility }) => visibility === "public") } },
      noCredential: { summary: "No token is stored", value: undiscovered("credential_missing") },
      insufficientPermission: { summary: "The token may not list repositories", value: undiscovered("insufficient_permission") },
      rateLimited: { summary: "GitHub limits the rate until a time", value: undiscovered("rate_limited", at(50)) },
      noAnswer: { summary: "GitHub was not reached", value: undiscovered("no_answer") },
    },
  },
  inspectRepository: {
    responses: {
      otherBranch: { summary: "Nothing is collected, because the work is merged into another branch", value: { ...inspected, remote: { ...inspected.remote, defaultBranch: "master" }, collectsDefaultBranch: false } },
      notAdded: { summary: "It was not added, and could be", value: { ...inspected, repository: "acme/design", subscription: null } },
      notFound: { summary: "The repository is gone, or the token may not see it", value: { ...inspected, ...said("not_found"), remote: null, collectsDefaultBranch: null } },
    },
    failures: { conflict: { archived: "This repository is archived. Restore it first." } },
  },
  listRepositorySyncs: {
    responses: {
      never: { summary: "It was not read yet", value: pageOf([]) },
      backfilling: {
        summary: "A backfill runs after the sync before it. An earlier one was cut off",
        value: pageOf([
          attempt(24, 27, { kind: "backfill", outcome: "running", endedAt: null, durationMs: null, found: 3 }),
          attempt(23, 27),
          attempt(22, 20, { kind: "backfill", outcome: "interrupted", endedAt: at(21), durationMs: 60_000, found: 2 }),
        ]),
      },
    },
  },
}

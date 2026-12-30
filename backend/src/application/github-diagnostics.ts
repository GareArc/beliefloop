import { OperationError, OperationErrorCode, type Timestamp } from "@beliefloop/contracts"
import {
  ApiError,
  ApiErrorCode,
  type GITHUB_DIAGNOSTICS_OPERATIONS,
  GITHUB_ANSWER_MEANINGS,
  GitHubAnswerReason,
  type Handlers,
  RepositoryAction,
  type SecretState,
  type SyncAttempt,
  SyncOutcome,
} from "@beliefloop/contracts/http"
import { AccessRefused, AccessStatus, COLLECTED_BRANCH, pullRequestDeliveryId, RateLimited, type Repository, type Sources, type SyncRecord, TokenRefused } from "../modules/sources"
import { shownFailure } from "./failures"
import { repositoryRefusal } from "./intake-state"

export type GitHubDiagnosticsPorts = {
  sources: Pick<Sources, "account" | "visibleRepositories" | "inspect" | "repository" | "repositories" | "syncs">
  tokenState(): Promise<SecretState>
  now(): Date
}

type Answered = { askedAt: Timestamp; reason: GitHubAnswerReason; meaning: string; retryAt: Timestamp | null }

// Why GitHub gave nothing. Null for what is no answer of GitHub.
function reasonOf(error: unknown): GitHubAnswerReason | null {
  if (error instanceof RateLimited) return GitHubAnswerReason.RateLimited
  if (error instanceof TokenRefused) return GitHubAnswerReason.CredentialRefused
  if (error instanceof AccessRefused) return error.status === AccessStatus.NotFound ? GitHubAnswerReason.NotFound : GitHubAnswerReason.InsufficientPermission
  return error instanceof OperationError ? GitHubAnswerReason.NoAnswer : null
}

// Only the newest one of a repository can run.
function outcomeOf({ failure }: SyncRecord, isRunning: boolean): SyncOutcome {
  if (failure === null) return SyncOutcome.Completed
  if (failure.code !== OperationErrorCode.Cancelled) return SyncOutcome.Failed
  return isRunning ? SyncOutcome.Running : SyncOutcome.Interrupted
}

function toAttempt(record: SyncRecord, mayRun: boolean): SyncAttempt {
  const { id, repository, kind, startedAt, endedAt, found, failure, pullRequests } = record
  const outcome = outcomeOf(record, mayRun)
  const isRunning = outcome === SyncOutcome.Running
  return {
    id,
    kind,
    outcome,
    startedAt,
    endedAt: isRunning ? null : endedAt,
    durationMs: isRunning ? null : Math.max(0, Date.parse(endedAt) - Date.parse(startedAt)),
    found,
    failure: outcome === SyncOutcome.Failed ? shownFailure(failure) : null,
    pullRequests: pullRequests.map(number => ({ number, taskId: pullRequestDeliveryId(repository, number) })),
  }
}

// What an Admin can find out about GitHub. It reads the token's state and never the token, and it writes nothing, so what an
// answer says about a repository is not recorded as its access.
export function createGitHubDiagnosticsHandlers({ sources, tokenState, now }: GitHubDiagnosticsPorts): Handlers<typeof GITHUB_DIAGNOSTICS_OPERATIONS> {
  async function ask<T>(question: () => Promise<T>, credential?: SecretState): Promise<{ answered: Answered; found: T | null }> {
    const say = (reason: GitHubAnswerReason, retryAt: Timestamp | null = null) => ({ askedAt: now().toISOString(), reason, meaning: GITHUB_ANSWER_MEANINGS[reason], retryAt })
    // Without a token there is no account, so the question would only cost a call.
    if (credential && !credential.isReadable) return { answered: say(GitHubAnswerReason.CredentialUnreadable), found: null }
    if (credential && !credential.isSet) return { answered: say(GitHubAnswerReason.CredentialMissing), found: null }
    try {
      const found = await question()
      return { answered: say(GitHubAnswerReason.Available), found }
    } catch (error) {
      const reason = reasonOf(error)
      if (reason === null) throw error
      return { answered: say(reason, error instanceof RateLimited ? error.resumeAt.toISOString() : null), found: null }
    }
  }

  const subscriptionOf = (known?: Repository | null) => (known ? { enabled: known.enabled, continuousSync: known.continuousSync, archivedAt: known.archivedAt } : null)

  async function repositoryAt({ owner, name }: { owner: string; name: string }): Promise<Repository> {
    const found = await sources.repository(`${owner}/${name}`)
    if (!found) throw new ApiError(ApiErrorCode.NotFound, "This repository is not configured")
    return found
  }

  return {
    async getGitHubConnection() {
      const credential = await tokenState()
      const { answered, found } = await ask(() => sources.account(), credential)
      return { ...answered, credential, account: found && { login: found.login, kind: found.kind, url: `https://github.com/${found.login}` }, reach: found?.reach ?? null }
    },

    async discoverRepositories({ query: { page, limit } }) {
      const { answered, found } = await ask(() => sources.visibleRepositories({ page, limit }), await tokenState())
      const added = new Map(found ? (await sources.repositories()).map(repository => [repository.repository, repository]) : [])
      const items = (found?.repositories ?? []).map(({ repository, ...remote }) => ({ repository, url: `https://github.com/${repository}`, ...remote, subscription: subscriptionOf(added.get(repository)) }))
      return { ...answered, reach: found?.reach ?? null, items, page, limit, hasNext: found?.hasNext ?? false }
    },

    async inspectRepository({ params }) {
      const repository = `${params.owner}/${params.name}`.toLowerCase()
      const known = await sources.repository(repository)
      const refusal = known && repositoryRefusal(RepositoryAction.CheckAccess, known, { now: now().toISOString() })
      if (refusal) throw new ApiError(ApiErrorCode.Conflict, refusal)
      const { answered, found } = await ask(() => sources.inspect(repository))
      return {
        ...answered,
        repository,
        subscription: subscriptionOf(known),
        collectedBranch: COLLECTED_BRANCH,
        remote: found && { defaultBranch: found.defaultBranch, visibility: found.visibility, isArchivedOnGitHub: found.isArchivedOnGitHub },
        collectsDefaultBranch: found && found.defaultBranch === COLLECTED_BRANCH,
      }
    },

    async listRepositorySyncs({ params, query: { limit, offset } }) {
      const { repository, isCollecting } = await repositoryAt(params)
      const { items, total } = await sources.syncs(repository, { limit, offset })
      return { items: items.map((record, index) => toAttempt(record, isCollecting && offset + index === 0)), total, limit, offset }
    },
  }
}

import { PULL_REQUESTS } from "../evals/development/scenario"
import { AccessRefused, type GitHubReader, type ListedPullRequest, type PullRequestContent, type RemoteRepository } from "../src/modules/sources"

export type FakePullRequest = ListedPullRequest & Pick<PullRequestContent, "changedFiles" | "diff"> & { repository: string; state?: "open" | "closed"; isDraft?: boolean }

// SIMULATED. One merged pull request of the development scenario, as GitHub would hold it.
export function fromScenario(name: keyof typeof PULL_REQUESTS, overrides: Partial<FakePullRequest> = {}): FakePullRequest {
  const { repository, number, title, headRevision, mergedAt, diff } = PULL_REQUESTS[name]
  return { repository, number, title, headRevision, mergedAt, diff, baseBranch: "main", updatedAt: mergedAt, changedFiles: 1, ...overrides }
}

// SIMULATED. Holds pull requests in memory and lists them as the REST API does. `fail` runs before each call and can throw.
export class FakeGitHub implements GitHubReader {
  readonly calls: string[] = []
  fail: (call: string) => void | Promise<void> = () => {}

  constructor(
    readonly pullRequests: FakePullRequest[],
    readonly pageSize = 2,
  ) {}

  checkAccess = (repository: string) => this.call(`access ${repository}`)

  async listPullRequests(repository: string, page: number) {
    await this.call(`list ${page}`)
    const all = this.pullRequests
      .filter(pullRequest => pullRequest.repository === repository)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    const end = page * this.pageSize
    return { pullRequests: all.slice(end - this.pageSize, end), hasNext: end < all.length }
  }

  async describePullRequest(repository: string, number: number) {
    await this.call(`describe ${number}`)
    const { diff: _, ...described } = this.find(repository, number)
    return described
  }
  async readPullRequest(repository: string, number: number) {
    await this.call(`read ${number}`)
    return this.find(repository, number)
  }
  private find(repository: string, number: number): PullRequestContent {
    const found = this.pullRequests.find(pullRequest => pullRequest.repository === repository && pullRequest.number === number)
    if (!found) throw new AccessRefused("not_found")
    const { updatedAt: _, state = "closed", isDraft = false, ...rest } = found
    return { ...rest, isDraft, state: rest.mergedAt === null ? state : "merged" }
  }

  async checkToken(_: string) {
    await this.call("token")
    return { limit: 5_000, remaining: 4_999, resetsAt: "2026-12-20T10:00:00.000Z" }
  }

  // What the simulated token was given access to.
  remotes: RemoteRepository[] = []
  async readAccount() {
    await this.call("account")
    return { login: "simulated", kind: "user" as const, reach: "unknown" as const }
  }
  async listRepositories({ page, limit }: { page: number; limit: number }) {
    await this.call(`repositories ${page}`)
    return { repositories: this.remotes.slice((page - 1) * limit, page * limit), hasNext: page * limit < this.remotes.length, reach: "unknown" as const }
  }
  async readRepository(repository: string) {
    await this.call(`repository ${repository}`)
    return this.remotes.find(remote => remote.repository === repository) ?? { repository, defaultBranch: "main", visibility: "public" as const, isArchivedOnGitHub: false }
  }

  private async call(name: string) {
    this.calls.push(name)
    await this.fail(name)
  }
}

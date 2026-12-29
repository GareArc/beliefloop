import { z } from "zod"
import { OperationError, OperationErrorCode, type Timestamp } from "@beliefloop/contracts"
import { AccessRefused, AccessStatus, type GitHubAccount, type GitHubReader, RateLimited, type RemotePullRequest, type RemoteRepository, TokenReach, TokenRefused } from "../../modules/sources"

const API = "https://api.github.com"
const API_VERSION = "2022-11-28"
const PAGE_SIZE = 100
const CALL_LIMIT_MS = 30_000
// GitHub answers with one for a repository that was renamed or moved.
const MOST_REDIRECTS = 3
// How often the diff of a pull request is read that changes meanwhile.
const MOST_READS = 3
// GitHub asks for at least this if it names no time.
const SHORTEST_PAUSE_MS = 60_000

const Instant = z.iso.datetime({ offset: true }).transform(text => new Date(text).toISOString())
// A title is only shown, so a character that cannot be stored is replaced.
const Title = z.string().transform(text => text.toWellFormed().replaceAll("\u0000", "\uFFFD"))

const PullRequest = z.object({
  number: z.int().positive(),
  title: Title,
  base: z.object({ ref: z.string() }),
  head: z.object({ sha: z.string().min(1) }),
  merged_at: Instant.nullable(),
  updated_at: Instant,
})
const PullRequestDetail = PullRequest.extend({
  base: z.object({ ref: z.string(), sha: z.string().min(1), repo: z.object({ full_name: z.string().regex(/^[\w.-]+\/[\w.-]+$/) }).nullish() }),
  state: z.enum(["open", "closed"]),
  draft: z.boolean().default(false),
  changed_files: z.int().nonnegative(),
})

const UnixTime = z.int().nonnegative().max(253_402_300_799).transform((seconds): Timestamp => new Date(seconds * 1_000).toISOString())
const RateLimit = z.object({ resources: z.object({ core: z.object({ limit: z.int().nonnegative(), remaining: z.int().nonnegative(), reset: UnixTime }) }) })

const RepositoryDetail = z.object({
  full_name: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  default_branch: Title.pipe(z.string().min(1)),
  private: z.boolean(),
  visibility: z.enum(["public", "private", "internal"]).optional().catch(undefined),
  archived: z.boolean().default(false),
})
const Account = z.object({ login: z.string().regex(/^[\w.[\]-]+$/), type: z.string() })
const ACCOUNT_KINDS: Record<string, GitHubAccount["kind"]> = { User: "user", Organization: "organization", Bot: "bot" }

const toRemote = ({ full_name, default_branch, visibility, archived, ...rest }: z.infer<typeof RepositoryDetail>): RemoteRepository => ({
  repository: full_name.toLowerCase(),
  defaultBranch: default_branch,
  visibility: visibility ?? (rest.private ? "private" : "public"),
  isArchivedOnGitHub: archived,
})

// Only a classic token has scopes, and without `repo` it opens nothing private.
function reachOf(headers: Headers): TokenReach {
  const scopes = headers.get("x-oauth-scopes")
  if (scopes === null) return TokenReach.Unknown
  return scopes.split(",").some(scope => scope.trim() === "repo") ? TokenReach.PublicAndPrivate : TokenReach.PublicOnly
}

// One answer about a pull request. Its diff follows from the two revisions.
type Look = { described: RemotePullRequest; baseRevision: string }
const isSameState = (a: Look, b: Look) =>
  a.baseRevision === b.baseRevision && a.described.headRevision === b.described.headRevision && a.described.baseBranch === b.described.baseBranch && a.described.state === b.described.state

const toListed = ({ number, title, base, head, merged_at, updated_at }: z.infer<typeof PullRequest>) => ({
  number,
  title,
  baseBranch: base.ref,
  headRevision: head.sha,
  mergedAt: merged_at,
  updatedAt: updated_at,
})

export type GitHubOptions = {
  // Asked before every request, so that the next one uses a token that changed. Without one, public repositories work
  // with a small rate limit.
  token?: string | (() => Promise<string | undefined>)
  apiUrl?: string
  now?: () => Date
}

// Reads pull requests through the REST API. No error names the token, a request or what GitHub answered.
export function createGitHubReader({ token, apiUrl = API, now = () => new Date() }: GitHubOptions = {}): GitHubReader {
  const present = async () => (typeof token === "function" ? token() : token)

  async function get(path: string, accept: string, signal?: AbortSignal, chosen?: string): Promise<Response> {
    const credential = chosen ?? (await present())
    const headers = { Accept: accept, "X-GitHub-Api-Version": API_VERSION, "User-Agent": "beliefloop", ...(credential && { Authorization: `Bearer ${credential}` }) }
    const limit = AbortSignal.timeout(CALL_LIMIT_MS)
    const ended = signal ? AbortSignal.any([signal, limit]) : limit
    // Followed by hand, because the token must never reach another address than the one that it was stored for.
    let url = new URL(`${apiUrl}${path}`)
    for (let redirects = 0; ; redirects += 1) {
      const response = await readable(signal, () => fetch(url.href, { headers, redirect: "manual", signal: ended }))
      if (response.ok) return response
      const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null
      if (location === null) throw await toError(response)
      await response.body?.cancel()
      const next = URL.canParse(location, url.href) ? new URL(location, url.href) : null
      if (next?.origin !== url.origin || redirects === MOST_REDIRECTS) {
        throw new OperationError(OperationErrorCode.Unavailable, "GitHub pointed to another address, which is not followed")
      }
      url = next
    }
  }

  // The error of `fetch` can hold a header, so it is dropped.
  async function readable<T>(signal: AbortSignal | undefined, read: () => Promise<T>): Promise<T> {
    try {
      return await read()
    } catch {
      signal?.throwIfAborted()
      throw new OperationError(OperationErrorCode.Unavailable, "GitHub could not be reached or did not answer in time")
    }
  }

  async function toError(response: Response): Promise<OperationError> {
    const { status, headers } = response
    const text = await response.text().catch(() => "")
    const isLimited = status === 429 || (status === 403 && (headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after") || /rate limit/i.test(text)))
    if (isLimited) return new RateLimited(resumeAt(headers))
    if (status === 401) return new TokenRefused()
    if (status === 403) return new AccessRefused(AccessStatus.Denied)
    if (status === 404) return new AccessRefused(AccessStatus.NotFound)
    if (status === 406) return new OperationError(OperationErrorCode.UnsupportedCapability, "The diff is larger than GitHub returns")
    const code = status >= 500 ? OperationErrorCode.Unavailable : OperationErrorCode.InvalidInput
    return new OperationError(code, `GitHub answered with status ${status}`)
  }

  function resumeAt(headers: Headers): Date {
    const present = now().getTime()
    const wait = Number(headers.get("retry-after") ?? Number.NaN) * 1_000
    if (wait > 0) return new Date(present + wait)
    const reset = headers.get("x-ratelimit-remaining") === "0" ? Number(headers.get("x-ratelimit-reset") ?? Number.NaN) * 1_000 : Number.NaN
    return new Date(reset > present ? reset : present + SHORTEST_PAUSE_MS)
  }

  async function getJson<T>(path: string, shape: z.ZodType<T>, signal?: AbortSignal, chosen?: string) {
    const response = await get(path, "application/vnd.github+json", signal, chosen)
    const parsed = shape.safeParse(await readable(signal, () => response.json()))
    if (!parsed.success) throw new OperationError(OperationErrorCode.Unavailable, "GitHub answered in an unexpected form")
    // The link itself is not followed. Whoever wants the next page asks for its number.
    return { value: parsed.data, hasNext: /\brel="next"/.test(response.headers.get("link") ?? ""), reach: reachOf(response.headers) }
  }

  const listing = (repository: string, size: number, page: number) =>
    `/repos/${repository}/pulls?state=all&sort=updated&direction=desc&per_page=${size}&page=${page}`

  async function look(repository: string, number: number, signal?: AbortSignal): Promise<Look> {
    const { value } = await getJson(`/repos/${repository}/pulls/${number}`, PullRequestDetail, signal)
    const { updatedAt: _, ...listed } = toListed(value)
    const described: RemotePullRequest = { ...listed, repository: value.base.repo?.full_name.toLowerCase() ?? repository, state: listed.mergedAt === null ? value.state : "merged", isDraft: value.draft, changedFiles: value.changed_files }
    return { described, baseRevision: value.base.sha }
  }

  async function readDiff(repository: string, number: number, signal?: AbortSignal): Promise<string> {
    const response = await get(`/repos/${repository}/pulls/${number}`, "application/vnd.github.diff", signal)
    const bytes = await readable(signal, () => response.arrayBuffer())
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch {
      throw new OperationError(OperationErrorCode.UnsupportedCapability, "The diff holds bytes that are not UTF-8 text")
    }
  }

  return {
    // Reads what collection reads, because a token may see a repository and not its pull requests.
    async checkAccess(repository, signal) {
      await getJson(listing(repository, 1, 1), z.array(z.unknown()), signal)
    },

    // This request does not count towards the rate limit.
    async checkToken(chosen, signal) {
      const { value } = await getJson("/rate_limit", RateLimit, signal, chosen)
      const { limit, remaining, reset } = value.resources.core
      return { limit, remaining, resetsAt: reset }
    },

    async readAccount(signal) {
      const { value, reach } = await getJson("/user", Account, signal)
      return { login: value.login, kind: ACCOUNT_KINDS[value.type] ?? "other", reach }
    },

    async listRepositories({ page, limit }, signal) {
      const { value, hasNext, reach } = await getJson(`/user/repos?sort=full_name&per_page=${limit}&page=${page}`, z.array(RepositoryDetail), signal)
      return { repositories: value.map(toRemote), hasNext, reach }
    },

    async readRepository(repository, signal) {
      return toRemote((await getJson(`/repos/${repository}`, RepositoryDetail, signal)).value)
    },

    async listPullRequests(repository, page, signal) {
      const { value, hasNext } = await getJson(listing(repository, PAGE_SIZE, page), z.array(PullRequest), signal)
      return { pullRequests: value.map(toListed), hasNext }
    },

    describePullRequest: async (repository, number, signal) => (await look(repository, number, signal)).described,

    // GitHub gives the diff in an answer of its own that names no revision. So it is described once more after that, and read
    // again if it changed. A merged one does not change any more.
    async readPullRequest(repository, number, signal) {
      let before = await look(repository, number, signal)
      for (let reads = 1; ; reads += 1) {
        const diff = await readDiff(repository, number, signal)
        if (before.described.state === "merged") return { ...before.described, diff }
        const after = await look(repository, number, signal)
        if (isSameState(before, after)) return { ...after.described, diff }
        if (reads === MOST_READS) throw new OperationError(OperationErrorCode.Unavailable, "The pull request changed whenever it was read. Read it again")
        before = after
      }
    },
  }
}

import { z } from "zod"
import { OperationError, OperationErrorCode, type Timestamp } from "../../../contracts"
import { AccessRefused, AccessStatus, type GitHubReader, RateLimited } from "../../modules/sources"

const API = "https://api.github.com"
const API_VERSION = "2022-11-28"
const PAGE_SIZE = 100
const CALL_LIMIT_MS = 30_000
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
const PullRequestDetail = PullRequest.extend({ changed_files: z.int().nonnegative() })

const UnixTime = z.int().nonnegative().max(253_402_300_799).transform((seconds): Timestamp => new Date(seconds * 1_000).toISOString())
const RateLimit = z.object({ resources: z.object({ core: z.object({ limit: z.int().nonnegative(), remaining: z.int().nonnegative(), reset: UnixTime }) }) })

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
    const response = await readable(signal, () => fetch(`${apiUrl}${path}`, { headers, signal: signal ? AbortSignal.any([signal, limit]) : limit }))
    if (!response.ok) throw await toError(response)
    return response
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
    if (status === 401 || status === 403) return new AccessRefused(AccessStatus.Denied)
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
    return { value: parsed.data, hasNext: /\brel="next"/.test(response.headers.get("link") ?? "") }
  }

  const listing = (repository: string, size: number, page: number) =>
    `/repos/${repository}/pulls?state=all&sort=updated&direction=desc&per_page=${size}&page=${page}`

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

    async listPullRequests(repository, page, signal) {
      const { value, hasNext } = await getJson(listing(repository, PAGE_SIZE, page), z.array(PullRequest), signal)
      return { pullRequests: value.map(toListed), hasNext }
    },

    async readPullRequest(repository, number, signal) {
      const path = `/repos/${repository}/pulls/${number}`
      const { value } = await getJson(path, PullRequestDetail, signal)
      const response = await get(path, "application/vnd.github.diff", signal)
      const bytes = await readable(signal, () => response.arrayBuffer())
      let diff: string
      try {
        diff = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
      } catch {
        throw new OperationError(OperationErrorCode.UnsupportedCapability, "The diff holds bytes that are not UTF-8 text")
      }
      const { baseBranch, headRevision, mergedAt } = toListed(value)
      return { baseBranch, headRevision, mergedAt, changedFiles: value.changed_files, diff }
    },
  }
}

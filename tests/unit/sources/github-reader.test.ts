// The reader is real. GitHub is a SIMULATED local server.
import { afterAll, beforeEach, expect, test } from "bun:test"
import { OperationError, OperationErrorCode } from "../../../contracts"
import { createGitHubReader } from "../../../src/infrastructure/github/reader"
import { AccessRefused, AccessStatus, RateLimited } from "../../../src/modules/sources"

const TOKEN = "ghp_not-a-real-token"
const NOW = new Date("2026-03-04T00:00:00.000Z")
const RAW = {
  number: 41,
  title: "Raise the limit",
  base: { ref: "main" },
  head: { sha: "a41f" },
  merged_at: "2026-03-02T09:00:00Z",
  updated_at: "2026-03-02T09:00:05Z",
  changed_files: 1,
  state: "closed",
}

let answer: (request: Request) => Response
// Copied at once, because Bun empties a request after its response.
let requests: { url: string; headers: Headers }[]
const server = Bun.serve({
  port: 0,
  fetch(request) {
    requests.push({ url: request.url, headers: new Headers(request.headers) })
    return answer(request)
  },
})
afterAll(() => server.stop(true))
beforeEach(() => {
  requests = []
})

const reader = (token?: string) => createGitHubReader({ token, apiUrl: server.url.origin, now: () => NOW })
const failureOf = async (call: Promise<unknown>) => {
  const error = await call.then(() => null, (thrown: unknown) => thrown)
  expect(error).toBeInstanceOf(OperationError)
  expect(JSON.stringify([error, (error as Error).message, String((error as Error).cause)])).not.toContain(TOKEN)
  return error as OperationError
}

test("a listing is read newest update first in any state, with times in one spelling and the page after it", async () => {
  answer = () => Response.json([RAW, { ...RAW, number: 40, merged_at: null }], { headers: { link: '<https://x/?page=3>; rel="next"' } })
  const { pullRequests, hasNext } = await reader(TOKEN).listPullRequests("example/harbor", 2)
  expect(hasNext).toBe(true)
  expect(pullRequests).toEqual([
    { number: 41, title: "Raise the limit", baseBranch: "main", headRevision: "a41f", mergedAt: "2026-03-02T09:00:00.000Z", updatedAt: "2026-03-02T09:00:05.000Z" },
    expect.objectContaining({ number: 40, mergedAt: null }),
  ])
  const { pathname, searchParams } = new URL(requests[0]!.url)
  expect(pathname).toBe("/repos/example/harbor/pulls")
  expect(Object.fromEntries(searchParams)).toEqual({ state: "all", sort: "updated", direction: "desc", per_page: "100", page: "2" })
  expect(requests[0]!.headers.get("authorization")).toBe(`Bearer ${TOKEN}`)
})

test("a pull request is read with its exact diff, and without a token no credential is sent", async () => {
  const diff = "diff --git a/ä b/ä\r\n+x\n"
  answer = ({ headers }) => (headers.get("accept")!.endsWith(".diff") ? new Response(diff) : Response.json(RAW))
  expect(await reader().readPullRequest("example/harbor", 41)).toEqual({
    baseBranch: "main",
    headRevision: "a41f",
    mergedAt: "2026-03-02T09:00:00.000Z",
    changedFiles: 1,
    diff,
  })
  expect(requests.map(({ headers }) => headers.has("authorization"))).toEqual([false, false])
})

test.each([
  ["a primary rate limit", 403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(NOW.getTime() / 1_000 + 600) }, 600],
  ["a secondary rate limit", 429, { "retry-after": "30" }, 30],
  ["a rate limit that names no time", 403, {}, 60],
])("%s names when to go on", async (_, status, headers, seconds) => {
  answer = () => new Response("You have exceeded a secondary rate limit", { status, headers })
  const error = await failureOf(reader(TOKEN).checkAccess("example/harbor"))
  expect(error).toBeInstanceOf(RateLimited)
  expect((error as RateLimited).resumeAt).toEqual(new Date(NOW.getTime() + seconds * 1_000))
})

test.each([
  [401, AccessStatus.Denied],
  [403, AccessStatus.Denied],
  [404, AccessStatus.NotFound],
] as const)("status %i is an answer about access", async (status, access) => {
  answer = () => new Response(`Bad credentials ${TOKEN}`, { status })
  const error = await failureOf(reader(TOKEN).checkAccess("example/harbor"))
  expect(error).toBeInstanceOf(AccessRefused)
  expect((error as AccessRefused).status).toBe(access)
})

test.each([
  ["a diff over the limit of GitHub", () => new Response("", { status: 406 }), OperationErrorCode.UnsupportedCapability],
  ["a diff that is not UTF-8", () => new Response(new Uint8Array([0x2b, 0xff])), OperationErrorCode.UnsupportedCapability],
  ["an outage", () => new Response("", { status: 502 }), OperationErrorCode.Unavailable],
])("%s fails visibly", async (_, diff, code) => {
  answer = ({ headers }) => (headers.get("accept")!.endsWith(".diff") ? diff() : Response.json(RAW))
  expect((await failureOf(reader(TOKEN).readPullRequest("example/harbor", 41))).code).toBe(code)
})

test("an unexpected answer, no answer and a token that cannot be sent never show the token", async () => {
  answer = () => Response.json({ message: "moved" })
  expect((await failureOf(reader(TOKEN).listPullRequests("example/harbor", 1))).code).toBe(OperationErrorCode.Unavailable)
  const unreachable = createGitHubReader({ token: TOKEN, apiUrl: "http://127.0.0.1:1" })
  expect((await failureOf(unreachable.checkAccess("example/harbor"))).code).toBe(OperationErrorCode.Unavailable)
  expect((await failureOf(reader(`${TOKEN}\n`.replace("\n", "\nx")).checkAccess("example/harbor"))).code).toBe(OperationErrorCode.Unavailable)
})

test("an aborted call is cancelled with the reason of the caller", async () => {
  const reason = new OperationError(OperationErrorCode.Cancelled, "Stopping")
  expect(await failureOf(reader().checkAccess("example/harbor", AbortSignal.abort(reason)))).toBe(reason)
})

test("every request uses the token of its moment", async () => {
  answer = () => Response.json([])
  const tokens = [TOKEN, undefined, "ghp_another"]
  const changing = createGitHubReader({ token: async () => tokens.shift(), apiUrl: server.url.origin, now: () => NOW })
  for (let call = 0; call < 3; call++) await changing.checkAccess("example/harbor")
  expect(requests.map(({ headers }) => headers.get("authorization"))).toEqual([`Bearer ${TOKEN}`, null, "Bearer ghp_another"])
})

test("a token is checked by itself, whichever one is in use, and the answer is its rate limit", async () => {
  answer = () => Response.json({ resources: { core: { limit: 5_000, remaining: 4_999, reset: NOW.getTime() / 1_000 + 60, used: 1 } }, rate: {} })
  expect(await reader("ghp_in-use").checkToken(TOKEN)).toEqual({ limit: 5_000, remaining: 4_999, resetsAt: "2026-03-04T00:01:00.000Z" })
  expect(requests.map(({ url, headers }) => [new URL(url).pathname, headers.get("authorization")])).toEqual([["/rate_limit", `Bearer ${TOKEN}`]])
  answer = () => Response.json({ message: `Bad credentials ${TOKEN}` }, { status: 401 })
  expect(await failureOf(reader().checkToken(TOKEN))).toBeInstanceOf(AccessRefused)
  answer = () => Response.json({ resources: { core: { limit: 1, remaining: 1, reset: 1e15 } } })
  expect((await failureOf(reader().checkToken(TOKEN))).code).toBe(OperationErrorCode.Unavailable)
})

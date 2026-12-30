// The reader is real. GitHub is a SIMULATED local server.
import { afterAll, beforeEach, expect, test } from "bun:test"
import { OperationError, OperationErrorCode } from "@beliefloop/contracts"
import { createGitHubReader } from "../../../src/infrastructure/github/reader"
import { AccessRefused, AccessStatus, RateLimited, TokenRefused } from "../../../src/modules/sources"

const TOKEN = "ghp_not-a-real-token"
const NOW = new Date("2026-03-04T00:00:00.000Z")
const RAW = {
  number: 41,
  title: "Raise the limit",
  base: { ref: "main", sha: "b0" },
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
    repository: "example/harbor",
    number: 41,
    title: "Raise the limit",
    state: "merged",
    isDraft: false,
    baseBranch: "main",
    headRevision: "a41f",
    mergedAt: "2026-03-02T09:00:00.000Z",
    changedFiles: 1,
    diff,
  })
  expect(requests.map(({ headers }) => headers.has("authorization"))).toEqual([false, false])
})

// SIMULATED. What GitHub holds changes right after the request that `changes` names, counted from 1. The last entry stays.
function changing(...states: object[]) {
  let current = 0
  answer = ({ headers }) => {
    const { diff, ...raw } = { ...RAW, merged_at: null, state: "open", diff: "", ...states[Math.min(current, states.length - 1)] }
    current += 1
    return headers.get("accept")!.endsWith(".diff") ? new Response(diff) : Response.json(raw)
  }
}
const pushed = (sha: string, more: object = {}) => ({ head: { sha }, diff: `diff --git a/x b/x\n+${sha}\n`, ...more })

test("the diff of a pull request that is not merged belongs to the revision that is named with it", async () => {
  const read = async (...states: object[]) => {
    changing(...states)
    const { headRevision, baseBranch, state, diff } = await reader().readPullRequest("example/harbor", 41)
    return { headRevision, baseBranch, state, diff, requests: requests.splice(0).length }
  }
  const diff = (sha: string) => `diff --git a/x b/x\n+${sha}\n`
  expect(await read(pushed("a1"))).toEqual({ headRevision: "a1", baseBranch: "main", state: "open", diff: diff("a1"), requests: 3 })
  // Pushed before the diff, and between the diff and the look that follows it.
  expect(await read(pushed("a1"), pushed("a2"))).toEqual({ headRevision: "a2", baseBranch: "main", state: "open", diff: diff("a2"), requests: 5 })
  expect(await read(pushed("a1"), pushed("a1"), pushed("a2"))).toMatchObject({ headRevision: "a2", diff: diff("a2"), requests: 5 })
  // The same head on another base shows another diff.
  const retargeted = { base: { ref: "release", sha: "r0" }, diff: diff("since release") }
  expect(await read(pushed("a1"), pushed("a1", retargeted))).toEqual({ headRevision: "a1", baseBranch: "release", state: "open", diff: diff("since release"), requests: 5 })
  const moved = { base: { ref: "main", sha: "b1" }, diff: diff("since b1") }
  expect(await read(pushed("a1"), pushed("a1", moved))).toMatchObject({ headRevision: "a1", diff: diff("since b1"), requests: 5 })
  const merged = { merged_at: RAW.merged_at, state: "closed" }
  expect(await read(pushed("a1"), pushed("a2", merged))).toMatchObject({ headRevision: "a2", state: "merged", diff: diff("a2"), requests: 4 })
})

test("a pull request that changes with every look is given up after three, and can be read later", async () => {
  changing(...Array.from({ length: 20 }, (_, index) => pushed(`a${index}`)))
  expect((await failureOf(reader(TOKEN).readPullRequest("example/harbor", 41))).toFailure()).toMatchObject({ code: "unavailable", retryable: true, message: expect.stringContaining("changed") })
  expect(requests).toHaveLength(7)
})

test("a pull request is described without its diff, in any state and under the present name of its repository", async () => {
  const base = { ref: "release", sha: "r0", repo: { full_name: "Example/New-Harbor" } }
  answer = () => Response.json({ ...RAW, base, merged_at: null, state: "open", draft: true })
  expect(await reader().describePullRequest("example/harbor", 41)).toEqual({ repository: "example/new-harbor", number: 41, title: "Raise the limit", state: "open", isDraft: true, baseBranch: "release", headRevision: "a41f", mergedAt: null, changedFiles: 1 })
  answer = () => Response.json({ ...RAW, merged_at: null })
  expect((await reader().describePullRequest("example/harbor", 41)).state).toBe("closed")
  expect(requests).toHaveLength(2)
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

const REMOTE = { full_name: "Example/Harbor", default_branch: "trunk", private: true, visibility: "internal", archived: true, permissions: { admin: true } }

test("the account, the visible repositories and one of them are read with what the token reaches", async () => {
  const headers = { "x-oauth-scopes": "read:org, repo", link: '<https://x/user/repos?page=4>; rel="next"' }
  answer = ({ url }) => {
    const { pathname } = new URL(url)
    if (pathname === "/user") return Response.json({ login: "harbor-bot[bot]", type: "Bot", email: "private@example.com" }, { headers })
    // Without a visibility, as an older GitHub Enterprise answers.
    return Response.json(pathname === "/user/repos" ? [REMOTE, { full_name: "example/web", default_branch: "main", private: false }] : REMOTE, { headers })
  }
  expect(await reader(TOKEN).readAccount()).toEqual({ login: "harbor-bot[bot]", kind: "bot", reach: "public_and_private" })
  const harbor = { repository: "example/harbor", defaultBranch: "trunk", visibility: "internal", isArchivedOnGitHub: true } as const
  expect(await reader(TOKEN).listRepositories({ page: 3, limit: 2 })).toEqual({
    repositories: [harbor, { repository: "example/web", defaultBranch: "main", visibility: "public", isArchivedOnGitHub: false }],
    hasNext: true,
    reach: "public_and_private",
  })
  expect(Object.fromEntries(new URL(requests[1]!.url).searchParams)).toEqual({ sort: "full_name", per_page: "2", page: "3" })
  expect(await reader().readRepository("example/harbor")).toEqual(harbor)
  expect(requests.at(-1)!.headers.has("authorization")).toBe(false)
})

test.each([
  [{ "x-oauth-scopes": "read:org" }, "public_only"],
  [{ "x-oauth-scopes": "public_repo, repo:status" }, "public_only"],
  [{}, "unknown"],
  // A classic token without scopes. It reads what is public.
  [{ "x-oauth-scopes": "" }, "public_only"],
] as const)("the scopes %j reach %s", async (headers, reach) => {
  answer = () => Response.json({ login: "robin", type: "User" }, { headers })
  expect((await reader(TOKEN).readAccount()).reach).toBe(reach)
})

test("a token that is not accepted is told from one that may not do this", async () => {
  answer = () => Response.json({}, { status: 401 })
  expect(await failureOf(reader(TOKEN).readAccount())).toBeInstanceOf(TokenRefused)
  answer = () => Response.json({}, { status: 403 })
  const denied = await failureOf(reader(TOKEN).readAccount())
  expect(denied).toBeInstanceOf(AccessRefused)
  expect(denied).not.toBeInstanceOf(TokenRefused)
})

test("the token follows a renamed repository on the same address and never reaches another one", async () => {
  const elsewhere: Headers[] = []
  const other = Bun.serve({
    port: 0,
    fetch({ headers }) {
      elsewhere.push(new Headers(headers))
      return Response.json(REMOTE)
    },
  })
  try {
    const redirect = (location: string) => new Response(null, { status: 301, headers: { location } })
    answer = ({ url }) => (new URL(url).pathname === "/repositories/7" ? Response.json(REMOTE) : redirect("/repositories/7"))
    expect((await reader(TOKEN).readRepository("example/old")).repository).toBe("example/harbor")
    expect(requests.map(({ headers }) => headers.get("authorization"))).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`])

    // Another port, another scheme and an address that is none.
    for (const location of [`${other.url.origin}/repositories/7`, `https://${server.url.host}/repositories/7`, "http://", `//${other.url.host}/x`]) {
      answer = () => redirect(location)
      expect(await failureOf(reader(TOKEN).readRepository("example/old"))).toMatchObject({ code: OperationErrorCode.Unavailable })
    }
    // A link to the next page is no address to go to either.
    answer = () => Response.json([REMOTE], { headers: { link: `<${other.url.origin}/user/repos?page=2>; rel="next"` } })
    const github = reader(TOKEN)
    for (const page of [1, 2]) await github.listRepositories({ page, limit: 1 })
    expect(elsewhere).toEqual([])

    requests = []
    answer = () => redirect("/again")
    expect(await failureOf(reader(TOKEN).readRepository("example/old"))).toMatchObject({ code: OperationErrorCode.Unavailable })
    expect(requests).toHaveLength(4)
  } finally {
    await other.stop(true)
  }
})

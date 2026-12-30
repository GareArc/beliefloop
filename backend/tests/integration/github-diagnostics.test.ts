// What an Admin can find out about GitHub (#122), on the composed application, PostgreSQL and the real reader. GitHub is a
// SIMULATED local server, and so are the model and the sign-in.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { GITHUB_ANSWER_MEANINGS, SYNC_HISTORY, type SyncAttempt } from "@beliefloop/contracts/http"
import { DEFAULT_SOURCES_POLICY } from "../../src/modules/sources"
import { ControlledClock } from "../clock"
import { extracted } from "../ingestion-harness"
import { SIMULATED_KEY } from "../simulated-services"
import { startProcess, startVendor } from "./operational-support"
import { createEmptyDatabase } from "./support"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

const KEY = "simulated-settings-key-of-32-characters"
const [FULL, PUBLIC_ONLY, WRONG] = ["ghp_simulated-full-token", "ghp_simulated-public-token", "ghp_simulated-wrong-token"] as const
const SETTINGS = "/api/settings/github"
const REPOSITORIES = "/api/integrations/github/repositories"
const START = Date.parse("2026-12-20T09:00:00.000Z")
const { syncEveryMs, retryDelayMs, leaseMs } = DEFAULT_SOURCES_POLICY
const vendor = startVendor()

type Remote = { full_name: string; default_branch: string; private: boolean; archived: boolean }
const remote = (name: string, rest: Partial<Remote> = {}): Remote => ({ full_name: `Example/${name}`, default_branch: "main", private: false, archived: false, ...rest })
// Its listing has two pull requests on a page. A refusal quotes the token, as a careless service would.
const PAGE = 2
const gitHub = { remotes: [] as Remote[], pulls: {} as Record<string, number[]>, asked: [] as { path: string; page: number; token: string | null }[], answer: null as ((path: string, page: number) => Response | Promise<Response> | null) | null }
const next = (more: boolean): Record<string, string> => (more ? { link: '<https://elsewhere.example/steal?page=2>; rel="next"' } : {})
const server = Bun.serve({
  port: 0,
  async fetch({ url, headers }) {
    const { pathname, searchParams } = new URL(url)
    const token = headers.get("authorization")?.replace("Bearer ", "") ?? null
    const page = Number(searchParams.get("page") ?? 1)
    gitHub.asked.push({ path: pathname, page, token })
    const special = await gitHub.answer?.(pathname, page)
    if (special) return special
    if (token === WRONG) return Response.json({ message: `kestrel: bad credentials ${token}` }, { status: 401 })
    const scopes: Record<string, string> = token === null ? {} : { "x-oauth-scopes": token === FULL ? "repo, read:org" : "public_repo" }
    const visible = gitHub.remotes.filter(each => token === FULL || !each.private)
    if (pathname === "/user") return Response.json({ login: "example-reader", type: "User", email: "kestrel@example.com" }, { headers: scopes })
    if (pathname === "/user/repos") {
      const size = Number(searchParams.get("per_page"))
      return Response.json(visible.slice((page - 1) * size, page * size), { headers: { ...scopes, ...next(page * size < visible.length) } })
    }
    const [, , , name = "", part, number] = pathname.split("/")
    const found = visible.find(({ full_name }) => full_name.toLowerCase() === `example/${name}`)
    if (!found) return Response.json({ message: "kestrel: not found" }, { status: 404 })
    if (!part) return Response.json(found, { headers: scopes })
    if (headers.get("accept")!.endsWith(".diff")) return new Response(`diff --git a/${name}.conf b/${name}.conf\n--- a/${name}.conf\n+++ b/${name}.conf\n@@ -1 +1 @@\n-limit 1\n+limit ${number}\n`)
    const pull = (number: number) => ({ number, title: `Change ${name} ${number}`, state: "closed", base: { ref: "main", sha: "b0" }, head: { sha: `a${number}` }, merged_at: mergedAt(number), updated_at: mergedAt(number), changed_files: 1 })
    if (number) return Response.json(pull(Number(number)))
    const numbers = (gitHub.pulls[name] ?? []).toSorted((a, b) => b - a)
    return Response.json(numbers.slice((page - 1) * PAGE, page * PAGE).map(pull), { headers: next(page * PAGE < numbers.length) })
  },
})
// A higher number was merged later. All of them before the start of the clock, unless a test merges one afterwards.
const mergedAt = (number: number) => new Date(START - 86_400_000 + number * 60_000).toISOString().replace(".000", "")
afterAll(() => Promise.all([vendor.stop(), server.stop(true)]))

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let open: Awaited<ReturnType<typeof startProcess>>[] = []
let logged: unknown[] = []
async function start(token: string | undefined, { settingsKey = KEY, clock = new ControlledClock(START) } = {}) {
  if (token === undefined) delete process.env.GITHUB_TOKEN
  else process.env.GITHUB_TOKEN = token
  const started = await startProcess(database.url, vendor.url, { settingsKey, clock, gitHubUrl: server.url.origin, log: (...entry) => void logged.push(entry) })
  open.push(started)
  const send: typeof started.send = async (...request) => {
    const answer = await started.send(...request)
    logged.push(answer.body)
    return answer
  }
  const get = async (path: string) => {
    const { status, body } = await send("GET", path)
    expect([path, status]).toEqual([path, 200])
    return body
  }
  const post = async (path: string, content: object = {}) => {
    const { status, body } = await send("POST", path, "alex", content)
    expect([path, status, body]).toEqual([path, 200, body])
    return body
  }
  return {
    ...started,
    send,
    get,
    post,
    connection: () => get(`${SETTINGS}/connection`),
    discover: (query = "") => get(`${SETTINGS}/repositories${query}`),
    inspect: (name: string) => get(`${SETTINGS}/repositories/example/${name}`),
    syncs: async (name: string, query = ""): Promise<SyncAttempt[]> => (await get(`${REPOSITORIES}/example/${name}/syncs${query}`)).items,
    add: (name: string) => post(REPOSITORIES, { repository: `example/${name}` }),
    backfill: (name: string) => post(`${REPOSITORIES}/example/${name}/backfill`, { since: "2026-12-01T00:00:00.000Z" }),
    replaceToken: async (expectedVersion: number, value: string) => expect((await send("PATCH", SETTINGS, "alex", { expectedVersion, token: { action: "replace", value } })).status).toBe(200),
    collected: async (name: string) => (await get(`${REPOSITORIES}/example/${name}/pull-requests?limit=100`)).items.map(({ number }: { number: number }) => number).toSorted((a: number, b: number) => a - b),
  }
}
const declared = process.env.GITHUB_TOKEN
afterAll(() => {
  if (declared === undefined) delete process.env.GITHUB_TOKEN
  else process.env.GITHUB_TOKEN = declared
})
beforeEach(async () => {
  Object.assign(vendor, { calls: 0, status: 200, beliefs: [extracted({ kind: "observed", claim: "The limit changed", evidence: [{ lines: "L5", quote: "-limit 1" }] })] })
  Object.assign(gitHub, { remotes: [remote("Design"), remote("Gateway"), remote("Secret", { private: true, default_branch: "trunk" })], pulls: {}, asked: [], answer: null })
  logged = []
  database = await createEmptyDatabase()
})
afterEach(async () => {
  await Promise.all(open.map(({ app }) => app.close()))
  open = []
  await database.drop()
})

const at = (ms: number) => new Date(START + ms).toISOString()
const summary = (items: SyncAttempt[]) => items.map(({ kind, outcome, found }) => [kind, outcome, found])
const reasonOf = ({ reason, meaning, retryAt }: any) => {
  expect(meaning).toBe(GITHUB_ANSWER_MEANINGS[reason as keyof typeof GITHUB_ANSWER_MEANINGS])
  return [reason, retryAt]
}

describe("discovery", () => {
  test("lists what the token sees page by page, marks what was added, and another token applies to the next question", async () => {
    const process = await start(FULL)
    const { connection, discover, add, post, replaceToken } = process
    await add("gateway")
    await add("design")
    await post(`${REPOSITORIES}/example/design/archive`)
    const before = await process.get(`${REPOSITORIES}/example/gateway`)

    expect(await connection()).toEqual({
      askedAt: at(0), reason: "available", meaning: GITHUB_ANSWER_MEANINGS.available, retryAt: null, credential: { isSet: true, isReadable: true },
      account: { login: "example-reader", kind: "user", url: "https://github.com/example-reader" }, reach: "public_and_private",
    })
    const pages = [await discover("?limit=2"), await discover("?limit=2&page=2")]
    expect(pages.map(({ hasNext, page, reach }) => [page, hasNext, reach])).toEqual([[1, true, "public_and_private"], [2, false, "public_and_private"]])
    expect(pages.flatMap(({ items }) => items)).toEqual([
      { repository: "example/design", url: "https://github.com/example/design", defaultBranch: "main", visibility: "public", isArchivedOnGitHub: false, subscription: { enabled: false, continuousSync: true, archivedAt: at(0) } },
      { repository: "example/gateway", url: "https://github.com/example/gateway", defaultBranch: "main", visibility: "public", isArchivedOnGitHub: false, subscription: { enabled: true, continuousSync: true, archivedAt: null } },
      { repository: "example/secret", url: "https://github.com/example/secret", defaultBranch: "trunk", visibility: "private", isArchivedOnGitHub: false, subscription: null },
    ])

    gitHub.asked = []
    await replaceToken(1, PUBLIC_ONLY)
    const publicOnly = await discover()
    expect([publicOnly.reach, publicOnly.items.map(({ repository }: any) => repository)]).toEqual(["public_only", ["example/design", "example/gateway"]])
    expect(gitHub.asked.map(({ token }) => token)).toEqual([PUBLIC_ONLY])
    // To ask is no check of an access and no reading.
    expect(await process.get(`${REPOSITORIES}/example/gateway`)).toEqual(before)
    expect(await process.syncs("gateway")).toEqual([])
    expect(JSON.stringify(logged)).not.toMatch(/ghp_|kestrel|elsewhere/)
  })

  test("says why nothing can be listed, in the words of nobody else", async () => {
    const process = await start(undefined)
    const { connection, discover, replaceToken } = process
    const nothing = { items: [], reach: null, hasNext: false }
    const both = async () => {
      const [account, listed] = [await connection(), await discover()]
      expect([account, listed]).toMatchObject([{ account: null, reach: null }, nothing])
      expect(reasonOf(account)).toEqual(reasonOf(listed))
      return reasonOf(listed)
    }
    expect(await both()).toEqual(["credential_missing", null])
    expect(gitHub.asked).toEqual([])

    await replaceToken(0, WRONG)
    expect(await both()).toEqual(["credential_refused", null])
    await replaceToken(1, FULL)
    const cases: [() => Response, string, string | null][] = [
      [() => Response.json({ message: "kestrel: Resource not accessible by personal access token" }, { status: 403 }), "insufficient_permission", null],
      [() => Response.json({ message: "kestrel" }, { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(START / 1_000 + 600) } }), "rate_limited", at(600_000)],
      [() => new Response("kestrel", { status: 429, headers: { "retry-after": "30" } }), "rate_limited", at(30_000)],
      [() => new Response("kestrel", { status: 502 }), "no_answer", null],
      [() => Response.json({ kestrel: true }), "no_answer", null],
      [() => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/steal" } }), "no_answer", null],
    ]
    for (const [answer, reason, retryAt] of cases) {
      gitHub.answer = answer
      expect(await both()).toEqual([reason, retryAt])
    }
    gitHub.answer = null
    expect((await discover()).items).toHaveLength(3)
    expect(JSON.stringify(logged)).not.toMatch(/ghp_|kestrel|elsewhere/)
  })

  test("a token that this server cannot decrypt is named as such, and GitHub is not asked", async () => {
    const { replaceToken } = await start(undefined)
    await replaceToken(0, FULL)
    const { discover, connection } = await start(undefined, { settingsKey: "another-simulated-key-of-32-characters" })
    expect([await connection(), await discover()]).toMatchObject([{ reason: "credential_unreadable", credential: { isReadable: false } }, { reason: "credential_unreadable", items: [] }])
    expect(gitHub.asked).toEqual([])
  })

  test("the default branch of an added repository is told, also without a token, and an archived one is not asked for", async () => {
    gitHub.remotes = [remote("Gateway", { default_branch: "develop" }), remote("Secret", { private: true })]
    const { inspect, add, post, send } = await start(undefined)
    await add("gateway")
    await add("secret")
    expect(await inspect("gateway")).toMatchObject({ reason: "available", repository: "example/gateway", collectedBranch: "main", remote: { defaultBranch: "develop", visibility: "public", isArchivedOnGitHub: false }, collectsDefaultBranch: false })
    // GitHub does not tell a private one from one that never was.
    expect(await inspect("secret")).toMatchObject({ reason: "not_found", remote: null, collectsDefaultBranch: null })
    await post(`${REPOSITORIES}/example/gateway/archive`)
    gitHub.asked = []
    expect(await send("GET", `${SETTINGS}/repositories/example/gateway`)).toMatchObject({ status: 409, body: { error: { code: "conflict" } } })
    // One that was not added can be asked about before it is.
    expect(gitHub.asked).toEqual([])
    expect(await inspect("design")).toMatchObject({ reason: "not_found", subscription: null, remote: null })
  })
})

describe("the history of a repository", () => {
  test("a listing that fails halfway is told with what it found, goes on where it stopped, and brings every pull request once", async () => {
    gitHub.pulls = { gateway: [1, 2, 3, 4, 5], design: [8] }
    const process = await start(FULL)
    const { app, clock, syncs, add, backfill, collected } = process
    for (const name of ["gateway", "design"]) {
      await add(name)
      await backfill(name)
    }
    // The first sync ends with its first page and takes what stands there. The backfill reads all three.
    // Each page takes a moment, as every call over a network does.
    let isDown = true
    gitHub.answer = (path, page) => {
      if (path.endsWith("/pulls")) clock.advance(10)
      return isDown && path.endsWith("/gateway/pulls") && page === 3 ? new Response("kestrel", { status: 502 }) : null
    }
    clock.advance(1_000)
    await app.sources.drain()
    const [failed, first] = await syncs("gateway")
    expect(first).toMatchObject({ kind: "sync", outcome: "completed", durationMs: 10, found: 2, failure: null })
    expect(Date.parse(first!.endedAt!) - Date.parse(first!.startedAt)).toBe(10)
    expect(failed).toMatchObject({ kind: "backfill", outcome: "failed", startedAt: first!.endedAt, durationMs: 30, found: 2, failure: { code: "unavailable", message: "GitHub answered with status 502", retryable: true } })
    expect(failed!.pullRequests).toEqual([3, 2].map(number => ({ number, taskId: `pull-request/example/gateway/${number}` })))
    // The other one is none the worse.
    expect(summary(await syncs("design"))).toEqual([["backfill", "completed", 0], ["sync", "completed", 1]])

    isDown = false
    gitHub.asked = []
    clock.advance(retryDelayMs)
    await app.sources.drain()
    expect(gitHub.asked.filter(({ path }) => path.endsWith("/gateway/pulls")).map(({ page }) => page)).toEqual([1, 3])
    expect(summary(await syncs("gateway"))).toEqual([["backfill", "completed", 1], ["sync", "completed", 0], ["backfill", "failed", 2], ["sync", "completed", 2]])
    expect(await collected("gateway")).toEqual([1, 2, 3, 4, 5])

    // A second backfill and another sync see all of them again and find none.
    const calls = vendor.calls
    expect(calls).toBe(6)
    await backfill("gateway")
    clock.advance(syncEveryMs)
    await app.sources.drain()
    const all = await syncs("gateway")
    expect(summary(all).slice(0, 2)).toEqual([["backfill", "completed", 0], ["sync", "completed", 0]])
    expect(vendor.calls).toBe(calls)

    // Counted by itself: each pull request belongs to exactly one reading, and the figures say the same.
    const [{ rows }] = [...(await app.database.db.execute(sql`select json_agg(number order by number) as rows from intake_pull_requests where repository = 'example/gateway'`))] as [{ rows: number[] }]
    expect(all.flatMap(({ pullRequests }) => pullRequests.map(({ number }) => number)).toSorted((a, b) => a - b)).toEqual(rows)
    expect(all.reduce((sum, { found }) => sum + found, 0)).toBe(rows.length)
    // A page of the history names the same ones.
    expect((await Promise.all(all.map((_, offset) => syncs("gateway", `?limit=1&offset=${offset}`)))).flat()).toEqual(all)

    const { get, post, send } = process
    const designBefore = await syncs("design")
    await send("PATCH", `${REPOSITORIES}/example/gateway`, "alex", { enabled: false })
    await post(`${REPOSITORIES}/example/gateway/archive`)
    expect(await syncs("gateway")).toEqual(all)
    expect((await get("/api/beliefs?repository=example/gateway")).total).toBe(5)
    const restarted = await start(FULL, { clock })
    await restarted.post(`${REPOSITORIES}/example/gateway/restore`)
    expect(await restarted.syncs("gateway")).toEqual(all)
    expect(await restarted.syncs("design")).toEqual(designBefore)
    expect(JSON.stringify(logged)).not.toMatch(/ghp_|kestrel|elsewhere/)
  })

  test("a limited rate and a refusal are told apart, and a new token recovers", async () => {
    gitHub.pulls = { secret: [3], gateway: [4] }
    const { app, clock, syncs, add, backfill, replaceToken } = await start(PUBLIC_ONLY)
    for (const name of ["secret", "gateway"]) {
      await add(name)
      await backfill(name)
    }
    gitHub.answer = path => (path.endsWith("/gateway/pulls") ? new Response("kestrel", { status: 429, headers: { "retry-after": "120" } }) : null)
    await app.sources.drain()
    expect((await syncs("secret"))[0]).toMatchObject({ kind: "sync", outcome: "failed", failure: { code: "misconfigured", retryable: false } })
    expect((await syncs("gateway"))[0]).toMatchObject({ kind: "sync", outcome: "failed", failure: { retryable: true } })

    gitHub.answer = null
    await replaceToken(1, FULL)
    clock.advance(120_000)
    await app.sources.drain()
    for (const name of ["secret", "gateway"]) expect(summary(await syncs(name))).toEqual([["backfill", "completed", 0], ["sync", "completed", 1], ["sync", "failed", 0]])
    expect(JSON.stringify(logged)).not.toMatch(/ghp_|kestrel/)
  })

  test("a process that dies leaves no success, and a late answer to it changes nothing", async () => {
    gitHub.pulls = { gateway: [1, 2, 3, 4, 5] }
    const clock = new ControlledClock(START)
    const dying = await start(FULL, { clock })
    await dying.add("gateway")
    await dying.backfill("gateway")
    const arrived = Promise.withResolvers<void>()
    const late = Promise.withResolvers<null>()
    // The last page of the backfill does not come. Only the first question for it hangs.
    gitHub.answer = (path, page) => {
      if (!path.endsWith("/pulls") || page !== 3) return null
      gitHub.answer = null
      arrived.resolve()
      return late.promise as unknown as Promise<Response>
    }
    const reading = dying.app.sources.drain()
    await arrived.promise
    expect((await dying.syncs("gateway"))[0]).toMatchObject({ kind: "backfill", outcome: "running", endedAt: null, durationMs: null, found: 2, failure: null })

    // Nobody told the other process, so it waits until the lease is over.
    const other = await start(FULL, { clock })
    clock.advance(leaseMs + 1)
    await other.app.sources.drain()
    const after = await other.syncs("gateway")
    expect(summary(after)).toEqual([["backfill", "completed", 1], ["sync", "completed", 0], ["backfill", "interrupted", 2], ["sync", "completed", 2]])
    expect(after[2]).toMatchObject({ endedAt: at(0), failure: null })

    late.resolve(null)
    await reading
    expect(await other.syncs("gateway")).toEqual(after)
    expect(await other.collected("gateway")).toEqual([1, 2, 3, 4, 5])
  })

  test.each(["the repository is disabled", "the server stops"])("a reading that ends because %s is told as cut off", async why => {
    gitHub.pulls = { gateway: [1, 2, 3, 4, 5] }
    const { app, add, backfill, send } = await start(FULL)
    const { syncs } = await start(FULL)
    await add("gateway")
    await backfill("gateway")
    let stopped: Promise<unknown> | undefined
    gitHub.answer = async (path, page) => {
      if (!path.endsWith("/pulls") || page !== 3) return null as unknown as Response
      if (why === "the server stops") stopped = app.sources.stop()
      else await send("PATCH", `${REPOSITORIES}/example/gateway`, "alex", { enabled: false })
      return null as unknown as Response
    }
    await app.sources.drain()
    await stopped
    expect(summary(await syncs("gateway"))).toEqual([["backfill", "interrupted", 2], ["sync", "completed", 2]])
    expect((await syncs("gateway"))[0]!.failure).toBeNull()
  })

  test("only the last ones of each kind are kept, and those of another repository are not touched", async () => {
    const { app, add, syncs, get, send } = await start(FULL)
    await add("gateway")
    await add("design")
    await add("secret")
    await send("PATCH", `${REPOSITORIES}/example/secret`, "alex", { enabled: false })
    const filled = (repository: string, kind: string) => sql`insert into intake_syncs (repository, kind, started_at, ended_at, found) select ${repository}, ${kind}, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 0 from generate_series(1, ${SYNC_HISTORY.keptSyncs + 5}::int)`
    for (const [repository, kind] of [["example/gateway", "sync"], ["example/gateway", "backfill"], ["example/secret", "sync"]] as const) await app.database.db.execute(filled(repository, kind))
    await app.sources.drain()
    const counts = [...(await app.database.db.execute(sql`select repository, kind, count(*)::int as kept from intake_syncs group by 1, 2 order by 1, 2`))]
    expect(counts.map(({ repository, kind, kept }) => [repository, kind, kept])).toEqual([
      ["example/design", "sync", 1],
      ["example/gateway", "backfill", SYNC_HISTORY.keptSyncs + 5],
      ["example/gateway", "sync", SYNC_HISTORY.keptSyncs],
      ["example/secret", "sync", SYNC_HISTORY.keptSyncs + 5],
    ])
    expect((await syncs("gateway", "?limit=1"))[0]).toMatchObject({ kind: "sync", outcome: "completed", startedAt: at(0) })
    expect((await get(`${REPOSITORIES}/example/gateway/syncs?limit=2`)).total).toBe(2 * SYNC_HISTORY.keptSyncs + 5)
  })

  test("a member reads the history and learns nothing else about GitHub", async () => {
    const { send, add } = await start(FULL)
    await add("gateway")
    gitHub.asked = []
    expect(await send("GET", `${REPOSITORIES}/example/gateway/syncs`, "robin")).toMatchObject({ status: 200, body: { items: [], total: 0 } })
    expect((await send("GET", `${REPOSITORIES}/example/design/syncs`, "robin")).status).toBe(404)
    for (const path of ["connection", "repositories", "repositories/example/gateway"]) expect(await send("GET", `${SETTINGS}/${path}`, "robin")).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } })
    for (const query of ["?page=0", "?limit=101"]) expect((await send("GET", `${SETTINGS}/repositories${query}`)).status).toBe(400)
    expect(gitHub.asked).toEqual([])
  })
})

test("one pull request by its address: read as material, taken in by an Admin alone, told in the audit log and in the progress", async () => {
  gitHub.pulls = { gateway: [1, 2, 3] }
  const { app, send, get, post } = await start(FULL)
  const url = "https://github.com/example/gateway/pull/2"
  const [read, imports] = ["/api/integrations/materials/read", "/api/integrations/github/pull-requests"]
  for (const [path, body] of [[read, { type: "pull_request", url }], [imports, { url }], [`${REPOSITORIES}/example/gateway/backfill`, { since: at(0) }]] as const) expect((await send("POST", path, "robin", body)).status).toBe(403)
  expect(gitHub.asked).toEqual([])

  const material = await post(read, { type: "pull_request", url })
  expect(material).toMatchObject({ title: "Change gateway 2", isTakenIn: false, origin: { url, version: "a2" }, pullRequest: { state: "merged", importRefusal: null, record: null } })
  expect((await get(REPOSITORIES)).repositories).toEqual([])
  // Only GitHub is asked, and no other address can be.
  for (const other of ["https://gitlab.com/example/gateway/pull/2", `${server.url.origin}/example/gateway/pull/2`]) expect((await send("POST", read, "alex", { type: "pull_request", url: other })).status).toBe(400)
  expect(await send("POST", read, "alex", { type: "pull_request", url: url.replace("gateway", "unknown") })).toMatchObject({ status: 404, body: { error: { code: "not_found" } } })

  expect(await post(imports, { url, headRevision: material.origin.version })).toMatchObject({ isNew: true, pullRequest: { number: 2 } })
  expect(await post(imports, { url })).toMatchObject({ isNew: false })
  await app.sources.drain()
  expect(await get("/api/integrations/progress")).toMatchObject({ total: { accepted: 1, admitted: 1, beliefs: 1 }, repositories: [{ repository: "example/gateway", continuousSync: false, backfill: null, counts: { admitted: 1 } }] })
  // The status of the workspace counts the same pull request.
  expect((await get("/api/status")).pullRequests.counts).toMatchObject({ admitted: 1, waiting: 0, failed: 0 })
  expect(await post(read, { type: "pull_request", url })).toMatchObject({ isTakenIn: true, pullRequest: { record: { status: { reason: "admitted" } } } })
  expect(vendor.calls).toBe(1)

  await send("PATCH", `${REPOSITORIES}/example/gateway`, "alex", { continuousSync: true })
  await send("PATCH", `${REPOSITORIES}/example/gateway`, "alex", { continuousSync: true })
  const events = (await get("/api/settings/audit-events")).items.filter(({ action }: { action: string }) => /^(repository|pull_request)\./.test(action))
  expect(events.map(({ action, target, outcome }: any) => [action, target.id, outcome])).toEqual([
    ["repository.sync_enabled", "example/gateway", "unchanged"],
    ["repository.sync_enabled", "example/gateway", "applied"],
    ["pull_request.imported", "example/gateway#2", "unchanged"],
    ["pull_request.imported", "example/gateway#2", "applied"],
  ])
  expect(JSON.stringify(logged)).not.toContain(FULL)
})

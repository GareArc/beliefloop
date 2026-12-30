// The credential of GitHub on the composed application, PostgreSQL and the real reader. GitHub is a SIMULATED local server,
// and so are the model and the sign-in.
import { afterAll, afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { DEFAULT_SOURCES_POLICY } from "../../src/modules/sources"
import { ControlledClock } from "../clock"
import { extracted } from "../ingestion-harness"
import { SIMULATED_KEY } from "../simulated-services"
import { startProcess, startVendor } from "./operational-support"
import { createEmptyDatabase } from "./support"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

const KEY = "simulated-settings-key-of-32-characters"
const [FIRST, SECOND, WRONG] = ["ghp_simulated-first-token", "ghp_simulated-second-token", "ghp_simulated-wrong-token"] as const
const SETTINGS = "/api/settings/github"
const REPOSITORIES = "/api/integrations/github/repositories"
const PRIVATE = `${REPOSITORIES}/example/private`
const PUBLIC = `${REPOSITORIES}/example/public`
const START = Date.parse("2026-12-20T09:00:00.000Z")
const vendor = startVendor()

// One merged pull request in each repository. Only a good token opens `example/private`. A refusal quotes the token, as a
// careless service would.
const gitHub = { good: new Set<string>(), asked: [] as { path: string; token: string | null }[], answer: null as (() => Response | Promise<Response>) | null, beforeDiff: null as (() => Promise<void>) | null }
const server = Bun.serve({
  port: 0,
  async fetch({ url, headers }) {
    const { pathname } = new URL(url)
    const token = headers.get("authorization")?.replace("Bearer ", "") ?? null
    const wantsDiff = headers.get("accept")!.endsWith(".diff")
    gitHub.asked.push({ path: pathname, token })
    if (gitHub.answer) return gitHub.answer()
    if (wantsDiff) await gitHub.beforeDiff?.()
    if (token !== null && !gitHub.good.has(token)) return Response.json({ message: `kestrel: bad credentials ${token}` }, { status: 401 })
    if (pathname === "/rate_limit") return Response.json({ resources: { core: { limit: 5_000, remaining: 4_998, reset: START / 1_000 + 3_600 } } })
    const [, , , name, , number] = pathname.split("/")
    if (name === "private" && token === null) return Response.json({ message: "kestrel: not found" }, { status: 404 })
    if (number && wantsDiff) return new Response(`diff --git a/${name}.conf b/${name}.conf\n--- a/${name}.conf\n+++ b/${name}.conf\n@@ -1 +1 @@\n-limit 1\n+limit 2\n`)
    const pull = { number: 7, title: `Change ${name}`, state: "closed", base: { ref: "main", sha: "b0" }, head: { sha: "a7" }, merged_at: "2026-12-19T09:00:00Z", updated_at: "2026-12-19T09:00:00Z", changed_files: 1 }
    return Response.json(number ? pull : [pull])
  },
})
afterAll(() => Promise.all([vendor.stop(), server.stop(true)]))

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let open: Awaited<ReturnType<typeof startProcess>>[] = []
let logged: unknown[] = []
const start = async (token: string | undefined, { settingsKey = KEY as string | null, clock = new ControlledClock(START) } = {}) => {
  if (token === undefined) delete process.env.GITHUB_TOKEN
  else process.env.GITHUB_TOKEN = token
  const started = await startProcess(database.url, vendor.url, { settingsKey, clock, gitHubUrl: server.url.origin, log: (...entry) => void logged.push(entry) })
  open.push(started)
  // Every answer, so that a test can look for a secret in all of them.
  const send: typeof started.send = async (...request) => {
    const answer = await started.send(...request)
    logged.push(answer.body)
    return answer
  }
  const patch = (expectedVersion: number, token: object, rest: object = {}) => send("PATCH", SETTINGS, "alex", { expectedVersion, token, ...rest })
  const add = async (repository: string) => {
    await send("POST", REPOSITORIES, "alex", { repository })
    return send("POST", `${REPOSITORIES}/${repository}/backfill`, "alex", { since: "2026-12-01T00:00:00.000Z" })
  }
  return { ...started, send, patch, add, body: async (path: string) => (await send("GET", path)).body }
}
const replace = (value: string) => ({ action: "replace", value })
const clear = { action: "clear" }
const tokensOf = (part: string) => [...new Set(gitHub.asked.filter(({ path }) => path.includes(part)).map(({ token }) => token))]

const declared = process.env.GITHUB_TOKEN
afterAll(() => {
  if (declared === undefined) delete process.env.GITHUB_TOKEN
  else process.env.GITHUB_TOKEN = declared
})
beforeEach(async () => {
  Object.assign(vendor, { calls: 0, status: 200, beliefs: [extracted({ kind: "observed", claim: "The limit is 2", evidence: [{ lines: "L6", quote: "+limit 2" }] })] })
  Object.assign(gitHub, { good: new Set([FIRST, SECOND]), asked: [], answer: null, beforeDiff: null })
  logged = []
  database = await createEmptyDatabase()
})
afterEach(async () => {
  await Promise.all(open.map(({ app }) => app.close()))
  open = []
  await database.drop()
})

test("GITHUB_TOKEN is taken over once, the next request of every process uses what was committed, and a cleared token never comes back", async () => {
  const one = await start(FIRST)
  expect(await one.body(SETTINGS)).toMatchObject({ version: 1, origin: "environment", updatedBy: null, canChange: true, token: { isSet: true, isReadable: true } })
  expect((await one.body("/api/integrations/capabilities")).github.hasToken).toBe(true)
  expect((await one.add("example/private")).body).toMatchObject({ access: { status: "authorized" } })
  expect(tokensOf("private")).toEqual([FIRST])

  // The other process started before the change.
  const other = await start(FIRST)
  gitHub.asked = []
  expect((await one.patch(1, replace(SECOND))).body).toMatchObject({ version: 2, origin: "stored", updatedBy: "alex", token: { isSet: true } })
  expect((await other.send("POST", `${PRIVATE}/access`)).body).toMatchObject({ access: { status: "authorized" } })
  expect(tokensOf("private")).toEqual([SECOND])

  gitHub.asked = []
  expect((await other.patch(2, clear)).body).toMatchObject({ version: 3, token: { isSet: false, isReadable: true } })
  const restarted = await start(FIRST)
  for (const process of [one, other, restarted]) {
    expect(await process.body(SETTINGS)).toMatchObject({ version: 3, origin: "stored", token: { isSet: false } })
    expect((await process.send("POST", `${PRIVATE}/access`)).body.access.status).toBe("not_found")
    expect((await process.status()).github.hasToken).toBe(false)
  }
  expect(tokensOf("private")).toEqual([null])

  // Not in an answer, a log line, the settings, their record or a trace.
  const { db } = one.app.database
  const { rows } = await db.execute(sql`select to_jsonb(s) as row from settings s union all select to_jsonb(c) from settings_changes c union all select to_jsonb(r) from intake_repositories r union all select to_jsonb(e) from trace_events e`).then(result => ({ rows: [...result] }))
  expect(rows.length).toBeGreaterThan(3)
  expect(JSON.stringify([rows, logged])).not.toMatch(/ghp_|kestrel/)
  const changes = await one.body("/api/settings/changes?area=github")
  expect(changes.items.map(({ action, version, keys, actor }: any) => [action, version, keys, actor.kind])).toEqual([["updated", 3, ["token"], "member"], ["updated", 2, ["token"], "member"], ["imported", 1, ["token"], "server"]])
  const { areas } = await one.body("/api/settings")
  expect(areas.find(({ area }: any) => area === "github")).toMatchObject({ version: 3, origin: "stored", updatedBy: "alex", secrets: {} })
})

test("a refused repository is read again after a new token, while the others go on, stay paused and bring nothing twice", async () => {
  const { app, clock, add, body, send, patch } = await start(undefined)
  for (const name of ["example/private", "example/public"]) await add(name)
  await add("example/paused")
  await send("PATCH", `${REPOSITORIES}/example/paused`, "alex", { enabled: false })
  await app.sources.drain()
  expect(await body(PRIVATE)).toMatchObject({ status: { reason: "access_refused" }, backfill: { state: "waiting" }, pullRequests: { admitted: 0 } })
  expect(await body(PUBLIC)).toMatchObject({ status: { reason: "up_to_date" }, backfill: { state: "finished" }, pullRequests: { admitted: 1 }, syncEverySeconds: 300, lastSyncedAt: expect.any(String), nextSyncAt: expect.any(String) })
  expect((await body("/api/integrations/capabilities")).integrations[0]).toMatchObject({ id: "github", isConfigured: true, credential: { isSet: false }, worksWithoutCredential: true, state: "degraded", reason: "access_refused" })
  expect((await body("/api/status")).github).toMatchObject({ reason: "access_refused" })
  const before = await body(PUBLIC)

  // A check stores nothing, so nothing is read again.
  await patch(0, replace(FIRST), { validateOnly: true })
  expect((await body(PRIVATE)).status.reason).toBe("access_refused")
  await patch(0, replace(FIRST))
  expect(await body(PRIVATE)).toMatchObject({ status: { reason: "sync_due" }, access: { status: "unknown", checkedAt: null }, failure: null, pausedUntil: null })
  expect(await body(PUBLIC)).toEqual(before)
  // No time passes, so only the change can make it due.
  await app.sources.drain()
  expect(await body(PRIVATE)).toMatchObject({ status: { reason: "up_to_date" }, access: { status: "authorized" }, pullRequests: { admitted: 1 } })
  expect(await body(`${REPOSITORIES}/example/paused`)).toMatchObject({ enabled: false, pullRequests: { admitted: 0, pending: 0 } })

  // Another backfill, another token and another sync read the same pull requests, and the model reads none again.
  const calls = vendor.calls
  await patch(1, replace(SECOND))
  for (const path of [PRIVATE, PUBLIC]) await send("POST", `${path}/backfill`, "alex", { since: "2026-12-01T00:00:00.000Z" })
  clock.advance(DEFAULT_SOURCES_POLICY.syncEveryMs)
  await app.sources.drain()
  expect(vendor.calls).toBe(calls)
  expect((await body("/api/beliefs")).total).toBe(2)

  // Taking the token away is no refusal yet. The next collection finds out, and what was read stays.
  await patch(2, clear)
  clock.advance(DEFAULT_SOURCES_POLICY.syncEveryMs)
  await app.sources.drain()
  expect(await body(PRIVATE)).toMatchObject({ status: { reason: "access_refused" }, pullRequests: { admitted: 1 } })
  await send("POST", `${PRIVATE}/archive`)
  expect((await body("/api/beliefs?repository=example/private")).total).toBe(1)
})

// The read of one pull request holds no claim on its repository, so the new token alone cannot end it.
test("a pull request that the earlier token could not read is read again at once with the present one", async () => {
  const { app, add, body, patch } = await start(FIRST)
  await add("example/private")
  // Whoever asks with the first token is refused from now on. The change commits while the diff is on its way.
  const { good, asked } = gitHub
  let change: (() => Promise<unknown>) | null = async () => {
    good.delete(FIRST)
    await patch(1, replace(SECOND))
  }
  gitHub.beforeDiff = async () => {
    const changing = change
    change = null
    await changing?.()
  }
  await app.sources.drain()
  // No time passes, so a pause would show.
  expect(await body(PRIVATE)).toMatchObject({ failure: null, pausedUntil: null, pullRequests: { admitted: 1, pending: 0, failed: 0 } })
  expect(asked.filter(({ path }) => path.endsWith("/7")).map(({ token }) => token)).toEqual([FIRST, FIRST, SECOND, SECOND])
  expect(vendor.calls).toBe(1)
})

test("of two changes one wins, and a check, a stale or an unusable change and a reset leave the token as it is", async () => {
  const { patch, send, body } = await start(FIRST)
  const results = await Promise.all([patch(1, replace(SECOND)), patch(1, clear)])
  expect(results.map(({ status }) => status).toSorted()).toEqual([200, 409])
  await patch(2, replace(SECOND))
  const present = await body(SETTINGS)
  expect(present).toMatchObject({ version: 3, token: { isSet: true } })
  expect((await patch(3, clear, { validateOnly: true })).body).toMatchObject({ version: 4, token: { isSet: false } })
  expect(await patch(2, clear, { validateOnly: true })).toMatchObject({ status: 409, body: { error: { code: "conflict" } } })
  expect(await patch(3, replace("ghp_simulated token\nX-Other: 1"))).toMatchObject({ status: 400, body: { error: { code: "invalid_input" } } })
  expect(await patch(3, { action: "replace" })).toMatchObject({ status: 400 })
  expect(await body(SETTINGS)).toEqual(present)
  expect((await send("POST", `${SETTINGS}/reset`, "alex", { expectedVersion: 3 })).body).toMatchObject({ version: 4, token: { isSet: true } })
  expect((await send("POST", `${SETTINGS}/reset`, "alex", { expectedVersion: 3 })).status).toBe(409)
  expect((await body("/api/settings/changes?area=github&limit=100")).items.map(({ outcome }: any) => outcome).toSorted()).toEqual(["applied", "applied", "applied", "applied", "conflict", "conflict", "refused"])
  expect(JSON.stringify(logged)).not.toContain("ghp_")
})

test("a test asks GitHub once, says what it proves, quotes nobody and changes nothing", async () => {
  const { patch, send, body } = await start(undefined)
  const ask = async (content = {}) => (await send("POST", `${SETTINGS}/test`, "alex", content)).body
  expect(await ask()).toMatchObject({ outcome: "not_set", rateLimit: null })
  expect(gitHub.asked).toEqual([])
  expect(await ask({ token: FIRST })).toEqual({ outcome: "accepted", testedAt: new Date(START).toISOString(), meaning: expect.stringContaining("does not prove"), rateLimit: { limit: 5_000, remaining: 4_998, resetsAt: "2026-12-20T10:00:00.000Z" } })
  expect(await ask({ token: WRONG })).toMatchObject({ outcome: "refused", rateLimit: null })
  expect(gitHub.asked).toEqual([FIRST, WRONG].map(token => ({ path: "/rate_limit", token })))
  expect(await body(SETTINGS)).toMatchObject({ version: 0, origin: "default", token: { isSet: false } })
  await patch(0, replace(WRONG))
  expect((await ask()).outcome).toBe("refused")
  for (const answer of [() => Response.json({ message: "kestrel" }, { status: 500 }), () => new Response("kestrel rate limit", { status: 429 }), () => Response.json({ kestrel: 1 })]) {
    gitHub.answer = answer
    expect(await ask()).toMatchObject({ outcome: "no_answer", rateLimit: null })
  }
  expect(await send("POST", `${SETTINGS}/test`, "alex", { token: "with space" })).toMatchObject({ status: 400, body: { error: { code: "invalid_input" } } })
  expect(JSON.stringify(logged)).not.toMatch(/ghp_|kestrel/)
})

test("a test that gets no answer ends in bounded time", async () => {
  const { clock, send } = await start(FIRST)
  const hanging = Promise.withResolvers<Response>()
  const arrived = Promise.withResolvers<void>()
  gitHub.answer = () => {
    arrived.resolve()
    return hanging.promise
  }
  const asked = send("POST", `${SETTINGS}/test`)
  await arrived.promise
  clock.advance(DEFAULT_SOURCES_POLICY.accessCheckMs)
  expect((await asked).body.outcome).toBe("no_answer")
  hanging.resolve(new Response())
})

test("only an Admin sees, tests or changes the credential", async () => {
  const { send } = await start(FIRST)
  const requests = [["GET", SETTINGS, {}], ["PATCH", SETTINGS, { expectedVersion: 1, token: clear }], ["POST", `${SETTINGS}/test`, {}], ["POST", `${SETTINGS}/reset`, { expectedVersion: 1 }]] as const
  for (const [method, path, content] of requests) {
    expect(await send(method, path, "robin", content)).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } })
  }
  expect(gitHub.asked).toEqual([])
  expect((await send("GET", SETTINGS)).body.version).toBe(1)
})

test("without a key for secrets the environment applies, none can be stored, and it can still be cleared for good", async () => {
  const { patch, body, add } = await start(FIRST, { settingsKey: null })
  expect(await body(SETTINGS)).toMatchObject({ version: 0, origin: "environment", canChange: false, token: { isSet: true } })
  expect(JSON.stringify(logged)).toContain("github_token_not_stored")
  expect((await add("example/private")).body.access.status).toBe("authorized")
  expect(await patch(0, replace(SECOND))).toMatchObject({ status: 503, body: { error: { code: "unavailable", message: expect.stringContaining("SETTINGS_ENCRYPTION_KEY") } } })
  expect((await patch(0, clear)).body).toMatchObject({ version: 1, token: { isSet: false } })
  expect(await (await start(FIRST, { settingsKey: null })).body(SETTINGS)).toMatchObject({ version: 1, token: { isSet: false } })
})

test("a token under another key counts as none, is named as such and holds up nothing", async () => {
  await start(FIRST)
  const { app, add, body, patch, send } = await start(FIRST, { settingsKey: `another-${KEY}` })
  // The key of the model cannot be read any more either. Here it is only about GitHub.
  expect((await send("PUT", "/api/settings/models/providers/deepseek/credential", "alex", { expectedVersion: 1, credential: replace("sk-simulated") })).status).toBe(200)
  // Until now no model was usable, so paid work waits for an Admin.
  expect((await send("POST", "/api/runtime/paid-calls/resume", "alex", {})).status).toBe(200)
  expect(await body(SETTINGS)).toMatchObject({ version: 1, token: { isSet: false, isReadable: false } })
  await add("example/public")
  await app.sources.drain()
  expect(tokensOf("public")).toEqual([null])
  expect(await body(PUBLIC)).toMatchObject({ pullRequests: { admitted: 1 } })
  expect((await body("/api/integrations/capabilities")).integrations[0]).toMatchObject({ state: "unconfigured", reason: "credential_unreadable", credential: { isSet: false, isReadable: false } })
  expect((await patch(1, replace(SECOND))).body).toMatchObject({ version: 2, token: { isSet: true, isReadable: true } })
})

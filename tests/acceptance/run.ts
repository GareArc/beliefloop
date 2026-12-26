import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { CONCLUSIONS, DOCUMENTS, PULL_REQUESTS } from "../../evals/development/scenario"
import { API_OPERATIONS, type ApiOperations, HttpMethod, ImplementationStatus, type ModelUsageReport } from "../../contracts/http"
import { EXAMPLES } from "../../contracts/http/examples"
import { requestOf } from "../requests"
import { type Browser, createBrowsers } from "./client"
import { completeness } from "./completeness"
import { ACCEPTANCE } from "./people"

// The integrated acceptance of the product. It builds the image, starts it with Docker Compose in a project of its own,
// walks through the product over HTTP as several people, and removes everything again.
//   bun run accept:foundation                          a fresh installation, which gets three settings of the deployment and
//                                                      everything else over the API
//   bun run accept:foundation --from <image>           an image of an earlier version writes data first, then this one
//                                                      starts on the same volume and takes its environment over
//   --out <file>                                       writes the results as JSON
// SIMULATED: Google, GitHub and the model, see doubles.ts. So this shows how the parts work together. It is no evidence
// that a real Google client, a real repository or a real model works. One thing is shortened: the ten minutes that a
// question waits before its review are set back in the database.

const { values } = parseArgs({ options: { from: { type: "string" }, out: { type: "string" }, keep: { type: "boolean", default: false } } })
const ROOT = join(import.meta.dir, "../..")
const isUpgrade = values.from !== undefined
const PORT = Number(process.env.ACCEPT_PORT ?? (isUpgrade ? 3920 : 3910))
const DOUBLES_PORT = PORT + 1
const PROJECT = `beliefloop-accept-${isUpgrade ? "upgrade" : "fresh"}`
const IMAGE = `${PROJECT}-app`
const BASE = `http://localhost:${PORT}`
const DOUBLES = `http://127.0.0.1:${DOUBLES_PORT}`
const REPOSITORY = { owner: "example", name: "harbor" }
const SECOND = { owner: "example", name: "lighthouse" }

const tls = await mkdtemp(join(tmpdir(), "beliefloop-accept-"))
const environment: Record<string, string | undefined> = {
  ...process.env,
  COMPOSE_PROJECT_NAME: PROJECT,
  COMPOSE_FILE: [process.env.COMPOSE_FILE ?? join(ROOT, "compose.yaml"), join(ROOT, "tests/acceptance/compose.yaml")].join(":"),
  PORT: String(PORT),
  DB_PORT: String(PORT + 2),
  ACCEPT_IMAGE: IMAGE,
  ACCEPT_TLS: tls,
  ACCEPT_REPOSITORY: ROOT,
  ACCEPT_DOUBLES_PORT: String(DOUBLES_PORT),
  BACKGROUND_WORK: "full",
  PUBLIC_BASE_URL: BASE,
  SESSION_SECRET: ACCEPTANCE.sessionSecret,
  SETTINGS_ENCRYPTION_KEY: ACCEPTANCE.settingsKey,
  MODEL_ENDPOINT_ALLOWLIST: "https://api.deepseek.com/approved",
}
// What an earlier version had in its environment. A new installation gets none of it.
const LEGACY = {
  DEEPSEEK_API_KEY: ACCEPTANCE.modelKeys[0],
  GITHUB_TOKEN: ACCEPTANCE.githubToken,
  GOOGLE_CLIENT_ID: ACCEPTANCE.clientId,
  GOOGLE_CLIENT_SECRET: ACCEPTANCE.clientSecret,
  GOOGLE_ALLOWED_DOMAIN: ACCEPTANCE.domain,
  BOOTSTRAP_ADMIN_EMAIL: ACCEPTANCE.admin,
}
const leaveOut = () => Object.assign(environment, Object.fromEntries(Object.keys(LEGACY).map(name => [name, ""])))
leaveOut()
if (isUpgrade) Object.assign(environment, LEGACY)

async function run(command: string[], changes: Record<string, string> = {}): Promise<string> {
  const child = Bun.spawn(command, { cwd: ROOT, env: { ...environment, ...changes }, stdout: "pipe", stderr: "pipe" })
  const [output, errors, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  if (code !== 0) throw new Error(`${command.slice(0, 4).join(" ")} ended with ${code}: ${errors.slice(-1500)}`)
  return output
}
const compose = (...command: string[]) => run(["docker", "compose", ...command])
const query = async (text: string) => (await compose("exec", "-T", "db", "psql", "--username", "beliefloop", "--dbname", "beliefloop", "--tuples-only", "--no-align", "--command", text)).trim()

async function makeCertificates(): Promise<void> {
  const names = ["accounts.google.com", "api.github.com", "api.deepseek.com", "huggingface.co"].map(name => `DNS:${name}`).join(",")
  const at = (file: string) => join(tls, file)
  await run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=Acceptance test CA", "-keyout", at("ca.key"), "-out", at("ca.pem")])
  await run(["openssl", "req", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=doubles", "-keyout", at("server.key"), "-out", at("server.csr")])
  await Bun.write(at("names"), `subjectAltName=${names}`)
  await run(["openssl", "x509", "-req", "-days", "2", "-in", at("server.csr"), "-CA", at("ca.pem"), "-CAkey", at("ca.key"), "-CAcreateserial", "-extfile", at("names"), "-out", at("server.pem")])
  await run(["chmod", "-R", "a+rX", tls])
}

type Result = { point: string; what: string; isPassed: boolean; note: string }
const results: Result[] = []
async function check(point: string, what: string, body: () => Promise<string | void>): Promise<void> {
  const started = performance.now()
  let isPassed = true
  let note: string
  try {
    note = (await body()) ?? ""
  } catch (error) {
    isPassed = false
    note = (error as Error).message.slice(0, 1500)
  }
  results.push({ point, what, isPassed, note })
  console.log(`${isPassed ? "ok  " : "FAIL"} ${point.padEnd(4)} ${what}${note ? ` · ${note}` : ""} (${((performance.now() - started) / 1000).toFixed(1)} s)`)
}

function equal(what: string, actual: unknown, expected: unknown): void {
  if (!Bun.deepEquals(actual, expected)) throw new Error(`${what}: expected ${JSON.stringify(expected)} and got ${JSON.stringify(actual)}`)
}
const holds = (what: string, isTrue: unknown) => equal(what, Boolean(isTrue), true)

async function until<T>(what: string, probe: () => Promise<T | null | undefined | false>, seconds = 90): Promise<T> {
  let last: unknown
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await Bun.sleep(400)) {
    const found = await probe().catch(error => {
      last = error
      return null
    })
    if (found) return found
  }
  throw new Error(`Waited ${seconds} seconds for this: ${what}${last ? `. Last failure: ${(last as Error).message}` : ""}`)
}

const statusOf = async (path: string, init?: RequestInit) => (await fetch(`${BASE}${path}`, { redirect: "manual", ...init })).status
const calls = async () => (await (await fetch(`${DOUBLES}/control/calls`)).json()) as { model: number; asked: Record<string, number>; github: Record<string, number>; githubRequests: number; githubWithToken: number; modelCalls: { key: number; model: string }[]; waiting: number }
// A question waits ten minutes for its review. The run does not.
const skipQuietWindow = () => query("update candidates set quiet_until = now() - interval '1 second' where state = 'waiting'")
const rowsOf = (tables: string[]) =>
  Promise.all(tables.map(async table => [table, await query(`select count(*) || ' ' || coalesce(md5(string_agg(t::text, '|' order by t::text)), '') from ${table} t`)] as const)).then(rows => Object.fromEntries(rows) as Record<string, string>)

// A digest of each row, so that rows which the server adds meanwhile are told from rows that changed or went.
const digestsOf = (tables: string[]) =>
  Promise.all(tables.map(async table => [table, (await query(`select md5(t::text) from ${table} t`)).split("\n").filter(Boolean)] as const)).then(rows => Object.fromEntries(rows) as Record<string, string[]>)

const { browser, used, forget } = createBrowsers(BASE, DOUBLES)
const ana = browser()
const ben = browser()

async function restart(): Promise<void> {
  await compose("restart", "app")
  await compose("up", "--detach", "--no-build", "--wait")
}
// As a crash or a loss of power: nothing in the process gets a chance to end.
async function kill(): Promise<void> {
  await compose("kill", "app")
}
const product = completeness({ ana, ben, browser, check, equal, holds, until, query, rowsOf, restart, kill, calls, control: async path => (await fetch(`${DOUBLES}/control/${path}`)).json() })

async function publishedFinding(viewer: Browser, except: string[] = []) {
  return until("a published finding", async () => {
    await skipQuietWindow()
    const { items } = await viewer.call("listFindings")
    return items.find(({ id }) => !except.includes(id))
  })
}

async function fresh(): Promise<void> {
  await check("1", "docker compose up --build --wait on an empty volume", async () => {
    await compose("up", "--build", "--detach", "--wait")
    const report = (await (await fetch(`${BASE}/readyz`)).json()) as { ready: boolean; auth: { state: string } }
    equal("the report", [report.ready, report.auth.state], [true, "setup_required"])
  })
  await firstSetup()
  await signingIn()
  await settings()
  await sources()
  await cognition()
  await product.evidence(ticketId, laterId)
  await product.discovery(ticketId)
  await product.inbox(ticketId)
  await product.assistant()
  await product.measurement()
  await product.preferences()
  await persistence()
  await dynamicSettings()
  await pausing()
  await product.recovery()
  await frontend()
  await product.audit()
  await product.isolation()
  await leaving()
  await configuration()
}

const setupCode = async (...options: string[]) => (await compose("exec", "-T", "app", "bun", "dist/main.js", "setup-code", ...options)).match(/^Setup code: (\S+)$/m)![1]!
const replaceBy = (value: string) => ({ action: "replace" as const, value })
const staged = (allowedDomain: string, adminEmail: string) => ({ clientId: ACCEPTANCE.clientId, clientSecret: replaceBy(ACCEPTANCE.clientSecret), allowedDomain, adminEmail })

// Scenario A, the first part: from an empty volume to the first Admin.
async function firstSetup(): Promise<void> {
  await check("A1", "before the setup nobody gets in, and only a code from the command line opens it", async () => {
    equal("a sign-in", await browser().signIn("ana"), "/?signInError=setup_required")
    equal("without a code", (await ana.step("saveSetupSignIn", staged(ACCEPTANCE.domain, ACCEPTANCE.admin))).status, 401)
    const { body } = await ana.step("getSetupStatus")
    equal("the installation", [body.initialized, body.codeRedeemed, body.callbackUrl, body.problems], [false, false, `${BASE}/api/auth/google/callback`, []])
    const code = await setupCode()
    equal("the code", (await ana.step("redeemSetupCode", { code })).status, 200)
    equal("the code again", (await browser().step("redeemSetupCode", { code })).status, 403)
  })
  await check("A2", "a client that Google refuses is told, and nobody but the named first Admin finishes the setup", async () => {
    await ana.step("saveSetupSignIn", { ...staged(ACCEPTANCE.domain, ACCEPTANCE.admin), clientSecret: replaceBy("a-wrong-secret") })
    const refused = (await ana.step("testSetupSignIn")).body.outcome
    await ana.step("saveSetupSignIn", staged(ACCEPTANCE.domain, ACCEPTANCE.admin))
    const accepted = (await ana.step("testSetupSignIn")).body.outcome
    holds("two outcomes", refused !== accepted)
    equal("another account", await ana.signIn("ben", "/", "startSetupSignIn"), "/?signInError=wrong_account")
    equal("accounts", await query("select count(*) from members"), "0")
    equal("the way back", await ana.signIn("ana", "/", "startSetupSignIn"), "/")
    const { member } = await ana.call("getSession")
    equal("the first Admin", [member.name, member.role], ["Ana Lopes", "admin"])
    equal("the installation", (await browser().step("getSetupStatus")).body.initialized, true)
    return `${refused}, then ${accepted}`
  })
}

// Scenario A, the second part: what an Admin sets without touching the server.
async function settings(): Promise<void> {
  await check("A3", "an Admin names the workspace and makes a group, and every member sees it", async () => {
    const { version } = await ana.call("getWorkspace")
    await ana.call("updateWorkspace", { body: { expectedVersion: version, name: "Harbor Team" } })
    equal("the name", (await ben.call("getSession")).workspace.name, "Harbor Team")
    const { id } = await ana.call("createGroup", { body: { name: "Platform" } })
    const { member } = await ben.call("getSession")
    await ana.call("addGroupMember", { params: { groupId: id, memberId: member.id } })
    equal("the groups", (await ben.call("listGroups")).items.map(({ name }) => name), ["Platform"])
  })
  await check("A4", "a missing key of the model is told as such, and an Admin tests and stores one without a restart", async () => {
    const before = await ben.call("getStatus")
    equal("before", [before.model.reason, before.model.action?.code], ["model_key_missing", "store_model_key"])
    const { features } = await ana.call("getCapabilities")
    equal("the feature", features.filter(({ id }) => id === "models").map(({ supported, configured }) => [supported, configured]), [["all", false]])
    const params = { provider: "deepseek" }
    equal("a wrong key", (await ana.call("testModelProvider", { params, body: { key: "a-wrong-key" } })).outcome, "refused")
    equal("a right key", (await ana.call("testModelProvider", { params, body: { key: ACCEPTANCE.modelKeys[0] } })).outcome, "listed")
    const at = (baseUrl: string) => ({ params, body: { key: ACCEPTANCE.modelKeys[0], baseUrl } })
    equal("an approved address", (await ana.call("testModelProvider", at("https://api.deepseek.com/approved"))).outcome, "listed")
    for (const address of ["https://api.deepseek.com/other", "http://localhost:3000"]) equal(address, (await ana.refused("testModelProvider", at(address))).code, "invalid_input")
    const { version } = await ana.call("getModelSettings")
    const stored = await ana.call("setModelCredential", { params, body: { expectedVersion: version, credential: replaceBy(ACCEPTANCE.modelKeys[0]) } })
    holds("no key in the answer", !JSON.stringify(stored).includes(ACCEPTANCE.modelKeys[0]))
    equal("model calls", (await calls()).model, 0)
  })
  await check("A5", "an Admin tests and stores the token of GitHub", async () => {
    equal("without one", (await ana.call("testGitHubSettings", { body: {} })).outcome, "not_set")
    equal("a wrong one", (await ana.call("testGitHubSettings", { body: { token: "a-wrong-token" } })).outcome, "refused")
    const { version } = await ana.call("getGitHubSettings")
    await ana.call("updateGitHubSettings", { body: { expectedVersion: version, token: replaceBy(ACCEPTANCE.githubToken) } })
    equal("the stored one", (await ana.call("testGitHubSettings", { body: {} })).outcome, "accepted")
  })
}

// Scenario B.
async function dynamicSettings(): Promise<void> {
  const params = { provider: "deepseek" }
  const read = (name: string) =>
    until(`${name} is read`, async () => {
      const { version } = await ana.call("getDocumentVersion", { params: { document: name, version: 1 } })
      return version.processing.state === "empty" && version
    })
  const lastCall = async () => (await calls()).modelCalls.at(-1)
  // The Provider reads documents. Its calls are the only ones here, because these documents hold no Belief.
  const readOne = async (name: string) => {
    await ana.call("addDocument", { body: { name, content: { text: `Nothing to record in ${name}.\n` } } })
    await read(name)
    return lastCall()
  }
  await check("B1", "another key and another model are used by the next call, without a restart", async () => {
    equal("before", await readOne("first.md"), { key: 0, model: ACCEPTANCE.models[0] })
    const { version } = await ana.call("getModelSettings")
    const keyed = await ana.call("setModelCredential", { params, body: { expectedVersion: version, credential: replaceBy(ACCEPTANCE.modelKeys[1]) } })
    equal("another key", await readOne("second.md"), { key: 1, model: ACCEPTANCE.models[0] })
    await ana.call("updateModelSettings", { body: { expectedVersion: keyed.version, profiles: { other: { provider: "deepseek", model: ACCEPTANCE.models[1], maxRequestBytes: 1_048_576 } }, roles: { provider: "other" } } })
    equal("another model", await readOne("third.md"), { key: 1, model: ACCEPTANCE.models[1] })
    equal("a change of an old version", (await ana.refused("updateModelSettings", { body: { expectedVersion: version, concurrentCalls: 2 } })).code, "conflict")
  })
  await check("B2", "a restart keeps the settings, and the usage is told by model and role", async () => {
    await restart()
    equal("after the restart", await readOne("fourth.md"), { key: 1, model: ACCEPTANCE.models[1] })
    const usage: ModelUsageReport = await ana.call("getModelUsage")
    const text = JSON.stringify(usage)
    holds("both profiles", text.includes('"other"') && text.includes('"extraction"'))
    const { version } = await ana.call("getModelSettings")
    await ana.call("resetModelSettings", { body: { expectedVersion: version } })
    equal("after a reset, which keeps the key", await readOne("fifth.md"), { key: 1, model: ACCEPTANCE.models[0] })
    const { items } = await ana.call("listSettingsChanges", { query: { area: "models" } })
    holds("the names of the changes", items.length >= 4 && !JSON.stringify(items).includes(ACCEPTANCE.modelKeys[1]))
  })
}

// Scenario C.
async function pausing(): Promise<void> {
  const document = "during-the-pause.md"
  const waits = async () => {
    const { items } = await ana.call("listTasks", { query: { state: "pending" } })
    return items.map(({ kind, waitsFor }) => `${kind} ${waitsFor}`).toSorted()
  }
  let held = 0
  await check("C1", "a pause stops every paid call, and what comes in is accepted and waits", async () => {
    await until("nothing runs", async () => (await ana.call("listTasks", { query: { state: "running" } })).total === 0)
    equal("a Member", (await ben.refused("pausePaidCalls", { body: {} })).code, "forbidden")
    equal("the pause", (await ana.call("pausePaidCalls", { body: { reason: "Acceptance run" } })).isPaused, true)
    held = (await calls()).model
    await ana.call("addDocument", { body: { name: document, content: { text: "Nothing to record here either.\n" } } })
    await fetch(`${DOUBLES}/control/merge/uncovered`)
    await ana.call("triggerWork", { body: { kind: "collection" } })
    const waiting = await until("both wait", async () => {
      const found = await waits()
      return found.includes("document paused") && found.includes("pull_request paused") && found
    })
    equal("a triggered investigation", (await ana.refused("triggerWork", { body: { kind: "investigation" } })).code, "conflict")
    equal("the status of every member", (await ben.call("getStatus")).documents.reason, "paused")
    await Bun.sleep(8_000)
    equal("model calls", (await calls()).model, held)
    return waiting.join(", ")
  })
  await check("C2", "neither a restart nor other settings end the pause", async () => {
    await restart()
    const { version } = await ana.call("getModelSettings")
    await ana.call("setModelCredential", { params: { provider: "deepseek" }, body: { expectedVersion: version, credential: replaceBy(ACCEPTANCE.modelKeys[0]) } })
    await Bun.sleep(8_000)
    const { paidCalls } = await ana.call("getRuntime")
    equal("the pause", [paidCalls.isPaused, paidCalls.reason], [true, "Acceptance run"])
    equal("model calls", (await calls()).model, held)
  })
  await check("C3", "resuming works all of it off, each once", async () => {
    await ana.call("resumePaidCalls", { body: {} })
    await until("everything is read", async () => {
      const [{ version }, { pullRequests }] = await Promise.all([ana.call("getDocumentVersion", { params: { document, version: 1 } }), ana.call("getRepository", { params: REPOSITORY })])
      return version.processing.state === "empty" && pullRequests.pending === 0
    })
    const { model, github } = await calls()
    equal("one call for each input", model - held, 2)
    equal("reads of the diff", github[`example/harbor#${PULL_REQUESTS.uncovered.number}`], 1)
    await restart()
    await Bun.sleep(8_000)
    equal("after another restart", (await calls()).model, model)
  })
}

// The operations that only answered 501 before #113.
const ONCE_PLANNED = ["getBeliefGraph", "getBeliefImpact", "getAnalyticsOverview", "getTicketTrends", "getBeliefTrends", "getSourceStatistics", "getTopicDistribution", "getRunStatistics", "getUsageStatistics", "discover", "suggest", "listRelated", "listConversations", "createConversation", "getConversation", "deleteConversation", "askAssistant", "stopAnswer", "listNotifications", "countUnreadNotifications", "markNotificationRead", "markAllNotificationsRead", "getNotificationPreferences", "updateNotificationPreferences", "getPreferences", "updatePreferences", "listSavedFilters", "createSavedFilter", "updateSavedFilter", "deleteSavedFilter"] as const satisfies (keyof ApiOperations)[]

// Scenarios E and F: every operation as somebody who may not call it, and those that were planned as somebody who may.
async function frontend(): Promise<void> {
  const names = Object.keys(API_OPERATIONS) as (keyof ApiOperations)[]
  const outcomeOf = async (name: keyof ApiOperations, cookie: string | undefined) => {
    const request = requestOf(name, BASE)
    const headers = { ...Object.fromEntries(request.headers), ...(cookie && { Cookie: `beliefloop_session=${cookie}` }), ...(request.method !== HttpMethod.Get && { Origin: BASE }) }
    const response = await fetch(new Request(request, { headers }))
    return { status: response.status, body: await response.json(), mode: response.headers.get("X-Execution-Mode") }
  }
  await check("E", "nothing is planned any more, and what was planned before answers live and never with an example", async () => {
    equal("planned", names.filter(name => !([ImplementationStatus.Implemented] as string[]).includes(API_OPERATIONS[name].status)), [])
    const { features } = await ana.call("getCapabilities")
    equal("what the capabilities call planned", features.flatMap(({ plannedOperations }) => plannedOperations), [])
    const alex = browser()
    await alex.signIn("alex")
    const outcomes: Record<number, number> = {}
    for (const name of ONCE_PLANNED) {
      const { status, body, mode } = await outcomeOf(name, alex.session())
      holds(`${name} answers with ${status}`, [200, 404].includes(status) && mode === "live")
      // The records of the examples do not exist here, so nothing of them can be found.
      // Only what a person who chose nothing has is the same everywhere. G and D check these two with other values.
      const isDefault = name === "getNotificationPreferences" || name === "getPreferences"
      if (API_OPERATIONS[name].method === HttpMethod.Get && !isDefault) holds(`${name} is no example`, !Bun.deepEquals(body, (EXAMPLES[name] as { response?: unknown }).response))
      outcomes[status] = (outcomes[status] ?? 0) + 1
    }
    return `${ONCE_PLANNED.length} operations: ${Object.entries(outcomes).map(([status, times]) => `${times} × ${status}`).join(", ")}`
  })
  await check("F1", "without a session every operation is refused, and a Member is refused every administration", async () => {
    for (const name of names) equal(name, (await outcomeOf(name, undefined)).status, 401)
    const administration = names.filter(name => API_OPERATIONS[name].access === "admin")
    for (const name of administration) equal(name, (await outcomeOf(name, ben.session())).status, 403)
    return `${names.length} and ${administration.length} operations`
  })
  await check("F2", "an invalid input and a change of an old version change nothing", async () => {
    const before = await rowsOf(["settings"])
    const { version } = await ana.call("getWorkspace")
    equal("an old version", (await ana.refused("updateWorkspace", { body: { expectedVersion: version - 1, name: "Too late" } })).code, "conflict")
    equal("an empty name", (await ana.refused("updateWorkspace", { body: { expectedVersion: version, name: "" } })).code, "invalid_input")
    const { version: current, values: found } = await ana.call("getRuntimeSettings")
    equal("a wrong limit", (await ana.refused("updateRuntimeSettings", { body: { expectedVersion: current, values: { ...found, collection: { everyMinutes: 0 } } } })).code, "invalid_input")
    equal("the rows", await rowsOf(["settings"]), before)
  })
}

async function signingIn(): Promise<void> {
  await check("2", "without a session every business request is refused", async () => {
    const paths = ["/api/session", "/api/findings", "/api/beliefs", "/api/members", "/api/documents", "/api/status", "/api/setup", "/api/me"]
    for (const path of paths) equal(path, await statusOf(path, { headers: { "X-Member-Id": "alex" } }), 401)
    equal("a write", await statusOf("/api/documents", { method: "POST", body: "{}", headers: { "Content-Type": "application/json", "X-Member-Id": "alex" } }), 401)
    return `${paths.length + 1} requests, also with X-Member-Id`
  })
  await check("3", "another domain, a private account and an unverified address get in nowhere", async () => {
    for (const [person, code] of [["stranger", "domain_not_allowed"], ["private", "domain_not_allowed"], ["unverified", "email_not_verified"]] as const) {
      const visitor = browser()
      equal(person, await visitor.signIn(person, "/harness?view=inbox"), `/harness?view=inbox&signInError=${code}`)
      equal("the session", (await visitor.refused("getSession")).code, "unauthenticated")
    }
    equal("accounts beside the first Admin", await query("select count(*) from members"), "1")
  })
  await check("4", "a valid identity is accepted and returns to where it started", async () => {
    equal("the way back", await ben.signIn("ben", "/harness"), "/harness")
    const { member, authentication, mode } = await ben.call("getSession")
    equal("the session", [member.name, member.role, authentication, mode], ["Ben Roth", "member", "google", "live"])
  })
  await check("5", "the first sign-in registers the account", async () => {
    equal("accounts", await query("select count(*) from members"), "2")
    const { member, googleName } = await ben.call("getProfile")
    equal("the profile", [member.email, googleName], ["ben@example.com", "Ben Roth"])
  })
  await check("6", "a second sign-in finds the same account", async () => {
    const again = browser()
    await again.signIn("ben")
    equal("the member", (await again.call("getSession")).member.id, (await ben.call("getSession")).member.id)
    equal("accounts", await query("select count(*) from members"), "2")
  })
  await check("7", "the first Admin signs in again as everybody does, and stays one", async () => {
    await ana.signIn("ana")
    const { member, permissions } = await ana.call("getSession")
    equal("the role", member.role, "admin")
    return permissions.join(", ")
  })
  await check("8", "both people are in the directory, one of them a Member", async () => {
    const { members } = await ben.call("listMembers")
    equal("the directory", members.map(({ name, role }) => `${name} ${role}`).toSorted(), ["Ana Lopes admin", "Ben Roth member"])
  })
  await check("9", "a member edits the own profile, and the next sign-in keeps it", async () => {
    await ben.call("updateProfile", { body: { displayName: "Benno Roth", title: "Platform engineer" } })
    await ben.signIn("ben")
    const { member, googleName } = await ben.call("getProfile")
    equal("the profile", [member.name, member.title, googleName], ["Benno Roth", "Platform engineer", "Ben Roth"])
  })
  await check("10", "a Member is refused every administration", async () => {
    const content = { text: "Not allowed" }
    const self = (await ben.call("getSession")).member.id
    const attempts = [
      ben.refused("addDocument", { body: { name: "x.md", content } }),
      ben.refused("previewDocument", { body: { name: "x.md", content } }),
      ben.refused("addRepository", { body: { repository: "example/harbor" } }),
      ben.refused("updateMember", { params: { memberId: self }, body: { role: "admin" } }),
      ben.refused("completeSetup"),
    ]
    for (const { code } of await Promise.all(attempts)) equal("the refusal", code, "forbidden")
    equal("another origin", (await ana.refused("addRepository", { body: { repository: "example/harbor" } }, { Origin: "https://evil.example.com" })).code, "forbidden")
    equal("repositories", (await ana.call("listRepositories")).repositories.length, 0)
    return `${attempts.length} operations, and a write from another origin`
  })
}

async function sources(): Promise<void> {
  await check("11a", "the setup of the empty workspace says what is missing, and cannot be completed yet", async () => {
    const setup = await ben.call("getSetup")
    equal("the setup of a Member", [setup.completedAt, setup.canComplete, setup.completionBlock], [null, false, "not_admin"])
    equal("the setup of the Admin", (await ana.call("getSetup")).completionBlock, "no_input")
    equal("the refusal", (await ana.refused("completeSetup")).code, "conflict")
    const { github, documents, model } = await ben.call("getStatus")
    equal("the status", [github.reason, documents.reason, model.reason], ["nothing_added", "nothing_added", "never_called"])
    return `outstanding: ${setup.outstanding.join(", ")}`
  })
  await check("12", "an Admin previews and submits the guidance document, and it is read", async () => {
    const { name, text } = DOCUMENTS.rule
    const preview = await ana.call("previewDocument", { body: { name, content: { text } } })
    equal("the preview", preview.text, text)
    await ana.call("addDocument", { body: { name, guidance: true, content: { text } } })
    const { version, admitted } = await until("the document is processed", async () => {
      const read = await ben.call("getDocumentVersion", { params: { document: name, version: 1 } })
      return read.version.processing.state === "admitted" && read
    })
    return `${version.beliefCount} Beliefs, ${admitted.sources.length} source`
  })
  await check("13", "two repositories are subscribed, a duplicate in another case is none, and a missing one says so", async () => {
    await ana.call("addRepository", { body: { repository: "example/harbor" } })
    await ana.call("addRepository", { body: { repository: "example/lighthouse" } })
    await ana.refused("addRepository", { body: { repository: "Example/Harbor" } }).catch(() => undefined)
    equal("subscriptions", (await ben.call("listRepositories")).repositories.map(({ repository }) => repository).toSorted(), ["example/harbor", "example/lighthouse"])
    const missing = await ana.call("addRepository", { body: { repository: "example/unknown" } })
    equal("access", missing.access.status, "not_found")
    await ana.call("setRepository", { params: { owner: "example", name: "unknown" }, body: { enabled: false } })
  })
  await check("14", "earlier pull requests come only with a backfill, and a second one repeats nothing", async () => {
    await until("the first synchronization ends", async () => (await ana.call("getRepository", { params: REPOSITORY })).lastSyncedAt)
    equal("collected before", (await ana.call("listPullRequests", { params: REPOSITORY })).total, 0)
    for (const params of [REPOSITORY, SECOND]) await ana.call("backfillRepository", { params, body: { since: "2026-03-01T00:00:00.000Z" } })
    const settled = async () => {
      const views = await Promise.all([REPOSITORY, SECOND].map(params => ana.call("getRepository", { params })))
      return views.every(({ backfill, pullRequests }) => backfill?.finishedAt && pullRequests.pending === 0 && pullRequests.admitted + pullRequests.empty === 1) && views
    }
    const [first, second] = await until("both backfills end", settled)
    equal("what they brought", [first!.pullRequests.admitted, second!.pullRequests.empty], [1, 1])
    const before = await calls()
    await ana.call("backfillRepository", { params: REPOSITORY, body: { since: "2026-02-01T00:00:00.000Z" } })
    await until("the second backfill ends", async () => {
      const { backfill } = await ana.call("getRepository", { params: REPOSITORY })
      return backfill?.since === "2026-02-01T00:00:00.000Z" && backfill.finishedAt
    })
    equal("diffs that were read", (await calls()).github, before.github)
    return "one admitted, one empty"
  })
  await product.repositories()
  await check("15", "a person who did not do it sees how far the processing got", async () => {
    const { github, model, pullRequests, investigation } = await ben.call("getStatus")
    const { items } = await ben.call("listPullRequests", { params: REPOSITORY })
    equal("the pull request", items.map(({ number, processing }) => [number, processing.state]), [[41, "admitted"]])
    equal("the counts", [github.repositories.connected, pullRequests.counts.admitted, pullRequests.counts.empty], [2, 1, 1])
    equal("the model", model.reason, "last_call_succeeded")
    return `github ${github.state}, pull requests ${pullRequests.state}, investigation ${investigation.state}`
  })
  await check("11b", "an Admin completes the setup once, and a new member finds it done", async () => {
    const [one, two] = await Promise.all([ana.call("completeSetup"), ana.call("completeSetup")])
    equal("one moment", one.completedAt, two.completedAt)
    const alex = browser()
    await alex.signIn("alex")
    const session = await alex.call("getSession")
    equal("the session", [session.setupCompletedAt, session.onboardedAt, session.member.role], [one.completedAt, null, "member"])
    await alex.call("acknowledgeOnboarding")
    holds("the acknowledgement", (await alex.call("getSession")).onboardedAt)
    equal("the welcome of Ben", (await ben.call("getSession")).onboardedAt, null)
  })
}

let ticketId = ""
let laterId = ""
async function cognition(): Promise<void> {
  await check("16", "the change is investigated, and its finding reaches both people with its evidence", async () => {
    const finding = await publishedFinding(ben)
    ticketId = finding.id
    const ticket = await ana.call("getTicket", { params: { ticketId } })
    const [cited] = ticket.cited.flatMap(({ sources }) => sources)
    const { lines } = await ana.call("getSourceFragment", { params: { sourceId: cited!.ref.source_id }, query: { locator: cited!.ref.locator } })
    holds("a cited line", lines.some(({ isCited }) => isCited))
    await ana.call("markFindings", { body: { ticketIds: [ticketId], read: true } })
    equal("read by each", [(await ana.call("countFindings")).unread, (await ben.call("countFindings")).unread], [0, 1])
    return finding.question
  })
  await check("17", "comments carry the account that wrote them", async () => {
    const [{ member: a }, { member: b }] = await Promise.all([ana.call("getSession"), ben.call("getSession")])
    await ben.call("addComment", { params: { ticketId }, body: { text: "The scanner reads files from the web editor as a stream now.", mentions: [a.id] } })
    await ana.call("addComment", { params: { ticketId }, body: { text: "Then the web editor may differ." } })
    const { discussion } = await ana.call("getTicket", { params: { ticketId } })
    equal("the speakers", discussion.map(({ speaker, mentions }) => [speaker.id, (mentions ?? []).map(({ id }) => id)]), [[b.id, [a.id]], [a.id, []]])
  })
  await check("18", "a Member resolves, and the resolution names that account for good", async () => {
    const { member } = await ben.call("getSession")
    await ben.call("resolveTicket", { params: { ticketId }, body: { conclusion: CONCLUSIONS.scoped.text } })
    const { resolution, canComment } = await ana.call("getTicket", { params: { ticketId } })
    equal("the resolution", [resolution!.resolver.id, canComment], [member.id, false])
    equal("a second one", (await ana.refused("resolveTicket", { params: { ticketId }, body: { conclusion: "Another" } })).code, "conflict")
    equal("a late comment", (await ana.refused("addComment", { params: { ticketId }, body: { text: "Late" } })).code, "conflict")
  })
  await check("19", "exactly one frozen snapshot goes to the Human Provider, and a later question rests on it", async () => {
    const processing = await until("the conclusion is processed", async () => {
      const { resolution } = await ana.call("getTicket", { params: { ticketId } })
      return resolution!.processing.state === "admitted" && resolution!.processing
    })
    equal("captures", processing.sources.length, 1)
    const { lines } = await ben.call("getSourceFragment", { params: { sourceId: processing.sources[0]!.source_id } })
    const text = lines.map(({ text }) => text).join("\n")
    holds("the whole discussion", ["as a stream now", "may differ", CONCLUSIONS.scoped.text, (await ben.call("getSession")).member.id].every(part => text.includes(part)))
    await fetch(`${DOUBLES}/control/merge/mobileLimit`)
    await ana.call("syncRepository", { params: REPOSITORY })
    const later = await publishedFinding(ana, [ticketId])
    laterId = later.id
    const { premises } = await ana.call("getTicket", { params: { ticketId: later.id } })
    const answers = processing.beliefs.map(({ ref }) => ref.belief_id)
    holds("the answer among the premises", premises.some(({ belief_id }) => answers.includes(belief_id)))
    return `${processing.beliefs.length} asserted Beliefs, reused in “${later.question}”`
  })
}

const HISTORY = ["audit_events", "notification_events", "notifications", "members", "tickets", "ticket_turns", "ticket_resolutions", "ticket_receipts", "belief_revisions", "sources", "workspace_setups", "member_onboardings", "settings", "settings_changes", "groups", "group_members"]
async function persistence(): Promise<void> {
  await check("20", "a restart keeps accounts, sessions, setup and history", async () => {
    const [before, asked] = [await rowsOf(HISTORY), await calls()]
    await restart()
    equal("the rows", await rowsOf(HISTORY), before)
    equal("the same session", (await ben.call("getSession")).member.name, "Benno Roth")
    holds("the Ticket", (await ben.call("getTicket", { params: { ticketId } })).resolution)
    equal("diffs that were read", (await calls()).github, asked.github)
  })
}

// Last of the checks that need Ben.
async function leaving(): Promise<void> {
  await check("21", "signing out and disabling an account end its sessions", async () => {
    const other = browser()
    await other.signIn("ben")
    const stolen = other.session()!
    equal("the sign-out", await other.signOut(), 204)
    equal("the old cookie", await statusOf("/api/session", { headers: { Cookie: `beliefloop_session=${stolen}` } }), 401)
    const { member } = await ben.call("getSession")
    await ana.call("updateMember", { params: { memberId: member.id }, body: { isActive: false } })
    equal("the session of Ben", (await ben.refused("getSession")).code, "unauthenticated")
    equal("a new sign-in", await ben.signIn("ben"), "/?signInError=account_disabled")
    equal("the last Admin", (await ana.refused("updateMember", { params: { memberId: (await ana.call("getSession")).member.id }, body: { role: "member" } })).code, "conflict")
    equal("the history", (await ana.call("getTicket", { params: { ticketId } })).resolution!.resolver.id, member.id)
  })
}

// Starts the same image and volume with other settings of the deployment.
const restartWith = (changes: Record<string, string>, ...options: string[]) => run(["docker", "compose", "up", "--detach", "--no-build", ...options, "app"], changes)
const authProblems = async () => {
  const response = await fetch(`${BASE}/readyz`)
  return response.status === 503 && ((await response.json()) as { auth: { problems: string[] } }).auth.problems
}

async function configuration(): Promise<void> {
  // The sign-in that fails here is recorded, and nothing else.
  const WAITING = [...HISTORY.filter(table => table !== "audit_events"), "commits", "intake_deliveries", "intake_repositories", "intake_pull_requests", "seeds", "dispatches", "candidates", "trace_events"]
  const { name, text } = DOCUMENTS.exception
  const storeKey = async (credential: { action: "clear" } | ReturnType<typeof replaceBy>) => {
    const { version } = await ana.call("getModelSettings")
    await ana.call("setModelCredential", { params: { provider: "deepseek" }, body: { expectedVersion: version, credential } })
  }
  const inputs = "select id || attempts from intake_deliveries order by 1"
  await check("24", "without a way to sign in nothing outside is asked, and everything that waits stays", async () => {
    // Without a key of the model the server takes input and reads none of it. The environment does not bring the key back.
    await storeKey({ action: "clear" })
    await restartWith({ DEEPSEEK_API_KEY: ACCEPTANCE.modelKeys[0] }, "--wait")
    await ana.call("addDocument", { body: { name, content: { text } } })
    await fetch(`${DOUBLES}/control/merge/importLimit`)
    await ana.call("syncRepository", { params: REPOSITORY })
    await until("the pull request is found", async () => (await ana.call("getRepository", { params: REPOSITORY })).pullRequests.pending === 1)
    await ana.call("resolveTicket", { params: { ticketId: laterId }, body: { conclusion: CONCLUSIONS.empty.text } })
    equal("the status", (await ana.call("getStatus")).model.reason, "model_key_missing")
    await compose("stop", "app")
    const [before, asked, audited] = [await rowsOf(WAITING), await calls(), (await digestsOf(["audit_events"])).audit_events!]
    // Under another key no stored secret can be read, that of the client at Google included. Nobody gets in any more, and
    // whoever has a session keeps it.
    await restartWith({ SETTINGS_ENCRYPTION_KEY: "another-settings-key-of-32-characters" })
    const [problem] = await until("the server answers", authProblems)
    holds(problem!, problem!.includes("SETTINGS_ENCRYPTION_KEY"))
    await Bun.sleep(15_000)
    equal("without a session", await statusOf("/api/session"), 401)
    equal("a new sign-in", await browser().signIn("ana"), "/?signInError=failed")
    equal("what the Admin sees", (await ana.call("getSignInSettings")).clientSecret, { isSet: false, isReadable: false })
    // Without a setting of the deployment nothing is answered.
    await restartWith({ SESSION_SECRET: "" })
    await until("the server names the setting", async () => ((await authProblems()) || []).some(each => each.includes("SESSION_SECRET")))
    for (const path of ["/api/session", "/api/findings", "/api/auth/google/login"]) equal(path, await statusOf(path), 503)
    equal("requests to GitHub and the model", await calls(), asked)
    equal("the rows", await rowsOf(WAITING), before)
    const after = (await digestsOf(["audit_events"])).audit_events!
    equal("the audit log", [audited.filter(row => !after.includes(row)).length, after.length - audited.length], [0, 1])
    return `15 seconds, ${WAITING.length} tables unchanged, still ${asked.model} model calls and ${asked.githubRequests} requests to GitHub`
  })
  await check("25", "the corrected start and a new key work all of it off, once", async () => {
    const captures = () => query("select count(*) from sources").then(Number)
    const [earlier, before] = [await captures(), await calls()]
    await restartWith({}, "--wait")
    await storeKey(replaceBy(ACCEPTANCE.modelKeys[0]))
    await until("the inputs are read", async () => {
      const [document, repository, ticket] = await Promise.all([ana.call("getDocumentVersion", { params: { document: name, version: 1 } }), ana.call("getRepository", { params: REPOSITORY }), ana.call("getTicket", { params: { ticketId: laterId } })])
      return document.version.processing.settledAt && repository.pullRequests.pending === 0 && ticket.resolution!.processing.state === "empty"
    })
    const [read, settled] = [await calls(), await query(inputs)]
    const { repository, number } = PULL_REQUESTS.importLimit
    const reads = ({ github }: typeof read) => github[`${repository}#${number}`] ?? 0
    // Once at the start without the key, which halts the work and uses up no attempt, and once with it.
    equal("diffs that were read", reads(read) - reads(before), 2)
    equal("attempts of each input", await query("select distinct attempts from intake_deliveries where id not in ('document/during-an-outage.md/1', 'document/during-a-crash.md/1')"), "1")
    // The simulated model finds nothing to record in the document and in the pull request. That is no failure.
    const { version } = await ana.call("getDocumentVersion", { params: { document: name, version: 1 } })
    const { pullRequests } = await ana.call("getRepository", { params: REPOSITORY })
    equal("the results", [version.processing.state, version.processing.failure, pullRequests.failed], ["empty", null, 0])
    const added = (await captures()) - earlier
    await restartWith({}, "--wait", "--force-recreate")
    await Bun.sleep(8_000)
    equal("read again", [await query(inputs), (await captures()) - earlier, (await calls()).github], [settled, added, read.github])
    return "one attempt for each input, and nothing of it again after another restart"
  })
  const recover = async (domain: string, address: string, person: "stranger" | "alex") => {
    const visitor = browser()
    equal("the code", (await visitor.step("redeemSetupCode", { code: await setupCode("--recover") })).status, 200)
    await visitor.step("saveSetupSignIn", staged(domain, address))
    equal("the way back", await visitor.signIn(person, "/", "startSetupSignIn"), "/")
    equal("the role", (await visitor.call("getSession")).member.role, "admin")
    return visitor
  }
  await check("26a", "the recovery moves the installation to another domain, which signs everybody else out", async () => {
    const sam = await recover("example.org", "sam@example.org", "stranger")
    equal("sessions", await query("select count(*) from member_sessions"), "1")
    equal("the session of the earlier Admin", (await ana.refused("getSession")).code, "unauthenticated")
    equal("a new sign-in", await browser().signIn("ana"), "/?signInError=domain_not_allowed")
    const guest = browser()
    await guest.signIn("guest")
    equal("the role of the next one", (await guest.call("getSession")).member.role, "member")
    // What the earlier people wrote stays under their names.
    equal("the history", (await sam.call("getTicket", { params: { ticketId } })).resolution!.resolver.id, await query("select id from members where email = 'ben@example.com'"))
    const { version } = await sam.call("getModelSettings")
    holds("the other settings", version > 1)
  })
  await check("26b", "going back revives no session, and makes the named Member an Admin", async () => {
    equal("before", await query("select role from members where email = 'alex@example.com'"), "member")
    await recover(ACCEPTANCE.domain, "alex@example.com", "alex")
    equal("the earlier session", (await ana.refused("getSession")).code, "unauthenticated")
    await ana.signIn("ana")
    equal("the role", (await ana.call("getSession")).member.role, "admin")
    equal("accounts with this address", await query("select count(*) from members where email = 'ana@example.com'"), "1")
  })
}

// What an earlier version wrote, over its own API, as two people. Before accounts existed they were preset members.
let hasAccounts = false
let people: [string, string] = ["alex", "robin"]
async function seedBefore(): Promise<void> {
  hasAccounts = (await statusOf("/api/session", { headers: { "X-Member-Id": "alex" } })) === 401
  if (hasAccounts) {
    await ana.signIn("ana")
    await ben.signIn("ben")
    const [a, b] = await Promise.all([ana, ben].map(async each => (await each.raw("GET", "/api/session")).member.id as string))
    people = [a!, b!]
  }
  const as = async (memberId: string, method: string, path: string, body?: object) => {
    if (hasAccounts) return (memberId === "alex" ? ana : ben).raw(method, path, body)
    const response = await fetch(`${BASE}${path}`, { method, headers: { "X-Member-Id": memberId, "Content-Type": "application/json" }, ...(body && { body: JSON.stringify(body) }) })
    const answer = (await response.json()) as any
    if (!response.ok) throw new Error(`The earlier version answered ${path} with ${response.status}: ${JSON.stringify(answer)}`)
    return answer
  }
  await as("alex", "POST", "/api/documents", { name: DOCUMENTS.rule.name, guidance: true, content: { text: DOCUMENTS.rule.text } })
  await until("the document is read", async () => (await as("alex", "GET", `/api/documents/${DOCUMENTS.rule.name}`)).versions[0].processing.state === "admitted")
  await as("alex", "POST", "/api/integrations/github/repositories", { repository: "example/harbor" })
  await as("alex", "POST", "/api/integrations/github/repositories/example/harbor/backfill", { since: "2026-03-01T00:00:00.000Z" })
  const finding = await until("the finding of the earlier version", async () => {
    await skipQuietWindow()
    return (await as("alex", "GET", "/api/findings")).items[0]
  })
  ticketId = finding.id
  await as("alex", "PUT", "/api/findings/read", { ticketIds: [ticketId], read: true })
  await as("alex", "POST", `/api/tickets/${ticketId}/comments`, { text: "Written before the upgrade.", mentions: [people[1]] })
  await as("robin", "POST", `/api/tickets/${ticketId}/resolution`, { conclusion: CONCLUSIONS.scoped.text })
  await until("the answer is read", async () => (await as("robin", "GET", `/api/tickets/${ticketId}`)).resolution.processing.state === "admitted")
}

async function upgrade(): Promise<void> {
  let before: Record<string, string[]> = {}
  let asked = await Promise.resolve({ model: 0, asked: {} as Record<string, number>, github: {} as Record<string, number>, githubRequests: 0, githubWithToken: 0, modelCalls: [] as { key: number; model: string }[], waiting: 0 })
  const KEPT = ["tickets", "ticket_turns", "ticket_resolutions", "ticket_receipts", "belief_revisions", "belief_heads", "sources", "commits", "trace_events", "intake_document_versions"]
  await check("U1", "the earlier version runs on a new volume and leaves data of two people", async () => {
    await run(["docker", "tag", values.from!, IMAGE])
    await compose("up", "--detach", "--no-build", "--wait")
    await seedBefore()
    // Whatever still works in the background ends before the rows are compared.
    await until("nothing runs", async () => {
      const now = JSON.stringify(await calls())
      await Bun.sleep(5000)
      return JSON.stringify(await calls()) === now
    })
    await compose("stop", "app")
    ;[before, asked] = [await digestsOf(KEPT), await calls()]
    forget()
    return `${hasAccounts ? "with accounts" : "with preset members"}, ${ticketId}`
  })
  await check("22a", "docker compose up --build --wait upgrades the volume, and no recorded row changes", async () => {
    await compose("up", "--build", "--detach", "--wait")
    const after = await digestsOf(KEPT)
    holds("earlier rows", KEPT.every(table => before[table]?.length))
    for (const table of KEPT) equal(`rows of ${table} that changed or went`, before[table]!.filter(row => !after[table]!.includes(row)).length, 0)
    // The new version works on, for example on a check that the stop had cut off.
    return KEPT.map(table => `${table} ${before[table]!.length}${after[table]!.length > before[table]!.length ? ` (and ${after[table]!.length - before[table]!.length} new)` : ""}`).join(", ")
  })
  await check("2", "the preset members are no way in", async () => {
    for (const memberId of ["alex", "robin"]) equal(memberId, await statusOf("/api/session", { headers: { "X-Member-Id": memberId } }), 401)
  })
  await check("22b", "earlier evidence, discussion and answer resolve, and no account takes them over", async () => {
    // A session of the earlier version goes on.
    if (hasAccounts) equal("the session", (await ana.call("getSession")).member.id, people[0])
    else await ana.signIn("ana")
    const alex = browser()
    await alex.signIn("alex")
    const ticket = await ana.call("getTicket", { params: { ticketId } })
    equal("who spoke", [ticket.discussion[0]!.speaker.id, ticket.resolution!.resolver.id], people)
    const { members, historical } = await ana.call("listMembers")
    equal("the names of the past", historical.map(({ id }) => id).toSorted(), hasAccounts ? [] : ["alex", "robin"])
    const account = members.find(({ name }) => name === "Alex Chen")!
    holds("an ID of its own", account.id !== "alex")
    // The preset Alex had read the finding. The account has not.
    equal("read state", (await alex.call("getTicket", { params: { ticketId } })).finding.isRead, false)
    const cited = ticket.cited.flatMap(({ sources }) => sources)
    for (const { ref } of cited) holds(ref.source_id, (await ana.call("getSourceFragment", { params: { sourceId: ref.source_id }, query: ref.locator ? { locator: ref.locator } : {} })).lines.length)
    const trace = await ana.call("getTicketTrace", { params: { ticketId } })
    return `${cited.length} citations and ${trace.nodes.length} records of the trace`
  })
  await check("11", "the existing data counts for the setup, and nothing is read again", async () => {
    const { steps } = await ana.call("getSetup")
    const states = Object.entries(steps).map(([step, { state }]) => `${step} ${state}`)
    holds("every step is done", states.every(state => state.endsWith(" done")))
    holds("the completion", (await ana.call("completeSetup")).completedAt)
    equal("diffs that were read", (await calls()).github, asked.github)
    return states.join(", ")
  })
  await check("16", "a new change is judged against the earlier answer", async () => {
    await fetch(`${DOUBLES}/control/merge/mobileLimit`)
    await ana.call("syncRepository", { params: REPOSITORY })
    const later = await publishedFinding(ana, [ticketId])
    holds("the reuse", (await ana.call("getTicketTrace", { params: { ticketId } })).reuse.some(({ ticketId: id }) => id === later.id))
    return later.question
  })
  await check("U2", "the environment was taken over once, and the server goes on without it", async () => {
    const { areas } = await ana.call("listSettings")
    const taken = areas.filter(({ origin }) => origin === "environment").map(({ area }) => area)
    equal("the areas", taken.toSorted(), ["github", "models", "sign_in"])
    leaveOut()
    await compose("up", "--detach", "--no-build", "--wait")
    equal("the session", (await ana.call("getSession")).member.role, "admin")
    const back = browser()
    equal("a new sign-in", await back.signIn("ben"), "/")
    const before = await calls()
    await ana.call("addDocument", { body: { name: "after-the-upgrade.md", content: { text: "Nothing to record here.\n" } } })
    await until("the document is read", async () => (await ana.call("getDocumentVersion", { params: { document: "after-the-upgrade.md", version: 1 } })).version.processing.state === "empty")
    equal("the key", (await calls()).modelCalls.at(-1)!.key, 0)
    await ana.call("syncRepository", { params: REPOSITORY })
    await until("GitHub is asked with the token", async () => {
      const now = await calls()
      return now.githubWithToken > before.githubWithToken && now.githubRequests - before.githubRequests === now.githubWithToken - before.githubWithToken
    })
    return taken.join(", ")
  })
}

const started = performance.now()
try {
  await makeCertificates()
  await (isUpgrade ? upgrade() : fresh())
  await check("23", "every answer kept to the contract, and every status stands in the OpenAPI document", async () => {
    const statuses = [...used].map(([name, seen]) => `${name} ${[...seen].toSorted().join("/")}`)
    holds("answers", statuses.length > 5)
    return `${statuses.length} operations`
  })
  await check("log", "no secret, cookie or address stands in the log", async () => {
    const log = await compose("logs", "app")
    for (const secret of [ACCEPTANCE.clientSecret, ACCEPTANCE.sessionSecret, ACCEPTANCE.settingsKey, ...ACCEPTANCE.modelKeys, ACCEPTANCE.githubToken, "ana@example.com", ana.session() ?? "none"]) holds(`${secret.slice(0, 6)}… is absent`, !log.includes(secret))
    return `${log.split("\n").length} lines`
  })
} finally {
  if (results.some(({ isPassed }) => !isPassed)) console.log((await compose("logs", "--tail", "60", "app").catch(() => "")).slice(-6000))
  if (!values.keep) {
    await compose("down", "--volumes", "--timeout", "5").catch(() => undefined)
    await run(["docker", "image", "rm", IMAGE]).catch(() => undefined)
    await rm(tls, { recursive: true, force: true })
  }
}
const failed = results.filter(({ isPassed }) => !isPassed).length
if (values.out) await Bun.write(values.out, `${JSON.stringify({ kind: isUpgrade ? "upgrade" : "fresh", seconds: Math.round((performance.now() - started) / 1000), results }, null, 2)}\n`)
console.log(`${results.length - failed} passed, ${failed} failed in ${Math.round((performance.now() - started) / 1000)} s`)
process.exit(failed === 0 ? 0 : 1)

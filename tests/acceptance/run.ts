import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { CONCLUSIONS, DOCUMENTS, PULL_REQUESTS } from "../../evals/development/scenario"
import { type Browser, createBrowsers } from "./client"
import { ACCEPTANCE } from "./people"

// The integrated acceptance of the Product Foundation. It builds the image, starts it with Docker Compose in a project of
// its own, walks through the product over HTTP as several people, and removes everything again.
//   bun run accept:foundation                          a fresh installation
//   bun run accept:foundation --from <image>           an image of an earlier version writes data first, then this one
//                                                      starts on the same volume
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
  DEEPSEEK_API_KEY: "simulated-key",
  GITHUB_TOKEN: "simulated-github-token",
  BACKGROUND_WORK: "full",
  GOOGLE_CLIENT_ID: ACCEPTANCE.clientId,
  GOOGLE_CLIENT_SECRET: ACCEPTANCE.clientSecret,
  GOOGLE_ALLOWED_DOMAIN: ACCEPTANCE.domain,
  PUBLIC_BASE_URL: BASE,
  SESSION_SECRET: ACCEPTANCE.sessionSecret,
  BOOTSTRAP_ADMIN_EMAIL: ACCEPTANCE.admin,
}

async function run(command: string[], changes: Record<string, string> = {}): Promise<string> {
  const child = Bun.spawn(command, { cwd: ROOT, env: { ...environment, ...changes }, stdout: "pipe", stderr: "pipe" })
  const [output, errors, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  if (code !== 0) throw new Error(`${command.slice(0, 4).join(" ")} ended with ${code}: ${errors.slice(-1500)}`)
  return output
}
const compose = (...command: string[]) => run(["docker", "compose", ...command])
const query = async (text: string) => (await compose("exec", "-T", "db", "psql", "--username", "beliefloop", "--dbname", "beliefloop", "--tuples-only", "--no-align", "--command", text)).trim()

async function makeCertificates(): Promise<void> {
  const names = ["accounts.google.com", "api.github.com", "api.deepseek.com"].map(name => `DNS:${name}`).join(",")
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
const calls = async () => (await (await fetch(`${DOUBLES}/control/calls`)).json()) as { model: number; github: Record<string, number>; githubRequests: number }
// A question waits ten minutes for its review. The run does not.
const skipQuietWindow = () => query("update candidates set quiet_until = now() - interval '1 second' where state = 'waiting'")
const rowsOf = (tables: string[]) =>
  Promise.all(tables.map(async table => [table, await query(`select count(*) || ' ' || coalesce(md5(string_agg(t::text, '|' order by t::text)), '') from ${table} t`)] as const)).then(rows => Object.fromEntries(rows) as Record<string, string>)

// A digest of each row, so that rows which the server adds meanwhile are told from rows that changed or went.
const digestsOf = (tables: string[]) =>
  Promise.all(tables.map(async table => [table, (await query(`select md5(t::text) from ${table} t`)).split("\n").filter(Boolean)] as const)).then(rows => Object.fromEntries(rows) as Record<string, string[]>)

const { browser, used } = createBrowsers(BASE, DOUBLES)
const ana = browser()
const ben = browser()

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
    const report = (await (await fetch(`${BASE}/readyz`)).json()) as { ready: boolean }
    equal("ready", report.ready, true)
  })
  await signingIn()
  await sources()
  await cognition()
  await persistence()
  await configuration()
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
    equal("accounts", await query("select count(*) from members"), "0")
  })
  await check("4", "a valid identity is accepted and returns to where it started", async () => {
    // Ben comes first and must not become an Admin.
    equal("the way back", await ben.signIn("ben", "/harness"), "/harness")
    const { member, authentication, mode } = await ben.call("getSession")
    equal("the session", [member.name, member.role, authentication, mode], ["Ben Roth", "member", "google", "live"])
  })
  await check("5", "the first sign-in registers the account", async () => {
    equal("accounts", await query("select count(*) from members"), "1")
    const { member, googleName } = await ben.call("getProfile")
    equal("the profile", [member.email, googleName], ["ben@example.com", "Ben Roth"])
  })
  await check("6", "a second sign-in finds the same account", async () => {
    const again = browser()
    await again.signIn("ben")
    equal("the member", (await again.call("getSession")).member.id, (await ben.call("getSession")).member.id)
    equal("accounts", await query("select count(*) from members"), "1")
  })
  await check("7", "the configured address becomes the first Admin", async () => {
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

const HISTORY = ["members", "tickets", "ticket_turns", "ticket_resolutions", "ticket_receipts", "belief_revisions", "sources", "workspace_setups", "member_onboardings"]
async function persistence(): Promise<void> {
  await check("20", "a restart keeps accounts, sessions, setup and history", async () => {
    const [before, asked] = [await rowsOf(HISTORY), await calls()]
    await compose("restart", "app")
    await compose("up", "--detach", "--no-build", "--wait")
    equal("the rows", await rowsOf(HISTORY), before)
    equal("the same session", (await ben.call("getSession")).member.name, "Benno Roth")
    holds("the Ticket", (await ben.call("getTicket", { params: { ticketId } })).resolution)
    equal("diffs that were read", (await calls()).github, asked.github)
  })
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

// Starts the same image and volume with other settings.
const restartWith = (changes: Record<string, string>, ...options: string[]) => run(["docker", "compose", "up", "--detach", "--no-build", ...options, "app"], changes)
const authProblems = async () => {
  const response = await fetch(`${BASE}/readyz`)
  return response.status === 503 && ((await response.json()) as { auth: { problems: string[] } }).auth.problems
}

async function configuration(): Promise<void> {
  const WAITING = [...HISTORY, "commits", "intake_deliveries", "intake_repositories", "intake_pull_requests", "seeds", "dispatches", "candidates", "trace_events"]
  const { name, text } = DOCUMENTS.exception
  await check("24", "without a complete sign-in configuration nothing outside is asked and everything that waits stays", async () => {
    // Without a key the server takes input and reads none of it.
    await restartWith({ DEEPSEEK_API_KEY: "" }, "--wait")
    await ana.call("addDocument", { body: { name, content: { text } } })
    await fetch(`${DOUBLES}/control/merge/importLimit`)
    await ana.call("syncRepository", { params: REPOSITORY })
    await until("the pull request is found", async () => (await ana.call("getRepository", { params: REPOSITORY })).pullRequests.pending === 1)
    await ana.call("resolveTicket", { params: { ticketId: laterId }, body: { conclusion: CONCLUSIONS.empty.text } })
    await compose("stop", "app")
    const [before, asked] = [await rowsOf(WAITING), await calls()]
    // With the key, with background work and with two repositories that are due.
    await restartWith({ GOOGLE_ALLOWED_DOMAIN: "" })
    equal("the reason", await until("the server answers", authProblems), ["GOOGLE_ALLOWED_DOMAIN is required"])
    await Bun.sleep(15_000)
    for (const path of ["/api/session", "/api/findings", "/api/auth/google/login"]) equal(path, await statusOf(path), 503)
    equal("requests to GitHub and the model", await calls(), asked)
    equal("the rows", await rowsOf(WAITING), before)
    return `15 seconds, ${WAITING.length} tables unchanged, still ${asked.model} model calls and ${asked.githubRequests} requests to GitHub`
  })
  await check("25", "the corrected start works all of it off, once", async () => {
    const captures = () => query("select count(*) from sources").then(Number)
    const [earlier, before] = [await captures(), await calls()]
    await restartWith({}, "--wait")
    await until("the inputs are read", async () => {
      const [document, repository, ticket] = await Promise.all([ana.call("getDocumentVersion", { params: { document: name, version: 1 } }), ana.call("getRepository", { params: REPOSITORY }), ana.call("getTicket", { params: { ticketId: laterId } })])
      return document.version.processing.settledAt && repository.pullRequests.pending === 0 && ticket.resolution!.processing.state === "empty"
    })
    const [read, settled] = [await calls(), await query("select id || attempts from intake_deliveries order by 1")]
    const { repository, number } = PULL_REQUESTS.importLimit
    const reads = ({ github }: typeof read) => github[`${repository}#${number}`] ?? 0
    equal("diffs that were read", reads(read) - reads(before), 1)
    equal("attempts of each input", await query("select distinct attempts from intake_deliveries"), "1")
    // The simulated model finds nothing to record in the document and in the pull request. That is no failure.
    const { version } = await ana.call("getDocumentVersion", { params: { document: name, version: 1 } })
    const { pullRequests } = await ana.call("getRepository", { params: REPOSITORY })
    equal("the results", [version.processing.state, version.processing.failure, pullRequests.failed], ["empty", null, 0])
    const added = (await captures()) - earlier
    await restartWith({}, "--wait", "--force-recreate")
    await Bun.sleep(8_000)
    equal("read again", [await query("select id || attempts from intake_deliveries order by 1"), (await captures()) - earlier, (await calls()).github], [settled, added, read.github])
    return "one attempt for each input, and nothing of it again after another restart"
  })
  await check("26a", "another domain signs everybody out and needs the address of its first Admin", async () => {
    await restartWith({ GOOGLE_ALLOWED_DOMAIN: "example.org", BOOTSTRAP_ADMIN_EMAIL: "" })
    const [problem] = await until("the server answers", authProblems)
    holds(problem!, problem!.startsWith("BOOTSTRAP_ADMIN_EMAIL is required"))
    equal("sessions", await query("select count(*) from member_sessions"), "0")
    await restartWith({ GOOGLE_ALLOWED_DOMAIN: "example.org", BOOTSTRAP_ADMIN_EMAIL: "sam@example.org" }, "--wait")
    equal("the session of the earlier Admin", (await ana.refused("getSession")).code, "unauthenticated")
    equal("a new sign-in", await browser().signIn("ana"), "/?signInError=domain_not_allowed")
    const [guest, sam] = [browser(), browser()]
    await guest.signIn("guest")
    await sam.signIn("stranger")
    equal("the roles", [(await guest.call("getSession")).member.role, (await sam.call("getSession")).member.role], ["member", "admin"])
    // What the earlier people wrote stays under their names.
    equal("the history", (await sam.call("getTicket", { params: { ticketId } })).resolution!.resolver.id, await query("select id from members where email = 'ben@example.com'"))
    return `with the same volume and SESSION_SECRET, first: ${problem}`
  })
  await check("26b", "going back revives no session, and an Admin who is there needs no address", async () => {
    await restartWith({ BOOTSTRAP_ADMIN_EMAIL: "" }, "--wait")
    equal("the earlier session", (await ana.refused("getSession")).code, "unauthenticated")
    await ana.signIn("ana")
    equal("the role", (await ana.call("getSession")).member.role, "admin")
    equal("accounts with this address", await query("select count(*) from members where email = 'ana@example.com'"), "1")
  })
  await check("27", "the documented recovery makes exactly one account an Admin, and an unknown ID changes nothing", async () => {
    const guide = await Bun.file(join(ROOT, "docs/deployment.md")).text()
    const statement = guide.match(/<<'SQL'\n([\s\S]*?)\n *SQL\n/)?.[1]
    if (!statement) throw new Error("The guide has no such statement")
    const promote = (id: string) => run(["sh", "-c", `docker compose exec -T db psql --username beliefloop --set ON_ERROR_STOP=1 --set id=${id} <<'SQL'\n${statement}\nSQL`])
    const alex = browser()
    await alex.signIn("alex")
    const { member } = await alex.call("getSession")
    equal("before", member.role, "member")
    const before = await query("select id, role from members order by id")
    const refused = await promote("member-unknown").then(() => null, (error: Error) => error.message)
    holds("the refusal", refused?.includes("division by zero"))
    // Ben, whose account is disabled.
    const { resolution } = await ana.call("getTicket", { params: { ticketId } })
    holds("the refusal of a disabled account", await promote(resolution!.resolver.id).then(() => false, () => true))
    equal("the accounts", await query("select id, role from members order by id"), before)
    await promote(member.id)
    equal("after", (await alex.call("getSession")).member.role, "admin")
    equal("the accounts", await query("select id, role from members order by id"), before.replace(`${member.id}|member`, `${member.id}|admin`))
  })
}

// What an earlier version wrote, over its own API, with its preset members.
async function seedBefore(): Promise<void> {
  const as = async (memberId: string, method: string, path: string, body?: object) => {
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
  await as("alex", "POST", `/api/tickets/${ticketId}/comments`, { text: "Written by a preset member.", mentions: ["robin"] })
  await as("robin", "POST", `/api/tickets/${ticketId}/resolution`, { conclusion: CONCLUSIONS.scoped.text })
  await until("the answer is read", async () => (await as("robin", "GET", `/api/tickets/${ticketId}`)).resolution.processing.state === "admitted")
}

async function upgrade(): Promise<void> {
  let before: Record<string, string[]> = {}
  let asked = await Promise.resolve({ model: 0, github: {} as Record<string, number>, githubRequests: 0 })
  const KEPT = ["tickets", "ticket_turns", "ticket_resolutions", "ticket_receipts", "belief_revisions", "belief_heads", "sources", "commits", "trace_events", "intake_document_versions"]
  await check("U1", "the earlier version runs on a new volume and leaves data of preset members", async () => {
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
    return ticketId
  })
  await check("22a", "docker compose up --build --wait upgrades the volume, and no recorded row changes", async () => {
    await compose("up", "--build", "--detach", "--wait")
    const after = await digestsOf(KEPT)
    holds("earlier rows", KEPT.every(table => before[table]?.length))
    for (const table of KEPT) equal(`rows of ${table} that changed or went`, before[table]!.filter(row => !after[table]!.includes(row)).length, 0)
    // The new version works on, for example on a check that the stop had cut off.
    return KEPT.map(table => `${table} ${before[table]!.length}${after[table]!.length > before[table]!.length ? ` (and ${after[table]!.length - before[table]!.length} new)` : ""}`).join(", ")
  })
  await check("2", "the preset members are no way in any more", async () => {
    for (const memberId of ["alex", "robin"]) equal(memberId, await statusOf("/api/session", { headers: { "X-Member-Id": memberId } }), 401)
  })
  await check("22b", "earlier evidence, discussion and answer resolve, and no account takes them over", async () => {
    await ana.signIn("ana")
    const alex = browser()
    await alex.signIn("alex")
    const ticket = await ana.call("getTicket", { params: { ticketId } })
    equal("who spoke", [ticket.discussion[0]!.speaker.id, ticket.resolution!.resolver.id], ["alex", "robin"])
    const { members, historical } = await ana.call("listMembers")
    equal("the names of the past", historical.map(({ id }) => id).toSorted(), ["alex", "robin"])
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
    for (const secret of [ACCEPTANCE.clientSecret, ACCEPTANCE.sessionSecret, "simulated-key", "simulated-github-token", "ana@example.com", ana.session() ?? "none"]) holds(`${secret.slice(0, 6)}… is absent`, !log.includes(secret))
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

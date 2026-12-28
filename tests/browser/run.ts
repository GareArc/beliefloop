import { parseArgs } from "node:util"
import { API_OPERATIONS, type ApiOperations, type OperationResult, SESSION_COOKIE, SIMULATED_MEMBER_HEADER } from "../../contracts/http"

// Drives the integration harness in a real browser, so that the typed client, its hooks and a server are checked together.
//   bun tests/browser/run.ts                          on the invented fixtures, which it starts itself
//   bun tests/browser/run.ts --url http://127.0.0.1:3000      on a running server. It restores the read state and pins it changes
//                                                     A server with a real sign-in also needs two sessions, the first
//                                                     one of an Admin: --session <cookie value> --session <cookie value>
//   bun tests/browser/run.ts --url ... --close <ticket-id>    also comments on that open Ticket and resolves it for good.
//                                                     The last check then needs a server with a model
// Run it at the root of the repository, with backend/ and web/ installed. It needs Playwright with Chromium on the
// machine, which is no dependency of this repository.

const { values } = parseArgs({ options: { url: { type: "string" }, close: { type: "string" }, session: { type: "string", multiple: true, default: [] }, headed: { type: "boolean", default: false } } })
const FIXTURE_PORT = Number(process.env.PORT ?? 3190)
const WEB_PORT = FIXTURE_PORT + 1
const isFixture = values.url === undefined
const base = (values.url ?? `http://127.0.0.1:${WEB_PORT}`).replace(/\/$/, "")
const ticketToClose = values.close ?? (isFixture ? "ticket-1" : undefined)

const children: { kill(): void }[] = []
let failures = 0

function chromium(): any {
  try {
    return require("playwright").chromium
  } catch {
    console.error("This test needs Playwright with Chromium: npm install --global playwright, playwright install chromium")
    process.exit(2)
  }
}

const ROOT = `${import.meta.dir}/../..`
function start(project: "backend" | "web", command: string[], env: Record<string, string>): void {
  children.push(Bun.spawn(command, { cwd: `${ROOT}/${project}`, env: { ...process.env, ...env }, stdout: "ignore", stderr: "inherit" }))
}

async function until<T>(what: string, probe: () => Promise<T | false | null | undefined>, milliseconds = 20_000): Promise<T> {
  for (const end = Date.now() + milliseconds; Date.now() < end; await Bun.sleep(150)) {
    const found = await probe().catch(() => null)
    if (found) return found
  }
  throw new Error(`Waited ${milliseconds / 1000} seconds for this: ${what}`)
}

async function check(name: string, run: () => Promise<string | void>): Promise<void> {
  const started = performance.now()
  try {
    const note = await run()
    console.log(`ok    ${name}${note ? ` · ${note}` : ""} (${Math.round(performance.now() - started)} ms)`)
  } catch (error) {
    failures += 1
    console.log(`FAIL  ${name}\n      ${(error as Error).message.split("\n").slice(0, 6).join("\n      ")}`)
  }
}

function expect(what: string, isTrue: unknown): void {
  if (!isTrue) throw new Error(`Expected: ${what}`)
}

// The cookie of each member, if the server has a real sign-in.
const cookies = new Map<string, string>()
const identityOf = (memberId: string): Record<string, string> => (values.session.length > 0 ? { Cookie: `${SESSION_COOKIE}=${cookies.get(memberId)}`, Origin: base } : { [SIMULATED_MEMBER_HEADER]: memberId })

// The server as it is without the client, to compare with what the browser shows.
async function send<K extends keyof ApiOperations>(name: K, path: string, memberId: string, body?: object): Promise<{ status: number; body: any }> {
  const headers = { ...identityOf(memberId), "Content-Type": "application/json" }
  const response = await fetch(base + path, { method: API_OPERATIONS[name].method, headers, ...(body && { body: JSON.stringify(body) }) })
  return { status: response.status, body: await response.json() }
}
async function read<K extends keyof ApiOperations>(name: K, path: string, memberId: string): Promise<OperationResult<ApiOperations[K]>> {
  const { status, body } = await send(name, path, memberId)
  expect(`${path} answers with 200 and not ${status} ${JSON.stringify(body.error)}`, status === 200)
  return body
}

const harness = (view: string, search: Record<string, string> = {}) =>
  `${base}/harness?${new URLSearchParams({ view, ...Object.fromEntries(Object.entries(search).map(([key, value]) => [key, JSON.stringify(value)])) })}`

async function run(): Promise<void> {
  if (isFixture) {
    start("backend", [process.execPath, "scripts/serve-fixtures.ts"], { PORT: String(FIXTURE_PORT) })
    start("web", ["node_modules/.bin/vite", "--port", String(WEB_PORT), "--strictPort", "--logLevel", "error"], { VITE_API_TARGET: `http://127.0.0.1:${FIXTURE_PORT}` })
  }
  await until(`${base} answers`, async () => [200, 401].includes((await fetch(`${base}/api/session`)).status), 30_000)

  const browser = await chromium().launch({ headless: !values.headed })
  children.push({ kill: () => void browser.close() })
  const problems: string[] = []
  // A browser of its own for each viewer.
  const open = async (memberId: string, url: string) => {
    const context = await browser.newContext()
    const session = cookies.get(memberId)
    if (session) await context.addCookies([{ name: SESSION_COOKIE, value: session, url: base }])
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.on("pageerror", (error: Error) => problems.push(error.message))
    await page.goto(url)
    if (session) {
      await page.getByLabel("Signed in").waitFor()
      return page
    }
    await page.getByLabel("Simulated member").selectOption(memberId)
    await page.waitForFunction((id: string) => localStorage.getItem("beliefloop.member")?.includes(`"${id}"`), memberId)
    return page
  }

  for (const cookie of values.session) {
    const response = await fetch(`${base}/api/session`, { headers: { Cookie: `${SESSION_COOKIE}=${cookie}` } })
    expect("a valid session", response.ok)
    cookies.set(((await response.json()) as OperationResult<ApiOperations["getSession"]>).member.id, cookie)
  }
  const { members } = values.session.length > 0 ? { members: await Promise.all([...cookies.keys()].map(async id => (await read("getSession", "/api/session", id)).member)) } : ((await (await fetch(`${base}/api/members`)).json()) as OperationResult<ApiOperations["listMembers"]>)
  const [first, second] = members
  expect("at least two members", first && second)
  const session = await read("getSession", "/api/session", first!.id)
  console.log(`Mode ${session.mode} at ${base}, polled every ${session.pollSeconds} s`)
  const pollMilliseconds = session.pollSeconds * 1000 + 5000

  const alex = await open(first!.id, harness("inbox"))
  const robin = await open(second!.id, harness("inbox"))
  const badge = (page: any) => page.getByLabel("Unread priority findings").textContent().then(Number)

  await check("the banner says whether the results are live", async () => {
    const banner = alex.locator("[data-mode]")
    if (session.mode === "live" && session.modeNote === null) return expect("no banner in live mode", (await banner.count()) === 0)
    await banner.waitFor()
    expect("the mode of the session", (await banner.getAttribute("data-mode")) === session.mode)
    expect("its note", !session.modeNote || (await banner.textContent()).includes(session.modeNote))
    return `${session.mode}`
  })

  await check("the member stays chosen after a reload, and an unknown one is dropped", async () => {
    if (cookies.size > 0) return "skipped: a real sign-in chooses the member"
    await robin.reload()
    await until("the second member is selected", async () => (await robin.getByLabel("Simulated member").inputValue()) === second!.id)
    const page = await open(first!.id, harness("inbox"))
    await page.evaluate(() => localStorage.setItem("beliefloop.member", JSON.stringify({ state: { memberId: "nobody" }, version: 0 })))
    await page.reload()
    await until("the default member is selected", async () => (await page.getByLabel("Simulated member").inputValue()) === first!.id)
    await page.close()
  })

  await check("without a session there is only the way to sign in, and signing out ends one", async () => {
    // With real sessions this would end one that the later checks need.
    if (cookies.size > 0) return "skipped: it would end a session that is still needed"
    const page = await open(first!.id, harness("inbox"))
    await page.getByRole("button", { name: "Sign out" }).click()
    await page.getByRole("link", { name: "Sign in with Google" }).waitFor()
    expect("no member", (await page.getByLabel("Signed in").count()) === 0)
    await page.getByRole("link", { name: "Sign in with Google" }).click()
    await page.getByLabel("Signed in").waitFor()
    await page.context().close()
  })

  await check("read state belongs to one viewer", async () => {
    const list = await read("listFindings", "/api/findings?delivery=notify", first!.id)
    const finding = list.items[0]
    if (!finding) return "skipped: there is no priority finding"
    const mark = (memberId: string, isRead: boolean) => send("markFindings", "/api/findings/read", memberId, { ticketIds: [finding.id], read: isRead })
    const other = (await read("getTicket", `/api/tickets/${finding.id}`, second!.id)).finding.isRead
    await Promise.all([mark(first!.id, false), mark(second!.id, false)])
    await Promise.all([alex.goto(harness("ticket", { id: finding.id })), robin.goto(harness("ticket", { id: finding.id }))])
    await robin.getByRole("button", { name: "Mark as read" }).waitFor()
    const before = await until("both counters", async () => [await badge(alex), await badge(robin)] as const)
    await alex.getByRole("button", { name: "Mark as read" }).click()
    await alex.getByRole("button", { name: "Mark as unread" }).waitFor()
    await until("the counter of the first viewer falls", async () => (await badge(alex)) === before[0] - 1)
    await robin.reload()
    await robin.getByRole("button", { name: "Mark as read" }).waitFor()
    expect("the counter of the second viewer stays", (await badge(robin)) === before[1])
    await Promise.all([mark(first!.id, finding.isRead), mark(second!.id, other)])
  })

  await check("a pin belongs to one viewer", async () => {
    await Promise.all([alex.goto(harness("topics")), robin.goto(harness("topics"))])
    const { items } = await read("listTopics", "/api/topics", first!.id)
    if (!items[0]) return "skipped: there is no active Topic"
    const { id, name, isPinned } = items[0]
    const button = (page: any, label: string) => page.getByLabel("Topics").getByRole("listitem").filter({ hasText: name }).getByRole("button", { name: label, exact: true })
    const others = (await read("getTopic", `/api/topics/${id}`, second!.id)).isPinned
    await button(alex, isPinned ? "Unpin" : "Pin").click()
    await button(alex, isPinned ? "Pin" : "Unpin").waitFor()
    expect("the pin of the second viewer stays", (await read("getTopic", `/api/topics/${id}`, second!.id)).isPinned === others)
    await button(alex, isPinned ? "Pin" : "Unpin").click()
    await button(alex, isPinned ? "Unpin" : "Pin").waitFor()
  })

  // Opens a surface and the first record of its list, and expects an answer of the contract for each request.
  const surface = async (view: string, list: string | null) => {
    const page = await open(first!.id, harness(view))
    const settle = () => until("nothing is loading", async () => (await page.locator("main").getByText("Loading", { exact: true }).count()) === 0 && (await page.locator("main").count()) > 0)
    const alerts = async () => {
      const texts: string[] = await page.locator('main [role="alert"].text-destructive').allTextContents()
      expect(`no failure on ${page.url()}: ${texts.join("; ")}`, texts.length === 0)
    }
    await settle()
    await alerts()
    const links = list === null ? null : page.locator(`main [aria-label="${list}"] a`)
    const count: number = links ? await links.count() : 0
    if (links && count > 0) {
      await links.first().click()
      await until("the record opens", async () => !page.url().includes(`view=${view}`))
      await settle()
      await alerts()
    }
    await page.context().close()
    return `${count} links`
  }
  const surfaces: [view: string, list: string | null][] = [
    ["findings", "Findings"],
    ["knowledge", "Beliefs"],
    ["analyses", "Analyses"],
    ["activity", "Activity"],
    ["topics", null],
    ["repositories", "Pull requests"],
    ["documents", "Documents"],
  ]
  await Promise.all(surfaces.map(([view, list]) => check(`the surface ${view} and its first record`, () => surface(view, list))))

  await check("a finding leads to the exact lines of its source", async () => {
    const { items } = await read("listFindings", "/api/findings", first!.id)
    if (!items[0]) return "skipped: there is no finding"
    await alex.goto(harness("ticket", { id: items[0].id }))
    // A citation of a whole source names no line, so none is marked there. The Beliefs behind the finding cite lines.
    const source = alex.getByLabel("Evidence graph").locator('a[href*="view=source"][href*="locator="]').first()
    await source.click()
    const cited = alex.locator('[data-cited="true"]')
    await cited.first().waitFor()
    return `${await cited.count()} cited lines`
  })

  await check("search finds what the list shows", async () => {
    const { items } = await read("listFindings", "/api/findings", first!.id)
    const word = items[0]?.question.split(/\W+/).toSorted((a, b) => b.length - a.length)[0]
    if (!word) return "skipped: there is no word to search for"
    await alex.goto(harness("search"))
    await alex.locator("main").getByLabel("Words").fill(word)
    await alex.getByLabel("Found findings").locator(`[data-ticket="${items[0]!.id}"]`).waitFor()
  })

  await check("a preview shows the exact text and stores nothing", async () => {
    const count = async () => (await read("listDocuments", "/api/documents", first!.id)).documents.length
    const before = await count()
    await alex.goto(harness("documents"))
    // The fixtures know only their own example.
    const text = "# Upload rules\n\nEvery client accepts uploads of up to 50 MB.\n"
    await alex.locator("main").getByLabel("Name").fill("upload-rules.md")
    await alex.locator("main").getByLabel("File").setInputFiles({ name: "upload-rules.md", mimeType: "text/markdown", buffer: Buffer.from(text) })
    await alex.getByRole("button", { name: "Preview" }).click()
    expect("the same text", (await alex.getByLabel("Preview").locator("pre").textContent()) === text)
    expect("no new document", (await count()) === before)
  })

  await check("an Admin adds a provider, finds a model and makes it the default, and a removal waits until nothing uses it", async () => {
    // It stores a key and changes which model runs, so it never happens on a real server.
    if (!isFixture) return "skipped: only on the fixtures"
    const settings = () => read("getModelSettings", "/api/settings/models", first!.id)
    const page = await alex.context().newPage()
    page.setDefaultTimeout(8000)
    page.on("pageerror", (error: Error) => problems.push(error.message))
    await page.goto(`${base}/settings/models`)
    await page.getByText("Models in use").waitFor()
    await Bun.sleep(700)
    if (await page.getByRole("dialog").count()) await page.keyboard.press("Escape")
    await page.getByRole("button", { name: "Add provider" }).click()
    await page.getByRole("dialog").getByRole("button", { name: /OpenRouter/ }).click()
    const key = page.getByLabel("API key", { exact: false })
    await key.fill("an-invented-key")
    await page.getByRole("button", { name: "Save and test" }).click()
    await page.getByText("the key is valid").waitFor()
    expect("the key has left the field", (await key.inputValue()) === "")
    await page.getByRole("button", { name: "Choose a model" }).click()
    await page.getByLabel("Search models by name or ID").fill("medium")
    await page.getByRole("radiogroup", { name: "Models" }).getByText("Acme Medium").click()
    await page.getByRole("button", { name: "Save and activate" }).click()
    const added = page.locator('[data-provider="openrouter"]')
    await added.getByText("acme-medium").waitFor()
    const { generation, profiles, roles } = await settings()
    expect("the default", profiles.find(({ name }) => name === generation.profile)?.provider === "openrouter")
    expect("the model that an Admin gave the Skeptic", roles.find(({ role }) => role === "skeptic")?.provider === "acme")
    expect("no removal while it is in use", (await added.getByRole("button", { name: "Remove" }).count()) === 0)

    const search = page.locator("[data-search]")
    await search.getByText("Index is ready").waitFor()
    expect("no test of the server itself", (await page.locator('[data-provider="transformers.js"]').getByRole("button").count()) === 0)
    await page.getByRole("button", { name: "Change…" }).click()
    await page.getByRole("dialog").getByLabel("Provider").click()
    await page.getByRole("option", { name: "OpenRouter" }).click()
    await page.getByText("The index is built anew").waitFor()
    const build = page.getByRole("button", { name: "Save and build the index" })
    await page.getByLabel("Name of the model").fill("acme-vectors")
    expect("no change without the dimensions", await build.isDisabled())
    await page.getByLabel("Dimensions").fill("1024")
    await build.click()
    await search.getByText("acme-vectors").waitFor()
    await search.getByText("is not ready yet").waitFor()
    const { embedding } = await settings()
    expect("the model for the search", embedding.provider === "openrouter" && embedding.source === "assigned")
    await page.close()
  })

  if (ticketToClose) await closing(ticketToClose)
  else console.log("skip  comment, resolution and conflict: name an open Ticket with --close")

  async function closing(ticketId: string): Promise<void> {
    const path = `/api/tickets/${encodeURIComponent(ticketId)}`
    const composer = (page: any) => page.getByLabel("Composer")
    await check("a comment appears for the other viewer without a reload", async () => {
      expect("an open Ticket", (await read("getTicket", path, first!.id)).canComment)
      await Promise.all([alex.goto(harness("ticket", { id: ticketId })), robin.goto(harness("ticket", { id: ticketId }))])
      const text = `Checked by the browser test at ${new Date().toISOString()}`
      await composer(robin).getByLabel("Your words").fill(text)
      await composer(robin).getByLabel(`@${first!.name}`).check()
      await composer(robin).getByRole("button", { name: "Comment" }).click()
      await robin.getByLabel("Discussion").getByText(text).waitFor()
      // The composer is cleared once every query was read again, which can be after the comment is on the page.
      await until("the composer is empty", async () => (await composer(robin).getByLabel("Your words").inputValue()) === "")
      await alex.getByLabel("Discussion").getByText(text).waitFor({ timeout: pollMilliseconds })
    })

    await check("a resolution closes the composer, and a later comment is a conflict", async () => {
      await composer(robin).getByLabel("Your words").fill("I come too late")
      // Every read of the second viewer waits until the refusal is there, so that the composer is stale for sure.
      const gate = Promise.withResolvers<void>()
      await robin.route("**/api/**", async (route: any) => {
        if (route.request().method() === "GET") await gate.promise
        await route.continue()
      })
      await composer(alex).getByLabel("Your words").fill(isFixture ? "The web gateway has to accept 50 MB. #fail" : "Confirmed by the browser test.")
      await composer(alex).getByRole("button", { name: "Resolve for good" }).click()
      await alex.getByLabel("Resolution").waitFor()
      expect("no composer for the one who resolved", (await composer(alex).count()) === 0)
      const refused = robin.waitForResponse((response: any) => response.request().method() === "POST" && response.url().includes("/comments"))
      await composer(robin).getByRole("button", { name: "Comment" }).click()
      expect("the status 409", (await refused).status() === 409)
      gate.resolve()
      // No reload here: the client fetches the Ticket again because of the conflict.
      await robin.getByLabel("Resolution").waitFor()
      expect("no composer for the other viewer", (await composer(robin).count()) === 0)
      const late = await send("resolveTicket", `${path}/resolution`, second!.id, { conclusion: "Another conclusion" })
      expect("a second resolution is a conflict", late.status === 409 && late.body.error.code === "conflict")
    })

    await check("the processing state follows without a reload and never reopens the Ticket", async () => {
      const seen: string[] = []
      const reach = (states: string[], milliseconds: number) =>
        until(`the state ${states.join(" or ")}`, async () => {
          const state: string = await alex.locator("[data-processing]").getAttribute("data-processing")
          if (seen.at(-1) !== state) seen.push(state)
          return states.includes(state)
        }, milliseconds)
      if (isFixture) {
        await reach(["failed"], 15_000)
        await alex.getByRole("button", { name: "Try again" }).click()
        await reach(["admitted"], 15_000)
      } else await reach(["admitted", "empty", "failed"], 60_000)
      expect("a frozen Ticket", !(await read("getTicket", path, first!.id)).canComment && (await composer(alex).count()) === 0)
      if (seen.at(-1) === "admitted") await alex.getByLabel("Recorded Beliefs").getByRole("link").first().waitFor()
      return seen.join(" → ")
    })
  }

  await check("no page raised an error", async () => expect(`none of these: ${problems.join("; ")}`, problems.length === 0))
}

const started = performance.now()
try {
  await run()
} catch (error) {
  failures += 1
  console.error(`FAIL  ${(error as Error).message}`)
} finally {
  for (const child of children.reverse()) child.kill()
}
console.log(`${failures === 0 ? "Passed" : `${failures} checks failed`} in ${((performance.now() - started) / 1000).toFixed(1)} s`)
process.exit(failures === 0 ? 0 : 1)

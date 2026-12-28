// The shared setup and the personal welcome over HTTP on the composed application and PostgreSQL. SIMULATED: the model,
// GitHub and the sign-in.
import { afterAll, afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { ActorKind, MutationStatus, MutationType } from "@beliefloop/contracts"
import { AccessRefused, AccessStatus, RateLimited } from "../../src/modules/sources"
import { ControlledClock } from "../clock"
import { FakeGitHub, fromScenario } from "../github"
import { as } from "../contract/examples"
import { extracted } from "../ingestion-harness"
import { admitLines } from "../investigation-harness"
import { SIMULATED_KEY } from "../simulated-services"
import { documentOf, startProcess, startVendor } from "./operational-support"
import { createEmptyDatabase } from "./support"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

const NOW = Date.parse("2026-12-20T09:00:00.000Z")
const START = new Date(NOW).toISOString()
const HARBOR = "example/harbor"
const vendor = startVendor()
afterAll(() => vendor.stop())

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let open: Awaited<ReturnType<typeof startProcess>>[] = []
const start = async (options: Parameters<typeof startProcess>[2] = {}, url = database.url) => {
  const started = await startProcess(url, vendor.url, options)
  open.push(started)
  return started
}
const closeAll = async () => {
  await Promise.all(open.map(({ app }) => app.close()))
  open = []
}
beforeEach(async () => {
  Object.assign(vendor, { calls: 0, status: 200, beliefs: [] })
  database = await createEmptyDatabase()
})
afterEach(async () => {
  await closeAll()
  await database.drop()
})

test("an empty workspace names every step, and nobody can complete it", async () => {
  const { setup, send, session } = await start()
  const empty = await setup()
  expect(empty).toMatchObject({
    completedAt: null,
    completedBy: null,
    outstanding: ["guidance", "repository", "ingestion", "knowledge"],
    canComplete: false,
    completionBlock: "no_input",
    steps: { guidance: { state: "open", needs: [{ operation: "addDocument" }] }, repository: { state: "open", needs: [{ operation: "addRepository" }] }, ingestion: { state: "open" }, knowledge: { state: "open" } },
  })
  expect(await send("POST", "/api/setup/completion")).toMatchObject({ status: 409, body: { error: { code: "conflict" } } })
  expect(await send("POST", "/api/setup/completion", "robin")).toMatchObject({ status: 403 })
  expect(await setup("robin")).toEqual({ ...empty, completionBlock: "not_admin" })
  expect((await session()).setupCompletedAt).toBeNull()
})

test("one document is enough, without waiting for the model, and the completion stays", async () => {
  const first = await start()
  await first.app.sources.addDocument({ ...documentOf("rules.md"), guidance: true })
  const waiting = await first.setup()
  expect(waiting).toMatchObject({ canComplete: true, completionBlock: null, outstanding: ["repository", "ingestion", "knowledge"], steps: { guidance: { state: "done", documents: 1, guidanceDocuments: 1 }, ingestion: { state: "in_progress", needs: [], documents: { waiting: 1 } } } })
  expect((await first.setup("robin")).canComplete).toBe(false)

  const completed = await first.complete()
  expect(completed).toMatchObject({ completedAt: START, completedBy: "alex", canComplete: false, completionBlock: "completed" })
  expect(vendor.calls).toBe(0)
  first.clock.advance(60_000)
  expect((await first.complete()).completedAt).toBe(START)

  // A member who comes later finds it done. So does a restart, also when nothing is configured any more.
  const later = await start({ clock: new ControlledClock(NOW + 3_600_000), key: "ABSENT_MODEL_KEY" })
  await later.app.sources.setGuidance("rules.md", false)
  expect(await later.setup("robin")).toMatchObject({ completedAt: START, completedBy: "alex", outstanding: ["guidance", "repository", "ingestion", "knowledge"], steps: { guidance: { needs: [{ code: "mark_guidance" }, { code: "add_document" }] }, ingestion: { state: "blocked", needs: [{ code: "set_model_key", by: "operator" }] } } })
  expect(await later.session("robin")).toMatchObject({ setupCompletedAt: START, onboardedAt: null })
  expect(await later.onboarding("robin")).toMatchObject({ isFirstVisit: true })
})

test("two Admins at once get the completion of the first one", async () => {
  const members = (await Bun.file(new URL("../../workspace.yaml", import.meta.url)).text()).replace("name: Robin Park,", "name: Robin Park, admin: true,")
  const [one, two] = [await start({ workspaceConfig: members }), await start({ workspaceConfig: members, clock: new ControlledClock(NOW + 1_000) })]
  await one.app.sources.addDocument(documentOf("rules.md"))
  const answers = await Promise.all([one.complete("alex"), two.complete("robin"), one.complete("robin"), two.complete("alex")])
  const standing = answers.map(({ completedAt, completedBy }) => ({ completedAt, completedBy }))
  expect(new Set(standing.map(answer => JSON.stringify(answer))).size).toBe(1)
  expect(await two.setup()).toMatchObject(standing[0]!)
  expect(Array.from(await one.app.database.db.execute(sql`select completed_by from workspace_setups`))).toEqual([{ completed_by: standing[0]!.completedBy }])
})

test("a repository alone is enough once GitHub lets the server read it", async () => {
  const github = new FakeGitHub([fromScenario("webLimit")])
  const { app, setup, complete, send } = await start({ github })
  github.fail = () => {
    throw new AccessRefused(AccessStatus.NotFound)
  }
  await app.sources.addRepository(HARBOR)
  await app.sources.checkAccess(HARBOR)
  const refused = await setup()
  expect(refused).toMatchObject({ canComplete: false, completionBlock: "no_input", steps: { repository: { state: "blocked", repositories: 1, connected: 0 } } })
  expect(refused.steps.repository.needs[0]).toEqual({ code: "check_repository", by: "admin", operation: "checkRepository" })
  expect((await send("POST", "/api/setup/completion")).status).toBe(409)

  github.fail = () => {}
  await app.sources.checkAccess(HARBOR)
  // Nothing was merged since, so only a backfill or a document brings something to read.
  expect(await setup()).toMatchObject({ canComplete: true, steps: { repository: { state: "done", connected: 1 }, ingestion: { state: "open", needs: [{ operation: "addDocument" }, { operation: "backfillRepository" }] } } })

  github.fail = call => {
    if (call.startsWith("read")) throw new RateLimited(new Date(NOW + 30 * 60_000))
  }
  await app.sources.backfill(HARBOR)
  await app.sources.drain()
  expect((await setup()).steps.ingestion).toMatchObject({ state: "in_progress", needs: [], pullRequests: { held: 1 } })
  await complete()

  // Disabling it later opens the step again and undoes nothing.
  await app.sources.setEnabled(HARBOR, false)
  expect(await setup()).toMatchObject({ completedAt: START, steps: { repository: { state: "open", needs: [{ operation: "setRepository" }, { operation: "addRepository" }] } } })
})

test("what failed names the retry, and what holds nothing asks for more", async () => {
  const { app, setup } = await start()
  await app.sources.addDocument({ ...documentOf("rules.md"), guidance: true })
  await app.database.db.execute(sql`update intake_deliveries set state = 'failed', settled_at = now()`)
  expect((await setup()).steps).toMatchObject({ ingestion: { state: "blocked", needs: [{ operation: "retryDocumentVersion" }, { operation: "addDocument" }] }, knowledge: { state: "blocked" } })
  await app.sources.retry({ document: "rules.md", version: 1 })
  vendor.status = 401
  await app.sources.drain()
  expect((await setup()).steps.ingestion).toMatchObject({ state: "blocked", needs: [{ code: "correct_model_configuration" }] })

  Object.assign(vendor, { status: 200 })
  const restarted = await start()
  await restarted.app.sources.drain()
  expect((await restarted.setup()).steps).toMatchObject({ ingestion: { state: "done", documents: { empty: 1 } }, knowledge: { state: "open", needs: [{ operation: "addDocument" }, { operation: "addRepository" }] } })

  vendor.beliefs = [extracted({ evidence: [{ lines: "L2", quote: "Exports are written as CSV." }] })]
  await restarted.app.sources.addDocument(documentOf("formats.md"))
  await restarted.app.sources.drain()
  expect(await restarted.setup()).toMatchObject({ outstanding: ["repository"], steps: { knowledge: { state: "done", needs: [], activeBeliefs: 1 } } })
})

test("each member has a welcome of their own, before and after the setup", async () => {
  const { onboarding, acknowledge, session, setup, clock } = await start()
  const first = { acknowledgedAt: null, isFirstVisit: true, isProfileComplete: true, missingProfileFields: [] }
  expect([await onboarding(), await onboarding("robin")]).toEqual([first, first])
  expect(await acknowledge("robin")).toEqual({ ...first, acknowledgedAt: START, isFirstVisit: false })
  clock.advance(60_000)
  expect((await acknowledge("robin")).acknowledgedAt).toBe(START)
  expect(await onboarding()).toEqual(first)
  expect([(await session()).onboardedAt, (await session("robin")).onboardedAt]).toEqual([null, START])
  expect((await setup()).completedAt).toBeNull()

  const restarted = await start()
  expect(await restarted.onboarding("robin")).toMatchObject({ acknowledgedAt: START, isFirstVisit: false })
})

test("the next steps follow the setup and the person, and name only what the person can do", async () => {
  const { app, nextSteps, acknowledge, complete } = await start()
  const codes = async (member?: string) => (await nextSteps(member)).steps.map(({ code }) => code)
  expect(await codes()).toEqual(["acknowledge_welcome", "prepare_document", "add_document", "add_repository"])
  // Somebody without the rights of an Admin is asked for nothing that they cannot do, and waits for nobody.
  expect(await codes("robin")).toEqual(["acknowledge_welcome"])
  await acknowledge("robin")
  expect(await codes("robin")).toEqual([])

  await app.sources.addDocument(documentOf("rules.md"))
  expect(await codes()).toEqual(["acknowledge_welcome", "mark_guidance", "add_repository", "complete_setup"])
  await app.database.db.execute(sql`update intake_deliveries set state = 'failed', settled_at = now()`)
  expect((await nextSteps()).steps).toContainEqual({ code: "retry_documents", scope: "shared", target: { operation: "retryDocumentVersion", query: {} }, count: 1 })
  // What was left out on purpose is not asked for again. What failed still is.
  await complete()
  expect(await codes()).toEqual(["acknowledge_welcome", "retry_documents"])
})

test("the guide for documents has the limits of this server and submits nothing", async () => {
  const { app, documentGuide } = await start()
  const { limits, advice, template } = await documentGuide("robin")
  const { formats, maxBytes, maxBeliefsPerVersion } = app.sources.supported().documents
  expect(limits).toEqual({ extensions: formats.flatMap(({ extensions }) => [...extensions]), encoding: "UTF-8", maxBytes, maxBeliefsPerVersion })
  expect(advice.length).toBeGreaterThan(3)
  expect((await app.sources.preview({ name: "outline.md", content: template })).name).toBe("outline.md")
  expect(await app.sources.documents()).toEqual([])
  expect(vendor.calls).toBe(0)
})

// `bun run ingest` admits through the same Core and leaves neither a document nor a pull request.
test("Beliefs that came in at the command line count as input, and one that was retired still does", async () => {
  const { app, setup, complete, status } = await start()
  const [kept, dropped] = await admitLines(app.core, "handbook", [{ claim: "Exports are deleted after 30 days" }, { claim: "Exports run nightly" }])
  const dream = as(ActorKind.Dream)
  const retired = await app.core.commit({ operation_id: "retire", ...dream, causes: [], mutations: [{ type: MutationType.Retire, target: dropped!, reason: "Superseded", replacement: { ref: kept! } }] }, dream)
  expect(retired.status).toBe(MutationStatus.Committed)

  expect(await setup()).toMatchObject({
    completedAt: null,
    outstanding: ["guidance", "repository"],
    canComplete: true,
    steps: { ingestion: { state: "done" }, knowledge: { state: "done", activeBeliefs: 1, retiredBeliefs: 1 } },
  })
  expect((await complete()).completedBy).toBe("alex")
  expect((await status()).beliefs).toEqual({ active: 1, retired: 1, lastActivityAt: expect.any(String) })
  expect(vendor.calls).toBe(0)
})

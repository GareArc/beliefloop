// `/api/setup/readiness` from a fresh installation to the first Belief, on the composed application and PostgreSQL.
// SIMULATED: Google and every person, the model and GitHub.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import type { Readiness } from "@beliefloop/contracts/http"
import type { Application } from "../../src/composition"
import { AccessRefused, AccessStatus } from "../../src/modules/sources"
import { ControlledClock } from "../clock"
import { FakeGitHub, fromScenario } from "../github"
import { extracted } from "../ingestion-harness"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { encoderA } from "./memory-support"
import { documentOf, startProcess, startVendor } from "./operational-support"
import { CLIENT, createInstallation, errorOf, type Installation, setUp, STAGED, type Start, startGoogle, Visitor } from "./sign-in-support"
import { createEmptyDatabase } from "./support"

setDefaultTimeout(60_000)
const MODEL_KEY = "sk-kestrel-model"
process.env[SIMULATED_KEY] = MODEL_KEY
delete process.env.GITHUB_TOKEN
const READINESS = "/api/setup/readiness"
const google = startGoogle()
const vendor = startVendor()
afterAll(() => {
  google.stop()
  vendor.stop()
})
beforeEach(() => void Object.assign(vendor, { calls: 0, status: 200, beliefs: [] }))

type Call = (method: string, path: string, body?: object) => Promise<{ status: number; body: any }>
async function readinessOf(call: Call) {
  const { status, body } = await call("GET", READINESS)
  expect([status, body]).toEqual([200, body])
  const { prerequisites, ...rest } = body as Readiness
  // A prerequisite that is done needs nothing, and one that is blocked says why.
  for (const { id, state, blocker, action } of prerequisites) {
    if (state === "done") expect([id, blocker, action]).toEqual([id, null, null])
    if (state === "blocked") expect([id, blocker]).not.toEqual([id, null])
  }
  const of: Record<string, unknown> = Object.fromEntries(prerequisites.map(({ id, state, blocker, action }) => [id, [state, blocker, action?.code ?? null]]))
  return { ...rest, of, parts: prerequisites }
}
const DONE: unknown = ["done", null, null]

describe("with accounts and Google", () => {
  let installation: Installation
  beforeEach(async () => {
    installation = await createInstallation(google)
  })
  afterEach(() => installation.drop())
  const start = (key: string = SIMULATED_KEY, more: Start = {}) =>
    installation.start({ ...more, more: { github: new FakeGitHub([]), encoder: encoderA(), modelConfig: simulatedModels(vendor.url).replace(SIMULATED_KEY, key), backgroundWork: "full" } })
  const callOf = (visitor: Visitor): Call => (method, path, body) => visitor.call(method, path, body)

  test("a fresh installation tells a stranger where the sign-in stands and nothing about the rest", async () => {
    const app = await start("ABSENT_MODEL_KEY")
    const stranger = new Visitor(app)
    const status = await stranger.status()
    expect(status).toEqual({ authentication: "google", initialized: false, codeRedeemed: false, callbackUrl: `${stranger.origin}/api/auth/google/callback`, problems: [] })
    for (const path of [READINESS, "/api/setup", "/api/status", "/api/me/next-steps"]) expect(errorOf(await stranger.call("GET", path))).toEqual([401, "unauthenticated"])
    expect((await stranger.request("/api/auth/google/login")).headers.get("Location")).toContain("signInError=setup_required")

    // The setup breaks off after the client was saved, the server starts again, and the same browser goes on.
    const { code } = await app.identity.issueSetupCode({ isRecovery: false })
    const mira = new Visitor(app)
    await mira.redeem(code)
    await mira.step("saveSetupSignIn", STAGED)
    const again = await installation.stop(app).then(() => start("ABSENT_MODEL_KEY"))
    mira.moveTo(again)
    stranger.moveTo(again)
    expect([(await mira.status()).codeRedeemed, (await stranger.status()).codeRedeemed]).toEqual([true, false])
    expect(await mira.go("startSetupSignIn", "mira")).toBe(`${mira.origin}/`)
    const told = JSON.stringify([status, await stranger.status(), await stranger.call("GET", READINESS)])
    for (const secret of [CLIENT.clientSecret, CLIENT.clientId, "example.com", MODEL_KEY, "ABSENT_MODEL_KEY"]) expect([secret, told.includes(secret)]).toEqual([secret, false])
    expect((await stranger.status()).initialized).toBe(true)
  })

  test("the first Admin goes from nothing to the first Belief, and every answer names the next step", async () => {
    let app = await start("ABSENT_MODEL_KEY")
    const mira = await setUp(app)
    const admin = callOf(mira)
    const fresh = await readinessOf(admin)
    expect(fresh.of).toEqual({
      admin_sign_in: DONE,
      first_input: ["open", "no_input", "add_document"],
      model_credential: ["blocked", "model_key_missing", "store_model_key"],
      source_connection: ["open", "nothing_added", "add_repository"],
      first_ingestion: ["open", "nothing_added", "add_document"],
      first_belief: ["open", "nothing_added", "add_document"],
      processing: ["blocked", "model_key_missing", "store_model_key"],
    })
    expect(fresh).toMatchObject({ isReady: false, stages: { installation: { state: "done" }, activation: { state: "open", blocker: "no_input" }, welcome: { state: "open", action: { code: "acknowledge_welcome", canAct: true } } } })
    expect((await admin("POST", "/api/setup/completion")).status).toBe(409)

    // A member sees the same facts, and which of the steps are for somebody else.
    const ben = new Visitor(app)
    await ben.signIn({ as: "ben" })
    const forMember = await readinessOf(callOf(ben))
    expect(forMember.of).toEqual(fresh.of)
    expect(fresh.parts.flatMap(({ action }) => action?.canAct ?? [])).toEqual(Array(6).fill(true))
    expect(forMember.parts.flatMap(({ action }) => action?.canAct ?? [])).toEqual(Array(6).fill(false))
    expect(forMember.stages.welcome.action!.canAct).toBe(true)

    // The first document waits for a key. That is enough for the setup.
    await admin("POST", "/api/documents", { name: "empty.md", content: { text: "Nothing here." }, guidance: true })
    const waiting = await readinessOf(admin)
    expect([waiting.isReady, waiting.of.first_input, waiting.of.first_ingestion, waiting.of.first_belief]).toEqual([true, DONE, ["blocked", "model_key_missing", "store_model_key"], ["blocked", "model_key_missing", "store_model_key"]])
    expect(waiting.stages.activation).toEqual({ state: "open", blocker: null, action: { code: "complete_setup", by: "admin", operation: "completeSetup", canAct: true } })
    expect((await readinessOf(callOf(ben))).stages.activation.action!.canAct).toBe(false)

    // With a key it is queued, a pause holds it, and an answer without a Belief is a valid end.
    await installation.stop(app)
    app = await start()
    mira.moveTo(app)
    ben.moveTo(app)
    expect((await readinessOf(admin)).of).toMatchObject({ model_credential: DONE, first_ingestion: ["in_progress", null, null], first_belief: ["in_progress", null, null], processing: DONE })
    await admin("POST", "/api/runtime/paid-calls/pause", {})
    expect((await readinessOf(admin)).of).toMatchObject({ first_ingestion: ["blocked", "paused", "resume_paid_calls"], first_belief: ["blocked", "paused", "resume_paid_calls"], processing: ["blocked", "paused", "resume_paid_calls"] })
    await admin("POST", "/api/runtime/paid-calls/resume")
    await app.sources.drain()
    expect((await readinessOf(admin)).of).toMatchObject({ first_ingestion: DONE, first_belief: ["open", "nothing_found", "add_document"] })

    vendor.beliefs = [extracted({ evidence: [{ lines: "L2", quote: "Exports are written as CSV." }] })]
    await app.sources.addDocument(documentOf("formats.md"))
    await app.sources.drain()
    const known = await readinessOf(admin)
    expect(known.of).toMatchObject({ first_input: DONE, first_ingestion: DONE, first_belief: DONE })
    // All of that completes nothing by itself, and nobody was asked about the quality.
    expect(known.stages.activation.action!.code).toBe("complete_setup")
    expect((await callOf(ben)("POST", "/api/setup/completion")).status).toBe(403)
    await admin("POST", "/api/setup/completion")
    expect((await readinessOf(callOf(ben))).stages.activation).toEqual({ state: "done", blocker: null, action: null })
    for (const secret of [MODEL_KEY, SIMULATED_KEY, CLIENT.clientSecret, "example.com"]) expect(JSON.stringify(await readinessOf(callOf(ben)))).not.toContain(secret)
  })

  test("a second Admin completes it again and changes nothing, and each welcome is personal, also after a restart", async () => {
    let app = await start()
    const mira = await setUp(app)
    const ben = new Visitor(app)
    await ben.signIn({ as: "ben" })
    const [admin, second] = [callOf(mira), callOf(ben)]
    await admin("PATCH", `/api/members/${(await ben.who())!.id}`, { role: "admin" })
    await admin("POST", "/api/documents", { name: "rules.md", content: { text: "Exports are CSV" } })
    // The welcome needs no completed setup.
    await second("POST", "/api/me/onboarding/acknowledgement")
    const [first, again] = [(await admin("POST", "/api/setup/completion")).body, (await second("POST", "/api/setup/completion")).body]
    expect([again.completedAt, again.completedBy]).toEqual([first.completedAt, first.completedBy])
    await installation.stop(app)
    app = await start()
    mira.moveTo(app)
    ben.moveTo(app)
    const stages = async (call: Call) => Object.values((await readinessOf(call)).stages).map(({ state }) => state)
    expect([await stages(admin), await stages(second)]).toEqual([["done", "done", "open"], ["done", "done", "done"]])
    // Whoever left the welcome out finds it later.
    await admin("POST", "/api/me/onboarding/acknowledgement")
    expect(await stages(admin)).toEqual(["done", "done", "done"])
    // One completion stands in the audit log.
    expect((await admin("GET", "/api/settings/audit-events?action=setup.completed")).body.items).toMatchObject([{ actor: { memberId: first.completedBy } }])
  })

  test("after a recovery of the sign-in the setup stands where it stood", async () => {
    const app = await start()
    const mira = await setUp(app)
    await callOf(mira)("POST", "/api/documents", { name: "rules.md", content: { text: "Exports are CSV" } })
    await callOf(mira)("POST", "/api/setup/completion")
    const ann = new Visitor(app)
    await ann.redeem((await app.identity.issueSetupCode({ isRecovery: true })).code)
    await ann.step("saveSetupSignIn", { ...STAGED, allowedDomain: "other.example", adminEmail: "ann@other.example" })
    await ann.go("startSetupSignIn", "ann")
    expect(errorOf(await mira.call("GET", READINESS))).toEqual([401, "unauthenticated"])
    expect(await readinessOf(callOf(ann))).toMatchObject({ isReady: true, stages: { installation: { state: "done" }, activation: { state: "done" }, welcome: { state: "open" } } })
  })
})

describe("with simulated members", () => {
  let database: Awaited<ReturnType<typeof createEmptyDatabase>>
  let open: Application[] = []
  const start = async (options: Parameters<typeof startProcess>[2] = {}) => {
    const started = await startProcess(database.url, vendor.url, options)
    open.push(started.app)
    const call: Call = (method, path, body) => started.send(method, path, "alex", body)
    return { ...started, call, readiness: async () => (await readinessOf(call)).of }
  }
  beforeEach(async () => {
    database = await createEmptyDatabase()
  })
  afterEach(async () => {
    await Promise.all(open.map(app => app.close()))
    open = []
    await database.drop()
  })

  test("a first ingestion that fails names the retry, and one that the provider refuses names the model", async () => {
    const clock = new ControlledClock(Date.parse("2026-12-20T09:00:00.000Z"))
    const { app, call, readiness } = await start({ clock })
    vendor.status = 500
    await app.sources.addDocument(documentOf("rules.md"))
    for (let i = 0; i < 4; i++) {
      await app.sources.drain()
      await clock.advance(60 * 60_000)
    }
    expect(await readiness()).toMatchObject({ first_ingestion: ["blocked", "some_failed", "retry_documents"], first_belief: ["blocked", "some_failed", "retry_documents"], model_credential: ["in_progress", "last_call_failed", "wait"] })
    vendor.status = 401
    expect((await call("POST", "/api/documents/rules.md/versions/1/retry")).status).toBe(200)
    await app.sources.drain()
    expect(await readiness()).toMatchObject({ model_credential: ["blocked", "model_rejected", "correct_model_configuration"], first_ingestion: ["blocked", "model_rejected", "correct_model_configuration"] })

    // The operator corrects it and starts again.
    vendor.status = 200
    vendor.beliefs = [extracted({ evidence: [{ lines: "L2", quote: "Exports are written as CSV." }] })]
    await clock.advance(60_000)
    const restarted = await start({ clock })
    await restarted.app.sources.drain()
    expect(await restarted.readiness()).toMatchObject({ model_credential: DONE, first_ingestion: DONE, first_belief: DONE })
  })

  test("a repository: added, refused, connected, disabled", async () => {
    const github = new FakeGitHub([fromScenario("webLimit")])
    const { app, readiness, call } = await start({ github })
    github.fail = () => {
      throw new AccessRefused(AccessStatus.NotFound)
    }
    await app.sources.addRepository("example/harbor")
    expect(await readiness()).toMatchObject({ source_connection: ["open", "access_unknown", "check_repository"], first_input: ["open", "no_input", "add_document"] })
    await app.sources.checkAccess("example/harbor")
    expect((await readiness()).source_connection).toEqual(["blocked", "access_refused", "check_repository"])
    github.fail = () => {}
    await app.sources.checkAccess("example/harbor")
    expect(await readiness()).toMatchObject({ source_connection: DONE, first_input: DONE })
    await call("POST", "/api/setup/completion")
    await app.sources.setEnabled("example/harbor", false)
    // What the setup was completed with can go, and the setup stays.
    expect(await readiness()).toMatchObject({ source_connection: ["open", "repositories_disabled", "enable_repository"], first_input: DONE })
  })

  test("a server that works on nothing says so, and an investigation that is off names the switch", async () => {
    const replay = await start({ backgroundWork: undefined })
    await replay.app.sources.addDocument(documentOf("rules.md"))
    expect((await replay.readiness()).first_ingestion).toEqual(["blocked", "not_run_here", null])
    const off = await start({ backgroundWork: "off" })
    expect((await off.readiness()).processing).toEqual(["blocked", "background_off", "turn_on_background_work"])
    expect(vendor.calls).toBe(0)
  })
})

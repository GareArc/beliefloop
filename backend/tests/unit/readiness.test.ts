import { expect, test } from "bun:test"
import { type NextAction, PrerequisiteId, Readiness, ReadinessBlocker, STATUS_REASONS, type StatusReason, type SystemStatus } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"
import { type ReadinessFacts, readinessOf } from "../../src/application/readiness"
import { ACTIONS, part } from "../../src/application/status"
import { createFixtureWorkspace } from "../../src/http/fixture-workspace"
import { principalOf } from "../identity"

const setup = EXAMPLES.getSetup.response
const status = EXAMPLES.getStatus.response
const facts = (content: Partial<ReadinessFacts> = {}): ReadinessFacts => ({ principal: { role: "admin" }, setup, hasInput: true, acknowledgedAt: null, status, models: { canStoreKeys: true }, hasSignInProblem: false, ...content })
const step = (steps: Partial<typeof setup.steps>) => ({ ...setup, steps: { ...setup.steps, ...steps } })
const statusWith = (parts: object) => ({ ...status, ...parts }) as SystemStatus
const partOf = (id: PrerequisiteId, content: Partial<ReadinessFacts>) => {
  const { state, blocker, action } = Readiness.parse(readinessOf(facts(content))).prerequisites.find(part => part.id === id)!
  return [state, blocker, action?.code ?? null]
}
const investigation = (reason: StatusReason) => statusWith({ database: { ...status.database, memory: part("ready") }, investigation: { ...status.investigation, ...part(reason) } })

test("all prerequisites are always there, in one order, and two of them are required", () => {
  const { prerequisites } = readinessOf(facts())
  expect(prerequisites.map(({ id }) => id)).toEqual(Object.values(PrerequisiteId))
  expect(prerequisites.filter(({ requirement }) => requirement === "required").map(({ id }) => id)).toEqual(["admin_sign_in", "first_input"])
  // The same facts give the same answer.
  expect(readinessOf(facts())).toEqual(readinessOf(facts()))
})

test("a sign-in that lets no Admin in is for the operator, whatever the role of the caller", () => {
  const { isReady, stages } = readinessOf(facts({ hasSignInProblem: true }))
  expect([isReady, stages.installation]).toEqual([false, { state: "blocked", blocker: "sign_in_misconfigured", action: { code: "recover_sign_in", by: "operator", operation: null, canAct: false } }])
})

test("a pause hides no missing key or broken model configuration, and who can fix it follows the server", () => {
  const missingKey = { ...status.model, ...part("paused"), isConfigured: false, providersWithoutKey: ["acme"] }
  expect(partOf("model_credential", { status: statusWith({ model: missingKey }) })).toEqual(["blocked", "model_key_missing", "store_model_key"])
  expect(partOf("model_credential", { status: statusWith({ model: missingKey }), models: { canStoreKeys: false } })).toEqual(["blocked", "model_key_missing", "set_model_key"])

  const brokenConfig = { ...status.model, ...part("paused"), isConfigured: false, providersWithoutKey: [] }
  expect(partOf("model_credential", { status: statusWith({ model: brokenConfig }) })).toEqual(["blocked", "model_rejected", "change_model_settings"])
  expect(partOf("model_credential", { status: statusWith({ model: brokenConfig }), models: { canStoreKeys: false } })).toEqual(["blocked", "model_rejected", "correct_model_configuration"])
})

test("every reason of the investigation has its place", () => {
  const all = (["working", "background_off", "switched_off", "paused", "model_key_missing", "model_rejected", "queued", "retry_scheduled", "allowance_used", "not_run_here", "last_task_failed", "nothing_left"] as const).map(reason => [reason, partOf("processing", { status: investigation(reason) })[0]])
  expect(Object.fromEntries(all)).toEqual({ working: "in_progress", background_off: "blocked", switched_off: "blocked", paused: "blocked", model_key_missing: "blocked", model_rejected: "blocked", queued: "in_progress", retry_scheduled: "in_progress", allowance_used: "in_progress", not_run_here: "blocked", last_task_failed: "done", nothing_left: "done" })
  for (const reason of ["unreachable", "not_prepared"] as const) expect(partOf("processing", { status: statusWith({ database: { ...status.database, memory: part(reason) } }) })).toEqual(["blocked", reason, "restore_memory_database"])
})

test("what the setup says helps becomes the blocker of the first ingestion", () => {
  const blockedBy = (action: NextAction) => partOf("first_ingestion", { setup: step({ ingestion: { ...setup.steps.ingestion, state: "blocked", needs: [action] } }) })
  for (const [action, blocker] of [[ACTIONS.storeModelKey, "model_key_missing"], [ACTIONS.setModelKey, "model_key_missing"], [ACTIONS.changeModels, "model_rejected"], [ACTIONS.correctModel, "model_rejected"], [ACTIONS.retryDocuments, "some_failed"], [ACTIONS.retryPullRequests, "some_failed"]] as const) {
    expect(blockedBy(action)).toEqual(["blocked", blocker, action.code])
  }
  const held = { ...setup.steps.ingestion, state: "open" as const, needs: [ACTIONS.addDocument], pullRequests: { ...setup.steps.ingestion.pullRequests, held: 2 } }
  expect(partOf("first_ingestion", { setup: step({ ingestion: held }) })).toEqual(["open", "repositories_disabled", "enable_repository"])
  // Only a part that is at work outweighs one that is held.
  const parts = { documents: { ...status.documents, ...part("paused") }, pullRequests: { ...status.pullRequests, ...part("working") } }
  expect(partOf("first_ingestion", { status: statusWith(parts) })).toEqual(["in_progress", null, null])
})

test("a blocker that the status knows too has the name that it has there", () => {
  const own = ["sign_in_misconfigured", "no_input", "access_unknown", "nothing_found"]
  expect(ReadinessBlocker.filter(code => !(code in STATUS_REASONS))).toEqual(own as never)
})

test("the fixture follows the completion, the welcome and the role", async () => {
  const fixture = createFixtureWorkspace()
  const input = (memberId: string, role: "admin" | "member") => ({ params: {}, query: {}, body: {}, principal: principalOf(memberId, role), viewerId: memberId }) as never
  const stages = async (id: string, role: "admin" | "member") => Readiness.parse(await fixture.getReadiness(input(id, role))).stages
  expect([(await stages("alex", "admin")).activation.action?.canAct, (await stages("robin", "member")).activation.action?.canAct]).toEqual([true, false])
  await fixture.completeSetup(input("alex", "admin"))
  await fixture.acknowledgeOnboarding(input("robin", "member"))
  expect([(await stages("robin", "member")).activation.state, (await stages("robin", "member")).welcome.state, (await stages("alex", "admin")).welcome.state]).toEqual(["done", "done", "open"])
})

import { describe, expect, test } from "bun:test"
import type { RuntimeTask } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"
import { recoveryOf } from "../../src/application/runtime/detail"
import { nextSampleAt } from "../../src/application/runtime/diagnostics"
import type { ModelReadiness } from "../../src/modules/models"
import { AccessStatus, type Repository } from "../../src/modules/sources"

const tasks = EXAMPLES.listTasks.response.items
const like = (kind: RuntimeTask["kind"], rest: Partial<RuntimeTask>): RuntimeTask => ({ ...tasks[0]!, kind, waitsFor: null, retry: null, ...rest })
const repository = (rest: Partial<Repository> = {}) => ({ repository: "acme/gateway", enabled: true, archivedAt: null, access: { status: AccessStatus.Authorized, checkedAt: null }, ...rest }) as Repository
const moment = (canStoreKeys = false, readerProblem: "model_rejected" | null = null) => ({ models: { canStoreKeys } as ModelReadiness, readerProblem })
const codes = (task: RuntimeTask, own: Repository | null = null, at = moment(), runsWhileDisabled = false): unknown => recoveryOf({ task, origin: own && { repository: own, runsWhileDisabled } }, at).map(({ code, operation, params }) => [code, operation, params])
const RETRY = { operation: "retryDocumentVersion" as const, params: { document: "rules.md", version: 2 } }
const PATH = { owner: "acme", name: "gateway" }

describe("what lets a task go on", () => {
  test("nothing, once it runs or is done", () => {
    for (const state of ["running", "succeeded"] as const) expect(codes(like("document", { state, retry: RETRY }))).toEqual([])
  })

  test.each([
    ["paused", "resume_paid_calls", "resumePaidCalls"],
    ["queued", "wait", null],
    ["retry_scheduled", "wait", null],
    ["background_off", "turn_on_background_work", null],
    ["switched_off", "switch_on_maintenance", "updateRuntimeSettings"],
  ] as const)("a check that waits for %s: %s", (waitsFor, code, operation) => {
    expect(codes(like("maintenance", { state: "pending", waitsFor }))).toEqual([[code, operation, null]])
  })

  test("a key can be corrected in the product only if it can store one", () => {
    const task = like("document", { state: "pending", waitsFor: "model_rejected" })
    expect(codes(task)).toEqual([["correct_model_configuration", null, null]])
    expect(codes(task, null, moment(true))).toEqual([["change_model_settings", "updateModelSettings", null]])
  })

  test("a failed one is tried again by its operation, and its model has to work first", () => {
    const failed = like("document", { state: "failed", retry: RETRY })
    expect(codes(failed)).toEqual([["retry_documents", "retryDocumentVersion", RETRY.params]])
    expect(codes({ ...failed, retry: null }, null, moment(true, "model_rejected"))).toEqual([["change_model_settings", "updateModelSettings", null]])
    // It has used up its limit of calls, whatever the model does.
    expect(codes(like("investigation", { state: "failed" }), null, moment(true, "model_rejected"))).toEqual([])
  })

  test("the state of its repository comes before everything else", () => {
    const task = like("pull_request", { state: "pending", waitsFor: "repository_paused" })
    expect(codes(task, repository({ enabled: false, archivedAt: "2026-12-20T09:00:00.000Z" }))).toEqual([["restore_repository", "restoreRepository", PATH]])
    expect(codes(task, repository({ enabled: false }))).toEqual([["enable_repository", "setRepository", PATH]])
    expect(codes(task, repository({ access: { status: AccessStatus.Denied, checkedAt: null } }))).toEqual([["check_repository", "checkRepository", PATH]])
    // A rest that ends by itself.
    expect(codes(task, repository())).toEqual([["wait", null, null]])
  })
})

test("the next samples follow the clock and never the present moment", () => {
  for (const [now, next] of [["2026-12-20T09:00:00.000Z", "2026-12-20T12:00:00.000Z"], ["2026-12-20T11:59:59.999Z", "2026-12-20T12:00:00.000Z"], ["2026-12-20T12:00:00.000Z", "2026-12-20T18:00:00.000Z"]] as const) {
    expect(nextSampleAt(new Date(now), 6 * 3_600_000)).toBe(next)
  }
})

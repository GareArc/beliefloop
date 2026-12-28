import { type ApiOperations, type OperationResult, SIMULATED_MEMBER_HEADER } from "@beliefloop/contracts/http"
import { type Application, compose, type CompositionOptions } from "../../src/composition"
import { ControlledClock } from "../clock"
import { FakeGitHub } from "../github"
import { SIMULATED_IDENTITY } from "../identity"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { encoderA } from "./memory-support"
import { memoryUrlOf } from "./support"

// SIMULATED. A model that answers with no Beliefs, or fails with a status. It counts what it is asked.
export function startVendor() {
  const vendor = { calls: 0, status: 200, beliefs: [] as object[] }
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      vendor.calls++
      await request.text()
      if (vendor.status !== 200) return new Response("kestrel says no", { status: vendor.status })
      return Response.json({
        model: "served",
        choices: [{ message: { role: "assistant", content: JSON.stringify({ beliefs: vendor.beliefs }) }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
      })
    },
  })
  return Object.assign(vendor, { url: server.url.href.replace(/\/$/, "/v1"), stop: () => server.stop(true) })
}

// With `gitHubUrl` the real reader asks that address instead of a FakeGitHub.
type StartOptions = { github?: FakeGitHub; clock?: ControlledClock; key?: string; settingsKey?: string | null } & Pick<CompositionOptions, "backgroundWork" | "isReduced" | "workspaceConfig" | "gitHubUrl"> &
  Partial<Pick<CompositionOptions, "log">>

// One process as `serve` composes it, but with nothing running in the background, so a test decides when something is
// read. The members of workspace.yaml are SIMULATED sign-ins: alex is an Admin, and robin is not.
export async function startProcess(databaseUrl: string, vendorUrl: string, options: StartOptions = {}) {
  const { github = new FakeGitHub([]), clock = new ControlledClock(Date.parse("2026-12-20T09:00:00.000Z")), key = SIMULATED_KEY, settingsKey, ...rest } = options
  const app: Application = await compose(
    { databaseUrl, memoryDatabaseUrl: memoryUrlOf(databaseUrl), settingsKey, host: "127.0.0.1", port: 0 },
    { identity: SIMULATED_IDENTITY, log: () => {}, clock, github: rest.gitHubUrl ? undefined : github, encoder: encoderA(), modelConfig: simulatedModels(vendorUrl).replace(SIMULATED_KEY, key), backgroundWork: "full", ...rest },
  )
  const send = async (method: string, path: string, member = "alex", content: object = {}) => {
    const init = { method, headers: { [SIMULATED_MEMBER_HEADER]: member, "Content-Type": "application/json" }, ...(method !== "GET" && { body: JSON.stringify(content) }) }
    const response = await app.api.request(path, init)
    return { status: response.status, body: (await response.json()) as any }
  }
  const ok = <K extends keyof ApiOperations>(_: K, method: string, path: string) => async (member?: string) => {
    const { status, body } = await send(method, path, member)
    if (status !== 200) throw new Error(`${path}: ${status} ${JSON.stringify(body)}`)
    return body as OperationResult<ApiOperations[K]>
  }
  return {
    app,
    clock,
    github,
    send,
    session: ok("getSession", "GET", "/api/session"),
    status: ok("getStatus", "GET", "/api/status"),
    setup: ok("getSetup", "GET", "/api/setup"),
    complete: ok("completeSetup", "POST", "/api/setup/completion"),
    onboarding: ok("getOnboarding", "GET", "/api/me/onboarding"),
    capabilities: ok("getCapabilities", "GET", "/api/capabilities"),
    nextSteps: ok("listNextSteps", "GET", "/api/me/next-steps"),
    documentGuide: ok("getDocumentGuide", "GET", "/api/guides/documents"),
    acknowledge: ok("acknowledgeOnboarding", "POST", "/api/me/onboarding/acknowledgement"),
  }
}

export const documentOf = (name: string, text = "# Rules\nExports are written as CSV.\n") => ({ name, content: text })

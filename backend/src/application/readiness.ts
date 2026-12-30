import { type Handlers, MemberRole, type NextAction, type NextActionCode, OperationalState, type Principal, type Readiness, type ReadinessAction, type ReadinessBlocker, type SETUP_OPERATIONS, SetupStepState, type SystemStatus, type WorkspaceSetup } from "@beliefloop/contracts/http"
import type { ModelReadiness } from "../modules/models"
import type { createSetupService } from "./setup"
import { ACTIONS, modelAction } from "./status"

export type ReadinessPorts = {
  inspect: ReturnType<typeof createSetupService>["inspect"]
  status(): Promise<SystemStatus>
  models(): Promise<ModelReadiness>
  hasSignInProblem(): Promise<boolean>
}
export type ReadinessFacts = {
  principal: Pick<Principal, "role">
  setup: WorkspaceSetup
  hasInput: boolean
  acknowledgedAt: string | null
  status: Pick<SystemStatus, "model" | "github" | "documents" | "pullRequests" | "investigation"> & { database: Pick<SystemStatus["database"], "memory"> }
  models: Pick<ModelReadiness, "canStoreKeys">
  hasSignInProblem: boolean
}

type Action = Omit<ReadinessAction, "canAct">
type Part = { state: SetupStepState; blocker: ReadinessBlocker | null; action: Action | null }
const { Open, InProgress, Blocked, Done } = SetupStepState
const DONE: Part = { state: Done, blocker: null, action: null }
const GOES_ON: Part = { state: InProgress, blocker: null, action: null }
const open = (blocker: ReadinessBlocker | null, action: Action | null): Part => ({ state: Open, blocker, action })
const blocked = (blocker: ReadinessBlocker, action: Action | null): Part => ({ state: Blocked, blocker, action })

const COMPLETE: Action = { code: "complete_setup", by: "admin", operation: "completeSetup" }
const ACKNOWLEDGE: Action = { code: "acknowledge_welcome", by: "member", operation: "acknowledgeOnboarding" }
const RECOVER: Action = { code: "recover_sign_in", by: "operator", operation: null }

// Why the setup holds a step up, told by what it says helps. The rule itself stands in the setup alone.
const BLOCKER_BEHIND: Partial<Record<NextActionCode, ReadinessBlocker>> = {
  set_model_key: "model_key_missing",
  store_model_key: "model_key_missing",
  correct_model_configuration: "model_rejected",
  change_model_settings: "model_rejected",
  retry_documents: "some_failed",
  retry_pull_requests: "some_failed",
}
const best = (needs: NextAction[]) => needs[0] ?? null

function modelPart({ status: { model }, models }: ReadinessFacts): Part {
  // Asked first, because a pause hides it.
  if (model.providersWithoutKey.length > 0) return blocked("model_key_missing", modelAction(ACTIONS.setModelKey, models))
  if (!model.isConfigured || model.reason === "model_rejected") return blocked("model_rejected", modelAction(ACTIONS.correctModel, models))
  return model.reason === "last_call_failed" ? { state: InProgress, blocker: "last_call_failed", action: model.action } : DONE
}

function sourcePart({ setup, status: { github } }: ReadinessFacts): Part {
  const { state, needs, repositories } = setup.steps.repository
  if (state === Done) return DONE
  const blocker = repositories === 0 ? "nothing_added" : github.repositories.enabled === 0 ? "repositories_disabled" : github.repositories.refused > 0 ? "access_refused" : "access_unknown"
  return { state, blocker, action: best(needs) }
}

function ingestionPart({ setup, status }: ReadinessFacts): Part {
  const { state, needs, pullRequests } = setup.steps.ingestion
  const action = best(needs)
  if (state === Done) return DONE
  if (state === Blocked) return blocked(BLOCKER_BEHIND[action!.code] ?? "some_failed", action)
  if (state === Open) return pullRequests.held > 0 ? open("repositories_disabled", ACTIONS.enableRepository) : open("nothing_added", action)
  // It waits. Only the status knows whether this server gets to it.
  const parts = [status.documents, status.pullRequests]
  const held = parts.find(({ reason }) => reason === "paused" || reason === "not_run_here")
  return held && !parts.some(({ reason }) => reason === "working") ? blocked(held.reason as "paused" | "not_run_here", held.action) : GOES_ON
}

function processingPart({ status: { database, investigation } }: ReadinessFacts): Part {
  const { memory } = database
  if (memory.reason !== "ready") return blocked(memory.reason, memory.action)
  const { Unconfigured, Disabled, Paused, Unknown, Waiting, Running } = OperationalState
  const { state, reason, action } = investigation
  if (state === Unconfigured || state === Disabled || state === Paused || state === Unknown) return blocked(reason as ReadinessBlocker, action)
  return state === Waiting || state === Running ? GOES_ON : DONE
}

// Deterministic, from what the other views say at the same moment.
export function readinessOf(facts: ReadinessFacts): Readiness {
  const { principal, setup, hasInput, acknowledgedAt, hasSignInProblem } = facts
  const isAdmin = principal.role === MemberRole.Admin
  const forCaller = ({ action, ...part }: Part) => ({ ...part, action: action && { ...action, canAct: action.by === "member" || (action.by === "admin" && isAdmin) } })

  const signIn = hasSignInProblem ? blocked("sign_in_misconfigured", RECOVER) : DONE
  const input = hasInput || setup.completedAt !== null ? DONE : open("no_input", ACTIONS.addDocument)
  const ingestion = ingestionPart(facts)
  const { knowledge } = setup.steps
  // Without anything read, what holds up the reading holds up this too.
  const belief = knowledge.state === Done ? DONE : ingestion.state === Done ? open("nothing_found", best(knowledge.needs)) : ingestion
  const prerequisites = [
    { id: "admin_sign_in", requirement: "required", ...forCaller(signIn) },
    { id: "first_input", requirement: "required", ...forCaller(input) },
    { id: "model_credential", requirement: "optional", ...forCaller(modelPart(facts)) },
    { id: "source_connection", requirement: "optional", ...forCaller(sourcePart(facts)) },
    { id: "first_ingestion", requirement: "optional", ...forCaller(ingestion) },
    { id: "first_belief", requirement: "optional", ...forCaller(belief) },
    { id: "processing", requirement: "optional", ...forCaller(processingPart(facts)) },
  ] satisfies Readiness["prerequisites"]
  return {
    isReady: prerequisites.every(({ requirement, state }) => requirement === "optional" || state === Done),
    stages: {
      installation: forCaller(signIn),
      activation: forCaller(setup.completedAt !== null ? DONE : hasInput ? open(null, COMPLETE) : input),
      welcome: forCaller(acknowledgedAt !== null ? DONE : open(null, ACKNOWLEDGE)),
    },
    prerequisites,
  }
}

export const createReadinessHandlers = ({ inspect, status, models, hasSignInProblem }: ReadinessPorts): Pick<Handlers<typeof SETUP_OPERATIONS>, "getReadiness"> => ({
  async getReadiness({ principal }) {
    const [inspected, now, configured, isBroken] = await Promise.all([inspect(principal), status(), models(), hasSignInProblem()])
    return readinessOf({ principal, ...inspected, status: now, models: configured, hasSignInProblem: isBroken })
  },
})

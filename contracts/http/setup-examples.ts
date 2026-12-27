import type { Examples } from "./examples"
import type { SETUP_OPERATIONS } from "./setup"

const none = { waiting: 0, retrying: 0, held: 0, running: 0, admitted: 0, empty: 0, failed: 0 }

// The first document is being read, and there is no repository yet.
const setup: Examples["getSetup"]["response"] = {
  completedAt: null,
  completedBy: null,
  steps: {
    guidance: { state: "done", needs: [], documents: 1, guidanceDocuments: 1 },
    repository: { state: "open", needs: [{ code: "add_repository", by: "admin", operation: "addRepository" }], repositories: 0, connected: 0 },
    ingestion: { state: "in_progress", needs: [], documents: { ...none, running: 1 }, pullRequests: none },
    knowledge: { state: "in_progress", needs: [], activeBeliefs: 0, retiredBeliefs: 0 },
  },
  outstanding: ["repository", "ingestion", "knowledge"],
  canComplete: true,
  completionBlock: null,
}
const ready = { state: "done" as const, blocker: null, action: null }
const onboarding = { isProfileComplete: true, missingProfileFields: [] }

export const SETUP_EXAMPLES: Pick<Examples, keyof typeof SETUP_OPERATIONS> = {
  getReadiness: {
    response: {
      isReady: true,
      stages: {
        installation: ready,
        activation: { state: "open", blocker: null, action: { code: "complete_setup", by: "admin", operation: "completeSetup", canAct: true } },
        welcome: { state: "open", blocker: null, action: { code: "acknowledge_welcome", by: "member", operation: "acknowledgeOnboarding", canAct: true } },
      },
      prerequisites: [
        { id: "admin_sign_in", requirement: "required", ...ready },
        { id: "first_input", requirement: "required", ...ready },
        { id: "model_credential", requirement: "optional", ...ready },
        { id: "source_connection", requirement: "optional", state: "open", blocker: "nothing_added", action: { code: "add_repository", by: "admin", operation: "addRepository", canAct: true } },
        { id: "first_ingestion", requirement: "optional", state: "in_progress", blocker: null, action: null },
        { id: "first_belief", requirement: "optional", state: "in_progress", blocker: null, action: null },
        { id: "processing", requirement: "optional", ...ready },
      ],
    },
  },
  getSetup: { response: setup },
  completeSetup: { body: {}, response: { ...setup, completedAt: "2026-12-20T09:00:00.000Z", completedBy: "alex", canComplete: false, completionBlock: "completed" } },
  getOnboarding: { response: { acknowledgedAt: null, isFirstVisit: true, ...onboarding } },
  acknowledgeOnboarding: { body: {}, response: { acknowledgedAt: "2026-12-20T09:01:00.000Z", isFirstVisit: false, ...onboarding } },
}

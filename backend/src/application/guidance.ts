import type { Id } from "@beliefloop/contracts"
import { type ASSISTANT_OPERATIONS, type DocumentGuide, type Handlers, MemberRole, type NextAction, type NextStep, NextStepCode, type Onboarding, type Principal, type StepOperation, SetupStepId, SetupStepState, type WorkspaceSetup } from "@beliefloop/contracts/http"
import type { createSetupService } from "./setup"

export type GuidancePorts = {
  setup: Pick<ReturnType<typeof createSetupService>["handlers"], "getSetup" | "getOnboarding">
  // Priority findings that this member has not read.
  countUnread(memberId: Id): Promise<number>
  documents(): { formats: readonly { extensions: readonly string[] }[]; encoding: string; maxBytes: number; maxBeliefsPerVersion: number }
}

const ADVICE: DocumentGuide["advice"] = [
  { code: "say_what_holds", text: "Write down what the team has agreed on: rules, limits, decisions and who decides. Later findings compare new evidence with it." },
  { code: "name_the_scope", text: "Say for each rule where it holds: which product, client, environment, version or time. A rule without a scope reads as if it held everywhere." },
  { code: "one_statement_per_line", text: "Put one statement on a line, in a full sentence. A finding cites the exact lines." },
  { code: "exact_values", text: "Give exact values with their unit, and name things as the code names them." },
  { code: "mark_the_open", text: "Say what is planned, uncertain or out of date, so that it is not taken for a rule." },
  { code: "leave_out_secrets", text: "Leave out passwords, keys and personal data. Every member can read a document, and an old version stays readable." },
  { code: "new_version", text: "Upload a changed document under the same name. It becomes a new version, and the earlier one keeps its evidence." },
]
const TEMPLATE = `# <Subject>

## Rules
<What has to hold>, for <which product, client or environment>, since <when>.

## Decisions
We decided <what> because <why>. It replaces <what held before>.

## Open
We do not know yet <what>.
`

type Target = NextStep["target"]
const to = (operation: StepOperation, query: Target["query"] = {}): Target => ({ operation, query })

// What an Admin can do for the shared setup. The needs of an operator have no operation, and the status shows them.
const SHARED = {
  add_document: "addDocument",
  mark_guidance: "setDocument",
  add_repository: "addRepository",
  enable_repository: "setRepository",
  check_repository: "checkRepository",
  collect_earlier_pull_requests: "backfillRepository",
  retry_documents: "retryDocumentVersion",
  retry_pull_requests: "retryPullRequest",
} as const satisfies Partial<Record<NextAction["code"], StepOperation>>
const isShared = (code: NextAction["code"]): code is keyof typeof SHARED => code in SHARED

// Recommends and stores nothing. Neither the welcome nor the setup depends on it.
export function nextStepsOf(principal: Pick<Principal, "role">, setup: WorkspaceSetup, onboarding: Onboarding, unread: number): NextStep[] {
  const steps: NextStep[] = []
  const add = (scope: NextStep["scope"], code: NextStepCode, target: Target, count: number | null = null) => {
    if (!steps.some(step => step.code === code)) steps.push({ code, scope, target, count })
  }
  const { guidance, ingestion, knowledge } = setup.steps

  if (onboarding.isFirstVisit) add("personal", NextStepCode.AcknowledgeWelcome, to("acknowledgeOnboarding"))
  if (principal.role === MemberRole.Admin) {
    const failed: Partial<Record<NextStepCode, number>> = { retry_documents: ingestion.documents.failed, retry_pull_requests: ingestion.pullRequests.failed }
    for (const id of Object.values(SetupStepId)) {
      const { state, needs } = setup.steps[id]
      // After the setup an open step was left out on purpose. A blocked one still waits for somebody.
      if (setup.completedAt !== null && state !== SetupStepState.Blocked) continue
      // Each need is an alternative, and the best one comes first.
      const code = needs.map(need => need.code).find(isShared)
      if (!code) continue
      if (id === SetupStepId.Guidance && guidance.documents === 0) add("shared", NextStepCode.PrepareDocument, to("getDocumentGuide"))
      add("shared", code, to(SHARED[code]), failed[code] || null)
    }
    if (setup.canComplete) add("shared", NextStepCode.CompleteSetup, to("completeSetup"))
  }
  if (unread > 0) add("personal", NextStepCode.ReadPriorityFindings, to("listFindings", { delivery: "notify", unread: "true" }), unread)
  if (onboarding.isFirstVisit && knowledge.activeBeliefs > 0) add("personal", NextStepCode.ExploreBeliefs, to("listBeliefs", { state: "active" }), knowledge.activeBeliefs)
  if (!onboarding.isProfileComplete) add("personal", NextStepCode.CompleteProfile, to("updateProfile"))
  return steps
}

export function createGuidanceHandlers({ setup, countUnread, documents }: GuidancePorts): Pick<Handlers<typeof ASSISTANT_OPERATIONS>, "listNextSteps" | "getDocumentGuide"> {
  return {
    async listNextSteps({ principal, viewerId }) {
      const input = { params: {}, query: {}, body: undefined, principal, viewerId }
      const [progress, onboarding, unread] = await Promise.all([setup.getSetup(input), setup.getOnboarding(input), countUnread(viewerId)])
      return { steps: nextStepsOf(principal, progress, onboarding, unread) }
    },
    async getDocumentGuide() {
      const { formats, encoding, maxBytes, maxBeliefsPerVersion } = documents()
      return {
        limits: { extensions: formats.flatMap(({ extensions }) => extensions), encoding, maxBytes, maxBeliefsPerVersion },
        advice: ADVICE,
        template: TEMPLATE,
        operations: { preview: "previewDocument", add: "addDocument" },
      }
    },
  }
}

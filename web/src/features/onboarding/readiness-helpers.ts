import { type PrerequisiteId, type Readiness, type ReadinessAction, type ReadinessBlocker, SetupStepState } from "@beliefloop/contracts/http"

export const PREREQUISITE_META: Record<PrerequisiteId, { title: string; description: string }> = {
  admin_sign_in: {
    title: "Team sign-in",
    description: "Members can sign in and at least one workspace Admin exists.",
  },
  model_credential: {
    title: "AI model credentials",
    description: "Every active model role has a provider API key configured.",
  },
  source_connection: {
    title: "GitHub connection",
    description: "At least one enabled GitHub repository is readable (optional if using documents only).",
  },
  first_input: {
    title: "First knowledge input",
    description: "At least one team document, connected repository, or existing Belief.",
  },
  first_ingestion: {
    title: "Initial reading",
    description: "At least one submitted document or pull request has finished reading.",
  },
  first_belief: {
    title: "Initial team knowledge",
    description: "At least one Belief has been extracted into the shared Belief Space.",
  },
  processing: {
    title: "Background comparison",
    description: "The server can compare new Beliefs against existing knowledge.",
  },
}

export const READINESS_BLOCKER_LABELS: Record<ReadinessBlocker, string> = {
  sign_in_misconfigured: "Google sign-in configuration needs operator recovery",
  no_input: "No document, connected repository, or Belief has been added yet",
  access_unknown: "Repository access has not been checked yet",
  nothing_found: "Submitted sources finished reading and contained no extractable Beliefs",
  nothing_added: "No repository or document added yet",
  repositories_disabled: "All repositories are currently paused",
  access_refused: "GitHub refused access to the repository",
  model_key_missing: "A required model provider has no API key stored",
  model_rejected: "Model provider rejected the stored key or configuration",
  last_call_failed: "The most recent model call failed",
  paused: "Paid model calls are paused",
  some_failed: "Some inputs failed processing and need retry",
  background_off: "Background processing is turned off in deployment settings",
  switched_off: "Automatic investigation is switched off in runtime settings",
  not_run_here: "Background processing is disabled on this server",
  unreachable: "The workspace database is temporarily unreachable",
  not_prepared: "Search is still preparing",
}

export const READINESS_EXTRA_ACTION_LABELS: Record<"complete_setup" | "acknowledge_welcome" | "recover_sign_in", string> = {
  complete_setup: "Complete shared workspace setup",
  acknowledge_welcome: "Acknowledge personal welcome",
  recover_sign_in: "Recover sign-in configuration",
}

export function isActionableForCaller(action: ReadinessAction | null): boolean {
  return Boolean(action && action.canAct && action.operation !== null)
}

export function readinessSummaryCounts(readiness: Readiness): {
  requiredTotal: number
  requiredDone: number
  optionalTotal: number
  optionalDone: number
} {
  let requiredTotal = 0
  let requiredDone = 0
  let optionalTotal = 0
  let optionalDone = 0
  for (const item of readiness.prerequisites) {
    const done = item.state === SetupStepState.Done
    if (item.requirement === "required") {
      requiredTotal += 1
      if (done) requiredDone += 1
    } else {
      optionalTotal += 1
      if (done) optionalDone += 1
    }
  }
  return { requiredTotal, requiredDone, optionalTotal, optionalDone }
}

import type { ActionBy, NextActionCode, StatusReason } from "@beliefloop/contracts/http"

export const STATUS_REASON_LABELS: Record<StatusReason, string> = {
  ready: "Ready",
  unreachable: "Database unreachable",
  not_prepared: "Search index not prepared",

  model_key_missing: "Model credentials not configured",
  model_rejected: "Model provider rejected credentials or model",
  never_called: "Model has not been called yet",
  not_called_since_restart: "Model has not been called since restart",
  not_called_since_change: "Model has not been called since settings changed",
  last_call_succeeded: "Last model call succeeded",
  last_call_failed: "Last model call failed",

  switched_on: "Background checks enabled",
  serving: "Serving requests",
  background_off: "Background checks disabled",
  switched_off: "Switched off",
  paused: "Paid model calls paused",
  not_run_here: "Read-only server (no background computation)",

  nothing_added: "Nothing added yet",
  repositories_disabled: "All repositories disabled",
  access_refused: "GitHub access refused",
  sync_failed: "Repository sync failed",
  sync_due: "Repository sync pending",
  rate_limited: "GitHub rate limit reached",

  working: "Processing now",
  queued: "Queued to start",
  retry_scheduled: "Automatic retry scheduled",
  repository_paused: "Waiting while repository is paused",
  allowance_used: "Hourly analysis limit reached",
  some_failed: "Some inputs failed and need retry",
  last_task_failed: "Last task ended without a result",
  nothing_left: "Nothing left in queue",

  withheld: "Pending internal reviews are not shown",
}

export const NEXT_ACTION_LABELS: Record<NextActionCode, string> = {
  set_model_key: "Configure model API credentials and restart the server",
  correct_model_configuration: "Correct model configuration and restart the server",
  store_model_key: "Store a model API key in workspace settings",
  change_model_settings: "Update model configuration in workspace settings",
  turn_on_background_work: "Enable background processing and restart the server",
  restore_memory_database: "Restore the memory database so search index sync resumes",
  set_github_token: "Configure a GitHub token for private repositories or higher rate limits",
  add_document: "Add a team document",
  mark_guidance: "Mark an existing document as team guidance",
  add_repository: "Connect a GitHub repository",
  enable_repository: "Enable a paused repository",
  check_repository: "Check GitHub repository access",
  collect_earlier_pull_requests: "Run a backfill for earlier merged pull requests",
  retry_documents: "Retry failed document versions",
  retry_pull_requests: "Retry failed pull requests",
  retry_conclusions: "Retry failed resolution processing",
  resume_paid_calls: "Resume paid model calls",
  switch_on_investigation: "Switch on background investigations",
  wait: "No manual action needed",
}

export const ACTION_BY_LABELS: Record<ActionBy, string> = {
  operator: "Operator",
  admin: "Admin",
  member: "Any member",
  nobody: "Automatic",
}

export type OperationRoute = { to: "/sources" } | { to: "/findings" } | { to: "/settings/$section"; params: { section: "models" | "github" | "runtime" } }

export function routeForOperation(operation: string | null): OperationRoute | null {
  if (!operation) return null
  if (operation === "setModelCredential" || operation === "updateModelSettings") {
    return { to: "/settings/$section", params: { section: "models" } }
  }
  if (operation === "updateGitHubSettings") {
    return { to: "/settings/$section", params: { section: "github" } }
  }
  if (operation === "updateRuntimeSettings" || operation === "resumePaidCalls") {
    return { to: "/settings/$section", params: { section: "runtime" } }
  }
  if (
    operation === "addDocument" ||
    operation === "setDocument" ||
    operation === "retryDocumentVersion" ||
    operation === "addRepository" ||
    operation === "setRepository" ||
    operation === "checkRepository" ||
    operation === "backfillRepository" ||
    operation === "retryPullRequest"
  ) {
    return { to: "/sources" }
  }
  if (operation === "retryResolution") {
    return { to: "/findings" }
  }
  return null
}

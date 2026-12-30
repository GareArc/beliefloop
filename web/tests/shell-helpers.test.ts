import { OperationalState, PaidCallsPauseKind, type SystemStatus } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"
import { describe, expect, test } from "vitest"
import { deriveSystemStatusSummary, formatUnreadBadgeCount, isInboxPath } from "@/features/shell/shell-helpers"

function makeObservingStatus(): SystemStatus {
  const base = structuredClone(EXAMPLES.getStatus.response)
  base.database.core = { state: OperationalState.Idle, reason: "ready", action: null }
  base.database.memory = { state: OperationalState.Idle, reason: "ready", action: null }
  base.model = {
    ...base.model,
    state: OperationalState.Idle,
    reason: "last_call_succeeded",
    action: null,
    isConfigured: true,
    providersWithoutKey: [],
  }
  base.github = { ...base.github, state: OperationalState.Idle, reason: "nothing_left", action: null, until: null }
  base.documents = { ...base.documents, state: OperationalState.Idle, reason: "nothing_left", action: null, until: null }
  base.pullRequests = {
    ...base.pullRequests,
    state: OperationalState.Idle,
    reason: "nothing_left",
    action: null,
    until: null,
    counts: { waiting: 0, retrying: 0, held: 0, running: 0, admitted: 1, empty: 0, failed: 0 },
  }
  base.conclusions = { ...base.conclusions, state: OperationalState.Idle, reason: "nothing_added", action: null, until: null }
  base.investigation = {
    ...base.investigation,
    state: OperationalState.Idle,
    reason: "nothing_left",
    action: null,
    until: null,
    counts: { waitingBeliefs: 0, waiting: 0, retrying: 0, running: 0, completed: 1, failed: 0 },
  }
  return base
}

function makeFreshWorkspaceStatus(): SystemStatus {
  const status = makeObservingStatus()
  const emptyCounts = { waiting: 0, retrying: 0, held: 0, running: 0, admitted: 0, empty: 0, failed: 0 }
  status.model = {
    ...status.model,
    state: OperationalState.Unknown,
    reason: "never_called",
    isConfigured: true,
    providersWithoutKey: [],
    lastCall: null,
  }
  status.github = {
    ...status.github,
    state: OperationalState.Idle,
    reason: "nothing_added",
    lastActivityAt: null,
    repositories: { total: 0, enabled: 0, connected: 0, refused: 0, paused: 0, syncing: 0 },
  }
  status.documents = { ...status.documents, state: OperationalState.Idle, reason: "nothing_added", lastActivityAt: null, counts: { ...emptyCounts } }
  status.pullRequests = { ...status.pullRequests, state: OperationalState.Idle, reason: "nothing_added", lastActivityAt: null, counts: { ...emptyCounts } }
  status.conclusions = { ...status.conclusions, state: OperationalState.Idle, reason: "nothing_added", lastActivityAt: null, counts: { ...emptyCounts } }
  status.beliefs = { active: 0, retired: 0, lastActivityAt: null }
  status.investigation = {
    ...status.investigation,
    state: OperationalState.Idle,
    reason: "nothing_left",
    lastFinishedAt: null,
    counts: { waitingBeliefs: 0, waiting: 0, retrying: 0, running: 0, completed: 0, failed: 0 },
  }
  return status
}

describe("formatUnreadBadgeCount", () => {
  test("hides zero and negative counts, displays exact 1-99, and caps above 99 at 99+", () => {
    expect(formatUnreadBadgeCount(0)).toBeNull()
    expect(formatUnreadBadgeCount(-5)).toBeNull()
    expect(formatUnreadBadgeCount(Number.NaN)).toBeNull()
    expect(formatUnreadBadgeCount(1)).toBe("1")
    expect(formatUnreadBadgeCount(42)).toBe("42")
    expect(formatUnreadBadgeCount(99)).toBe("99")
    expect(formatUnreadBadgeCount(100)).toBe("99+")
    expect(formatUnreadBadgeCount(1234)).toBe("99+")
  })
})

describe("isInboxPath", () => {
  test("matches root, /inbox, and /inbox/* ticket detail routes only", () => {
    expect(isInboxPath("/")).toBe(true)
    expect(isInboxPath("/inbox")).toBe(true)
    expect(isInboxPath("/inbox/ticket-123")).toBe(true)
    expect(isInboxPath("/findings")).toBe(false)
    expect(isInboxPath("/knowledge")).toBe(false)
    expect(isInboxPath("/inbox-archive")).toBe(false)
  })
})

describe("deriveSystemStatusSummary (9-state system run state machine)", () => {
  const adminPerms = { canManageSources: true, canManageWorkspace: true }

  test("1. gray · awaiting_sources when no materials exist yet", () => {
    const summary = deriveSystemStatusSummary(makeFreshWorkspaceStatus(), adminPerms)
    expect(summary.runState).toBe("awaiting_sources")
    expect(summary.color).toBe("gray")
  })

  test("2. gray · awaiting_model when materials exist but model configuration is missing", () => {
    const status = makeFreshWorkspaceStatus()
    status.documents.reason = "model_key_missing"
    status.documents.state = OperationalState.Unconfigured
    status.documents.counts.waiting = 2
    status.model.state = OperationalState.Unconfigured
    status.model.reason = "model_key_missing"
    status.model.isConfigured = false
    status.model.providersWithoutKey = ["openai"]

    const summary = deriveSystemStatusSummary(status, adminPerms)
    expect(summary.runState).toBe("awaiting_model")
    expect(summary.color).toBe("gray")
    expect(summary.items.some(item => item.detail?.includes("openai"))).toBe(true)
  })

  test("3. amber · awaiting_authorization when model is configured and pauseKind is awaiting_start", () => {
    const status = makeFreshWorkspaceStatus()
    status.documents.reason = "paused"
    status.documents.state = OperationalState.Paused
    status.documents.counts.waiting = 1
    status.model.state = OperationalState.Paused
    status.model.reason = "paused"
    status.model.pauseKind = PaidCallsPauseKind.AwaitingStart
    status.model.lastCall = null
    status.model.action = { code: "resume_paid_calls", by: "admin", operation: "resumePaidCalls" }

    const summary = deriveSystemStatusSummary(status, adminPerms)
    expect(summary.runState).toBe("awaiting_authorization")
    expect(summary.color).toBe("amber")
    expect(summary.canResumePaidCalls).toBe(true)

    // Manual admin pause even before any run must stay gray paused, not awaiting_authorization
    const manualFreshPause = structuredClone(status)
    manualFreshPause.model.pauseKind = PaidCallsPauseKind.AdminPaused
    expect(deriveSystemStatusSummary(manualFreshPause, adminPerms).runState).toBe("paused")

    // Non-key config problem hidden behind pause (isConfigured: false, providersWithoutKey: []) yields awaiting_model
    const brokenWhilePaused = structuredClone(status)
    brokenWhilePaused.model.isConfigured = false
    brokenWhilePaused.model.providersWithoutKey = []
    expect(deriveSystemStatusSummary(brokenWhilePaused, adminPerms).runState).toBe("awaiting_model")
  })

  test("4. blue · first_analyzing when first batch is running before any completed analysis", () => {
    const status = makeFreshWorkspaceStatus()
    status.documents.state = OperationalState.Running
    status.documents.reason = "working"
    status.documents.counts.running = 1
    status.documents.counts.waiting = 2

    const summary = deriveSystemStatusSummary(status, adminPerms)
    expect(summary.runState).toBe("first_analyzing")
    expect(summary.color).toBe("blue")
    expect(summary.batchProgress).toEqual({
      running: 1,
      waiting: 2,
      completed: 0,
      failed: 0,
      total: 3,
      documents: { completed: 0, total: 3, running: 1, waiting: 2 },
      pullRequests: { completed: 0, total: 0, running: 0, waiting: 0 },
    })
  })

  test("5. green · observing when auto observation is enabled with no active tasks", () => {
    const summary = deriveSystemStatusSummary(makeObservingStatus(), adminPerms)
    expect(summary.runState).toBe("observing")
    expect(summary.color).toBe("green")
    expect(summary.items).toEqual([])
    expect(summary.syncTimestamps.latestAt).toBeTruthy()
    expect(summary.healthyChecks).toHaveLength(5)
  })

  test("6. blue · analyzing when routine tasks are running after initial batch", () => {
    const status = makeObservingStatus()
    status.documents.state = OperationalState.Waiting
    status.documents.reason = "queued"
    status.documents.counts.waiting = 1
    status.investigation.state = OperationalState.Running
    status.investigation.reason = "working"
    status.investigation.counts.running = 2
    status.investigation.counts.waitingBeliefs = 3

    const summary = deriveSystemStatusSummary(status, adminPerms)
    expect(summary.runState).toBe("analyzing")
    expect(summary.color).toBe("blue")
    expect(summary.ongoingWork).toEqual({
      running: 2,
      waiting: 1,
      waitingBeliefs: 3,
      githubSyncing: 0,
      documents: { running: 0, waiting: 1 },
      pullRequests: { running: 0, waiting: 0 },
      conclusions: { running: 0, waiting: 0 },
      investigation: { running: 2, waiting: 0, waitingBeliefs: 3 },
    })
  })

  test("7. amber · partial_error when an individual source or module fails while other work continues", () => {
    const summary = deriveSystemStatusSummary(EXAMPLES.getStatus.response, adminPerms)
    expect(summary.runState).toBe("partial_error")
    expect(summary.color).toBe("amber")
    expect(summary.items.some(item => item.id === "pull-requests")).toBe(true)
  })

  test("8. gray · paused when admin pauses paid calls after prior runs, while reporting active GitHub sources still syncing", () => {
    const status = makeObservingStatus()
    status.model.state = OperationalState.Paused
    status.model.reason = "paused"
    status.model.pauseKind = PaidCallsPauseKind.AdminPaused
    status.model.action = { code: "resume_paid_calls", by: "admin", operation: "resumePaidCalls" }
    status.investigation.state = OperationalState.Paused
    status.investigation.reason = "paused"

    const summary = deriveSystemStatusSummary(status, adminPerms)
    expect(summary.runState).toBe("paused")
    expect(summary.color).toBe("gray")
    expect(summary.pauseScope?.paidCallsPaused).toBe(true)
    expect(summary.pauseScope?.activeSourcesSyncing).toBe(true)
    expect(summary.pauseScope?.enabledRepos).toBe(1)
  })

  test("9. red · error when core database or model processing is confirmed unavailable", () => {
    const status = makeObservingStatus()
    status.database.memory = {
      state: OperationalState.Failed,
      reason: "not_prepared",
      action: { code: "restore_memory_database", by: "operator", operation: null },
    }
    status.pullRequests.state = OperationalState.Degraded
    status.pullRequests.reason = "some_failed"
    status.investigation.state = OperationalState.Running
    status.investigation.reason = "working"

    const summary = deriveSystemStatusSummary(status, adminPerms)
    expect(summary.runState).toBe("error")
    expect(summary.color).toBe("red")
    expect(summary.items[0]?.id).toBe("db-memory")
    expect(summary.diagnosticSummary).toMatchObject({
      affectedLabels: ["Memory index"],
      requiresOperator: true,
    })
  })

  test("respects source and workspace permissions when attaching remediation routes and resume capability", () => {
    const status = makeObservingStatus()
    status.model.state = OperationalState.Paused
    status.model.reason = "paused"
    status.pullRequests.state = OperationalState.Degraded
    status.pullRequests.reason = "some_failed"
    status.pullRequests.action = { code: "retry_pull_requests", by: "admin", operation: "retryPullRequest" }

    const memberSummary = deriveSystemStatusSummary(status, { canManageSources: false, canManageWorkspace: false })
    expect(memberSummary.canResumePaidCalls).toBe(false)
    expect(memberSummary.items.find(item => item.id === "pull-requests")?.actionRoute).toBeNull()
  })
})

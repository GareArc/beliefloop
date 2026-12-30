import { describe, expect, test } from "bun:test"
import { PaidCallsPauseKind, SystemStatus } from "@beliefloop/contracts/http"
import { type ControlFacts, createStatusHandlers, type OperationalRecords, type ProcessFacts, type WorkFacts } from "../../src/application/status"
import type { ModelReadiness } from "../../src/modules/models"

const EMPTY_WORK: WorkFacts = {
  waiting: 0,
  retrying: 0,
  held: 0,
  running: 0,
  admitted: 0,
  empty: 0,
  failed: 0,
  isDue: false,
  nextAttemptAt: null,
  paused: 0,
  pausedUntil: null,
  retryable: 0,
  lastActivityAt: null,
  lastSucceededAt: null,
}

function makeHandlers({
  readiness = { version: 1, canStoreKeys: true, changedAt: null, problems: [] },
  control = { arePaidCallsPaused: false, paidCallsPauseKind: null, isInvestigating: true },
  lastCall = null,
}: {
  readiness?: ModelReadiness
  control?: ControlFacts
  lastCall?: { at: string; failureCode: "misconfigured" | "unavailable" | null } | null
} = {}) {
  const records: OperationalRecords = {
    intake: async () => ({ documents: EMPTY_WORK, pullRequests: EMPTY_WORK, documentCount: 0, guidanceCount: 0 }),
    repositories: async () => [],
    conclusions: async () => EMPTY_WORK,
    beliefs: async () => ({ active: 0, retired: 0, lastActivityAt: null }),
    investigation: async () => ({
      counts: { waitingBeliefs: 0, waiting: 0, retrying: 0, running: 0, completed: 0, failed: 0 },
      isRejected: false,
      isDue: false,
      nextAttemptAt: null,
      hasNews: false,
      heldUntil: null,
      lastFinishedAt: null,
      lastFailedAt: null,
    }),
    lastModelCall: async () => lastCall,
    lastPublication: async () => null,
  }
  const process: ProcessFacts = {
    startedAt: new Date("2026-12-20T09:00:00.000Z"),
    backgroundWork: "full",
    models: async () => readiness,
    hasGitHubToken: async () => false,
    areSourcesHalted: () => false,
    areConclusionsHalted: () => false,
    isInvestigationHalted: async () => false,
    isMaintenanceHalted: async () => false,
    isAssistantHalted: async () => false,
  }
  return createStatusHandlers({
    records,
    probe: async () => ({ core: { ready: true }, memory: { ready: true, database: "reachable" } }),
    process,
    control: async () => control,
    now: () => new Date("2026-12-20T09:15:00.000Z"),
  })
}

describe("status handlers: paid-call pauseKind & model.isConfigured", () => {
  test("exposes pauseKind null when active, awaiting_start before first authorization, and admin_paused on manual pause", async () => {
    const active = SystemStatus.parse(await makeHandlers().getStatus())
    expect(active.model).toMatchObject({ state: "unknown", reason: "never_called", isConfigured: true, pauseKind: null })

    const awaiting = SystemStatus.parse(
      await makeHandlers({
        control: { arePaidCallsPaused: true, paidCallsPauseKind: PaidCallsPauseKind.AwaitingStart, isInvestigating: true },
      }).getStatus(),
    )
    expect(awaiting.model).toMatchObject({ state: "paused", reason: "paused", isConfigured: true, pauseKind: PaidCallsPauseKind.AwaitingStart })

    const manual = SystemStatus.parse(
      await makeHandlers({
        control: { arePaidCallsPaused: true, paidCallsPauseKind: PaidCallsPauseKind.AdminPaused, isInvestigating: true },
      }).getStatus(),
    )
    expect(manual.model).toMatchObject({ state: "paused", reason: "paused", isConfigured: true, pauseKind: PaidCallsPauseKind.AdminPaused })
  })

  test("marks model.isConfigured false on non-key shared role config problems even while paused, while ignoring assistant-only problems and runtime rejections", async () => {
    const pausedWithBrokenAddress = SystemStatus.parse(
      await makeHandlers({
        readiness: {
          version: 1,
          canStoreKeys: true,
          changedAt: null,
          problems: [{ role: "skeptic", code: "address_not_approved" }],
        },
        control: { arePaidCallsPaused: true, paidCallsPauseKind: PaidCallsPauseKind.AwaitingStart, isInvestigating: true },
      }).getStatus(),
    )
    expect(pausedWithBrokenAddress.model).toMatchObject({
      state: "paused",
      reason: "paused",
      isConfigured: false,
      providersWithoutKey: [],
      pauseKind: PaidCallsPauseKind.AwaitingStart,
    })

    const assistantOnlyProblem = SystemStatus.parse(
      await makeHandlers({
        readiness: {
          version: 1,
          canStoreKeys: true,
          changedAt: null,
          problems: [{ role: "assistant", code: "address_not_approved" }],
        },
      }).getStatus(),
    )
    expect(assistantOnlyProblem.model).toMatchObject({ isConfigured: true, providersWithoutKey: [], reason: "never_called" })

    const runtimeRejectionOnly = SystemStatus.parse(
      await makeHandlers({
        lastCall: { at: "2026-12-20T09:10:00.000Z", failureCode: "misconfigured" },
      }).getStatus(),
    )
    expect(runtimeRejectionOnly.model).toMatchObject({ state: "unconfigured", reason: "model_rejected", isConfigured: true, pauseKind: null })
  })
})

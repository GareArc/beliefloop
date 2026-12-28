import { EXAMPLES } from "@beliefloop/contracts/http/examples"
import { describe, expect, test } from "vitest"
import {
  classifyDiscoveredRepo,
  classifySecretState,
  computeSectionAttention,
  describeModelServerChanges,
  isSettingsSection,
} from "@/features/settings/settings-helpers"

describe("web settings helpers", () => {
  test("validates settings sections", () => {
    expect(isSettingsSection("models")).toBe(true)
    expect(isSettingsSection("github")).toBe(true)
    expect(isSettingsSection("sign-in")).toBe(true)
    expect(isSettingsSection("runtime")).toBe(true)
    expect(isSettingsSection("workspace")).toBe(true)
    expect(isSettingsSection("unknown")).toBe(false)
    expect(isSettingsSection(undefined)).toBe(false)
  })

  test("classifies secret states without exposing values", () => {
    expect(classifySecretState({ isSet: true, isReadable: true })).toBe("set")
    expect(classifySecretState({ isSet: false, isReadable: true })).toBe("missing")
    expect(classifySecretState({ isSet: false, isReadable: false })).toBe("unreadable")
    expect(classifySecretState({ isSet: true, isReadable: false })).toBe("unreadable")
  })

  test("describes server changes on 409 conflict", () => {
    const before = EXAMPLES.getModelSettings.response
    const after = {
      ...before,
      version: before.version + 1,
      generation: { ...before.generation, profile: "changed-profile" },
      concurrentCalls: { ...before.concurrentCalls, value: before.concurrentCalls.value + 2 },
    }
    const summary = describeModelServerChanges(before, after)
    expect(summary.some(line => line.includes("changed-profile"))).toBe(true)
    expect(summary.some(line => line.includes("Concurrent calls"))).toBe(true)
  })

  test("classifies discovered GitHub repositories accurately", () => {
    const baseRepo = EXAMPLES.discoverRepositories.response.items[0]!
    expect(classifyDiscoveredRepo({ ...baseRepo, subscription: null })).toBe("not_imported")
    expect(classifyDiscoveredRepo({ ...baseRepo, subscription: { enabled: true, archivedAt: null } })).toBe("active")
    expect(classifyDiscoveredRepo({ ...baseRepo, subscription: { enabled: false, archivedAt: null } })).toBe("disabled")
    expect(classifyDiscoveredRepo({ ...baseRepo, subscription: { enabled: false, archivedAt: "2026-12-20T09:00:00.000Z" } })).toBe("archived")
  })

  test("computes section attention flags from system status", () => {
    const status = EXAMPLES.getStatus.response
    const attention = computeSectionAttention({
      ...status,
      model: { ...status.model, state: "unconfigured", providersWithoutKey: ["deepseek"] },
      github: { ...status.github, state: "idle" },
    })
    expect(attention.models).toBe(true)
    expect(attention.github).toBe(false)
  })
})

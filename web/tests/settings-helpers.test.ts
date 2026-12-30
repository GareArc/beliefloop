import { EXAMPLES } from "@beliefloop/contracts/http/examples"
import { describe, expect, test } from "vitest"
import {
  classifyDiscoveredRepo,
  classifySecretState,
  computeSectionAttention,
  describeModelServerChanges,
  describeRuntimeServerChanges,
  describeSignInServerChanges,
  describeWorkspaceServerChanges,
  effectiveLimitText,
  formatBytesShort,
  isRuntimeValuesDirty,
  isSettingsSection,
  isValidMaxRequestBytes,
  requiresKeepKeyConfirmation,
  validateRuntimeValues,
  withBeliefsPerHour,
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
    expect(classifyDiscoveredRepo({ ...baseRepo, subscription: { enabled: true, continuousSync: true, archivedAt: null } })).toBe("active")
    expect(classifyDiscoveredRepo({ ...baseRepo, subscription: { enabled: false, continuousSync: true, archivedAt: null } })).toBe("disabled")
    expect(classifyDiscoveredRepo({ ...baseRepo, subscription: { enabled: false, continuousSync: true, archivedAt: "2026-12-20T09:00:00.000Z" } })).toBe(
      "archived",
    )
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

  test("reports deployment limits when effective runtime differs from configured values", () => {
    expect(effectiveLimitText(50, 20, "per hour")).toBe("Deployment allows: 20 per hour")
    expect(effectiveLimitText(20, 20, "per hour")).toBeNull()
    expect(effectiveLimitText(true, false)).toBe("Deployment allows: Off")
    expect(effectiveLimitText(false, false)).toBeNull()
  })

  test("clamps inferredBeliefsPerHour when lowering beliefsPerHour and summarizes conflicts", () => {
    const runtime = EXAMPLES.getRuntimeSettings.response
    const lowered = withBeliefsPerHour(
      {
        ...runtime.values,
        investigation: { ...runtime.values.investigation, beliefsPerHour: 40, inferredBeliefsPerHour: 25 },
      },
      10,
    )
    expect(lowered.investigation.beliefsPerHour).toBe(10)
    expect(lowered.investigation.inferredBeliefsPerHour).toBe(10)
    expect(isRuntimeValuesDirty(runtime.values, lowered)).toBe(true)

    const diff = describeRuntimeServerChanges(runtime, { ...runtime, version: runtime.version + 1, values: lowered })
    expect(diff.some(line => line.includes("Beliefs per hour"))).toBe(true)

    const ws = EXAMPLES.getWorkspace.response
    const wsDiff = describeWorkspaceServerChanges(ws, { ...ws, version: ws.version + 1, name: "New Team Name" })
    expect(wsDiff[0]).toContain("New Team Name")

    const signIn = EXAMPLES.getSignInSettings.response
    const signInDiff = describeSignInServerChanges(signIn, { ...signIn, version: signIn.version + 1, allowedDomain: "next.example.com" })
    expect(signInDiff[0]).toContain("next.example.com")
  })

  test("validates advanced profile byte limits, keepKey requirement, and runtime inferred cap", () => {
    expect(isValidMaxRequestBytes(1024)).toBe(true)
    expect(isValidMaxRequestBytes(1024 * 1024)).toBe(true)
    expect(isValidMaxRequestBytes(512)).toBe(false)
    expect(formatBytesShort(1024 * 1024)).toBe("1 MiB")
    expect(formatBytesShort(65_536)).toBe("64 KiB")

    const provider = {
      name: "acme",
      adapter: "openai_compatible",
      baseUrl: "https://old.example/v1",
      builtInBaseUrl: "https://old.example/v1",
      canChangeBaseUrl: true,
      credential: { isSet: true, isReadable: true },
    }
    expect(requiresKeepKeyConfirmation(provider, "https://new.example/v1")).toBe(true)
    expect(requiresKeepKeyConfirmation(provider, "https://old.example/v1")).toBe(false)
    expect(requiresKeepKeyConfirmation({ ...provider, credential: { isSet: false, isReadable: true } }, "https://new.example/v1")).toBe(false)

    const runtime = EXAMPLES.getRuntimeSettings.response.values
    expect(
      validateRuntimeValues({
        ...runtime,
        investigation: { ...runtime.investigation, beliefsPerHour: 10, inferredBeliefsPerHour: 15 },
      }),
    ).not.toBeNull()
    expect(
      validateRuntimeValues({
        ...runtime,
        investigation: { ...runtime.investigation, beliefsPerHour: 10, inferredBeliefsPerHour: 10 },
      }),
    ).toBeNull()
  })
})

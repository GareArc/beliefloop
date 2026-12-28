import { describe, expect, test } from "bun:test"
import { OperationError, OperationErrorCode } from "@beliefloop/contracts"
import { ApiError, ApiErrorCode, AuditActionName, AuditActorKind, type AuditEvent, AuditOutcomeName, AuditTargetKind } from "@beliefloop/contracts/http"
import { audited, explain } from "../../src/application/audit"
import { createFixtureWorkspace } from "../../src/http/fixture-workspace"
import { type AnyAction, type AnyTarget, AuditAction, type AuditActor, type AuditEntry, type AuditOutcome, AuditTarget, RecordedElsewhere, REFUSALS_PER_MINUTE } from "../../src/modules/audit"
import { StateConflict } from "../../src/modules/sources"
import { auditWith, memoryAudit } from "../audit"
import { ControlledClock } from "../clock"
import { principalOf } from "../identity"

const entry: AuditEntry = { actor: { kind: "member", memberId: "alex" }, action: AuditAction.WorkTriggered, target: null, details: { asked: true } }
const fail = (error: unknown) => () => Promise.reject(error)

// Both directions, checked by the compiler: what the module writes is what the contract names.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
const agreed: [Same<AnyAction, AuditActionName>, Same<AnyTarget, AuditTargetKind>, Same<AuditOutcome, AuditOutcomeName>, Same<AuditActor["kind"], AuditActorKind>] = [true, true, true, true]

test("the contract names every action and target of the module", () => {
  expect(agreed).toEqual([true, true, true, true])
  expect(Object.values(AuditActionName).toSorted() as string[]).toEqual([...Object.values(AuditAction), ...Object.values(RecordedElsewhere)].toSorted())
  expect(Object.values(AuditTargetKind).toSorted() as string[]).toEqual([...Object.values(AuditTarget), "settings", "workspace"].toSorted())
})

describe("an attempt", () => {
  test("is recorded before it begins and settled with what came of it", async () => {
    const { audit, records } = memoryAudit()
    const result = await audit.attempt(
      entry,
      async () => {
        expect(records).toMatchObject([{ outcome: "started", endedAt: null }])
        return 3
      },
      started => ({ details: { started } }),
    )
    expect([result, records]).toMatchObject([3, [{ outcome: "applied", reason: null, details: { asked: true, started: 3 } }]])
    expect(records[0]!.endedAt).not.toBeNull()
  })

  test("never begins without its record", async () => {
    const { store } = memoryAudit()
    const audit = auditWith({ ...store, add: fail(new OperationError(OperationErrorCode.Unavailable, "down")) })
    let isDone = false
    await expect(audit.attempt(entry, async () => (isDone = true))).rejects.toMatchObject({ code: "unavailable" })
    expect(isDone).toBe(false)
  })

  test("stays `started` if its end cannot be stored, and keeps its own result", async () => {
    const logged: unknown[] = []
    const { store, records } = memoryAudit()
    const audit = auditWith({ ...store, end: fail(new Error("kestrel")) }, undefined, (...line) => void logged.push(line))
    expect(await audit.attempt(entry, async () => "done")).toBe("done")
    await expect(audit.attempt(entry, fail(new Error("own")))).rejects.toThrow("own")
    expect(records.map(({ outcome }) => outcome)).toEqual(["started", "started"])
    expect(logged).toEqual(Array(2).fill(["audit_not_recorded", { action: "work.triggered", code: "internal" }]))
  })

  test("tells a refusal from what broke off, by a code and never by words", async () => {
    const cases: [unknown, string, string][] = [
      [new ApiError(ApiErrorCode.NotFound, "kestrel"), "refused", "not_found"],
      [new ApiError(ApiErrorCode.Unavailable, "kestrel"), "failed", "unavailable"],
      [new StateConflict("kestrel"), "refused", "conflict"],
      [new OperationError(OperationErrorCode.InvalidInput, "kestrel"), "refused", "invalid_input"],
      [new OperationError(OperationErrorCode.Timeout, "kestrel"), "failed", "timeout"],
      [new TypeError("kestrel"), "failed", "internal"],
    ]
    const { audit, records } = memoryAudit()
    for (const [error, outcome, reason] of cases) {
      expect(explain(error)).toEqual({ outcome, reason } as never)
      await expect(audit.attempt(entry, fail(error))).rejects.toBe(error)
      expect(records.at(-1)).toMatchObject({ outcome, reason })
    }
    expect(JSON.stringify(records)).not.toContain("kestrel")
  })
})

test("refusals have a limit per minute and kind of actor, and nothing about them rejects", async () => {
  const clock = new ControlledClock()
  const { audit, records, store } = memoryAudit(clock)
  const stranger: AuditEntry = { actor: { kind: "unknown" }, action: AuditAction.SignedIn, target: null }
  for (let i = 0; i < REFUSALS_PER_MINUTE + 3; i++) await audit.refused(stranger, "expired")
  await audit.refused(entry, "forbidden")
  expect(records).toHaveLength(REFUSALS_PER_MINUTE + 1)
  await clock.advance(60_000)
  await audit.refused(stranger, "expired")
  await audit.refused(stranger, "expired")
  expect(records.slice(-2).map(({ details }) => details)).toEqual([{ omitted: 3 }, {}])
  await auditWith({ ...store, add: fail(new Error("down")) }).refused(stranger, "expired")
})

test("a check of a change goes through unrecorded, and an operation without a rule as it is", async () => {
  const { audit, records } = memoryAudit()
  const handlers = audited(audit, { change: async (_: object) => "changed", read: async (_: object) => "read" }, { change: { of: () => ({ action: AuditAction.SignInPrepared, target: null }) } })
  const input = { principal: principalOf("alex", "admin"), params: {} }
  expect([await handlers.change({ ...input, body: { validateOnly: true } }), await handlers.read(input), records]).toEqual(["changed", "read", []])
  await handlers.change({ ...input, body: {} })
  expect(records).toMatchObject([{ actor: { kind: "member", memberId: "alex" }, outcome: "applied" }])
})

test("the fixture filters and pages like a server", async () => {
  const { listAuditEvents } = createFixtureWorkspace()
  const list = (query: object) => listAuditEvents({ params: {}, query: { limit: 50, ...query }, body: undefined, principal: principalOf("alex", "admin"), viewerId: "alex" } as never)
  const all: AuditEvent[] = (await list({})).items
  const first = await list({ limit: 3 })
  expect([first.items, (await list({ after: first.nextAfter })).items]).toEqual([all.slice(0, 3), all.slice(3)])
  expect((await list({ outcome: "refused" })).items).toEqual(all.filter(({ outcome }) => outcome === "refused"))
  await expect(list({ after: "audit:99" })).rejects.toMatchObject({ code: "invalid_input" })
})

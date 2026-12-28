import type { Id } from "@beliefloop/contracts"
import type { Clock } from "../../shared/clock"
import type { Log } from "../../shared/log"
import type { AuditActor, AuditDetails, AuditEntry, AuditOutcome, AuditRecord, AuditStore } from "./ports"

export * from "./ports"

// Who did what to the administration of this workspace, and who signed in. It is an account for Admins and no Activity:
// members never see it, and nothing in the product decides by it.
//
// No action goes through without its record. An owner that writes in a transaction of its own stores what `settled` returns
// in the same one. Everything else runs in `attempt`, which records the intent first.

export type AuditFailure = { outcome: "refused" | "failed"; reason: string }
// What only the result tells.
export type AuditConclusion = { outcome?: "applied" | "unchanged"; target?: AuditEntry["target"]; details?: AuditDetails }

export type Audit = {
  settled(entry: AuditEntry & { outcome: Exclude<AuditOutcome, "started">; reason?: string }): AuditRecord
  // Rejects without starting `work` if the intent cannot be recorded. Afterwards it settles like `work`, whatever becomes of
  // the record: one whose end could not be stored stays `started`.
  attempt<T>(entry: AuditEntry, work: () => Promise<T>, conclude?: (result: T) => AuditConclusion): Promise<T>
  // For what was refused before anything began. It never rejects, because nothing goes through either way. So that nobody can
  // fill the table from outside, each kind of actor has a limit per minute, and the next record tells how many it left out.
  refused(entry: AuditEntry, reason: string): Promise<void>
}

export type AuditPorts = {
  store: AuditStore
  clock: Clock
  log: Log
  // The same for everything that one request does. Null outside of one.
  correlationId(): Id | null
  // A code for what `work` rejected with, and never its words.
  explain(error: unknown): AuditFailure
}

const MINUTE_MS = 60_000
export const REFUSALS_PER_MINUTE = 30

export function createAudit({ store, clock, log, correlationId, explain }: AuditPorts): Audit {
  const now = () => clock.now().toISOString()
  const windows = new Map<AuditActor["kind"], { since: number; count: number; omitted: number }>()

  function build({ details = {}, ...entry }: AuditEntry, outcome: AuditOutcome, reason: string | null): AuditRecord {
    const at = now()
    return { ...entry, details, at, outcome, reason, correlationId: correlationId(), endedAt: outcome === "started" ? null : at }
  }
  const notRecorded = ({ action }: AuditEntry, error: unknown) => log("audit_not_recorded", { action, code: explain(error).reason })

  return {
    settled: ({ outcome, reason, ...entry }) => build(entry, outcome, reason ?? null),

    async attempt(entry, work, conclude = () => ({})) {
      const started = build(entry, "started", null)
      const id = await store.add(started)
      const end = async ({ outcome, reason, target = started.target, details }: { outcome: AuditOutcome; reason?: string } & Omit<AuditConclusion, "outcome">) => {
        try {
          await store.end(id, { outcome, reason: reason ?? null, target, details: { ...started.details, ...details }, endedAt: now() })
        } catch (error) {
          notRecorded(entry, error)
        }
      }
      let result
      try {
        result = await work()
      } catch (error) {
        await end(explain(error))
        throw error
      }
      const { outcome = "applied", ...more } = conclude(result)
      await end({ outcome, ...more })
      return result
    },

    async refused(entry, reason) {
      const at = clock.now().getTime()
      const { kind } = entry.actor
      let window = windows.get(kind)
      if (!window || at - window.since >= MINUTE_MS) windows.set(kind, (window = { since: at, count: 0, omitted: window?.omitted ?? 0 }))
      if (window.count >= REFUSALS_PER_MINUTE) {
        window.omitted++
        return
      }
      window.count++
      const { omitted } = window
      window.omitted = 0
      try {
        await store.add(build(omitted > 0 ? { ...entry, details: { ...entry.details, omitted } } : entry, "refused", reason))
      } catch (error) {
        window.omitted += omitted + 1
        notRecorded(entry, error)
      }
    },
  }
}

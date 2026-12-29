import { OperationError, OperationErrorCode, ProjectionStatus } from "@beliefloop/contracts"
import type { Health } from "../application/runtime"
import type { MemoryStorage } from "../infrastructure/postgres/memory-database"
import type { Interaction } from "../modules/interaction"
import type { Memory } from "../modules/memory"
import type { Notifications } from "../modules/notifications"
import type { Sources } from "../modules/sources"
import { createPeriodicTrigger, type PeriodicTrigger } from "../runtime/periodic"
import { type Clock, pause, within } from "../shared/clock"
import type { Log } from "../shared/log"
import { type Settings, stopTimeOf } from "./options"

// How often collection looks for due repositories and waiting documents. How often it asks GitHub is in SourcesPolicy.
const SOURCES_POLL_MS = 5_000
// How often the records are searched for something to tell. A client asks every ten seconds, so nobody would see a quicker
// one, and no write has to know that somebody is told of it.
export const NOTIFICATIONS_POLL_MS = 2_000

// Polls `sources`. Its stop ends in bounded time and once for all, so that `serve` can stop it beside the runs and `close`
// again.
export function pollSources(sources: Pick<Sources, "poll" | "stop">, clock: Clock, log: Log, settings: Pick<Settings, "graceMs">): PeriodicTrigger {
  const polling = createPeriodicTrigger(clock, SOURCES_POLL_MS, () => sources.poll())
  let stopped: Promise<void> | null = null
  return {
    start: () => polling.start(),
    stop() {
      const late = new OperationError(OperationErrorCode.Timeout, "Collection did not stop in time")
      const ended = Promise.all([sources.stop(), polling.stop()]).then(() => {})
      return (stopped ??= within(clock, stopTimeOf(settings), ended, late).catch(() => log("collection_not_stopped")))
    },
  }
}

// Catches the projection up on every tick and recomputes clusters at most every `clusterMs` once they are published. A
// failure is logged with its code only, once per run of failures, and retried on the next tick. The checkpoint never
// passes a commit that failed.
//
// Some failures stay until somebody changes the settings of the models, such as vectors of another length, and each useless
// answer can cost money. Those are tried again after a while only. A provider or a database that is down is tried again after
// twice as long each time. Both are tried at once when that version changes. A pause is asked about on every tick.
const LASTING: ReadonlySet<unknown> = new Set([OperationErrorCode.MalformedOutput, OperationErrorCode.Misconfigured, OperationErrorCode.InvalidInput])
const LASTING_MS = 5 * 60_000
const LONGEST_RETRY_MS = 60_000
export function maintainProjections(
  memory: Memory,
  storage: Pick<MemoryStorage, "prepare">,
  clock: Clock,
  log: Log,
  settingsVersion: () => Promise<number>,
  { projectionSyncMs, clusterMs }: Settings,
) {
  let stopping = new AbortController()
  let running: Promise<void> | null = null
  let clusteredAt = -Infinity
  let failing: OperationErrorCode | "defect" | null = null
  let held: { until: number; version: number } | null = null
  let failures = 0
  const health: Omit<Health, "isFailing"> = { lastSuccessAt: null, lastFailure: null }
  let clusterFailing: string | null = null
  const tick = async () => {
    let version: number | null = null
    try {
      // Once it has succeeded, this returns at once. Until then, every tick tries to prepare the Memory database again.
      await storage.prepare()
      if (held && held.version !== (await settingsVersion())) [held, failures] = [null, 0]
      if (held && clock.now().getTime() >= held.until) held = null
      if (held) await memory.sync.follow({ signal: stopping.signal })
      else {
        version = await settingsVersion()
        const report = await memory.sync.catchUp({ signal: stopping.signal })
        if (report.applied > 0 || report.activated) log("projection_synced", report)
        failing = null
        failures = 0
        health.lastSuccessAt = clock.now().toISOString()
      }
    } catch (error) {
      const { code } = toFailure(error)
      // Once per run of failures, so that a lasting outage does not flood the log.
      if (failing !== code && !stopping.signal.aborted) log("projection_sync_failed", { code })
      failing = code
      if (version !== null && code !== OperationErrorCode.Paused) {
        const wait = LASTING.has(code) ? LASTING_MS : Math.min(projectionSyncMs * 2 ** failures++, LONGEST_RETRY_MS)
        held = { until: clock.now().getTime() + wait, version }
      }
      health.lastFailure = { at: clock.now().toISOString(), code: code === "defect" ? OperationErrorCode.Unavailable : code }
    }
    if (clock.now().getTime() - clusteredAt < clusterMs || stopping.signal.aborted) return
    const started = clock.now().getTime()
    try {
      // Until something is published, the next tick tries again, so membership is ready soon after the first activation.
      if ((await memory.clusters.refresh()).status === ProjectionStatus.Ready) clusteredAt = started
      clusterFailing = null
    } catch (error) {
      const { code } = toFailure(error)
      if (clusterFailing !== code && !stopping.signal.aborted) log("cluster_refresh_failed", { code })
      clusterFailing = code
    }
  }
  // The timer and an investigation can both ask for a sync. One at a time is enough for the process.
  const sync = () => {
    if (stopping.signal.aborted) return Promise.resolve()
    running ??= tick().finally(() => {
      running = null
    })
    return running
  }
  const trigger = createPeriodicTrigger(clock, projectionSyncMs, sync)
  let callOff = () => {}
  return {
    // Of this process since its start.
    health: (): Health => ({ ...health, isFailing: failing !== null }),
    // Syncs at once and again after every interval until `done` aborts, so that one failure does not leave a waiting run
    // without an index. A sync that is already running may have read the Commit Log too early, so another one follows it.
    // One that still runs at the end goes on, and later reads use what it brings. It never rejects: a failure is logged
    // like that of any other tick.
    async syncUntil(done: AbortSignal): Promise<void> {
      await running
      while (!done.aborted && !stopping.signal.aborted) {
        await sync()
        await pause(clock, projectionSyncMs, done)
      }
    },
    // The first tick comes one interval after the start, so a process that is stopped at once has nothing to settle.
    start() {
      stopping = new AbortController()
      callOff = clock.after(projectionSyncMs, () => trigger.start())
    },
    async stop() {
      callOff()
      stopping.abort(new OperationError(OperationErrorCode.Cancelled, "The application is stopping"))
      await trigger.stop()
      await running
    },
  }
}

export type Projections = ReturnType<typeof maintainProjections>

// A failure is logged once per run of failures. What it left behind is due again when its lease runs out.
export function handResolutionsOver(interaction: Interaction, clock: Clock, log: Log, { pollMs }: Settings): PeriodicTrigger {
  let stopping = new AbortController()
  let failing: string | null = null
  let wasHalted = false
  const trigger = createPeriodicTrigger(clock, pollMs, async () => {
    try {
      for (const { ticketId, admission } of await interaction.processResolutions(stopping.signal)) {
        log("resolution_processed", { ticketId, status: admission?.status ?? "pending" })
      }
      const isHalted = interaction.isHalted()
      if (isHalted && !wasHalted) {
        log("resolutions_halted", { code: OperationErrorCode.Misconfigured, action: "Correct the model configuration. What waits then goes on by itself" })
      }
      wasHalted = isHalted
      failing = null
    } catch (error) {
      const { code } = toFailure(error)
      if (failing !== code && !stopping.signal.aborted) log("resolutions_not_processed", { code })
      failing = code
    }
  })
  return {
    start() {
      stopping = new AbortController()
      trigger.start()
    },
    async stop() {
      stopping.abort()
      await trigger.stop()
    },
  }
}

// A failure of the whole pass is logged once per run of failures. What was not told stays recorded where it happened, and
// the next tick of any process finds it.
export function tellMembers(notifications: Pick<Notifications, "deliver">, clock: Clock, log: Log): PeriodicTrigger {
  let stopping = new AbortController()
  let failing: string | null = null
  const trigger = createPeriodicTrigger(clock, NOTIFICATIONS_POLL_MS, async () => {
    try {
      const told = await notifications.deliver(stopping.signal)
      if (told > 0) log("notifications_delivered", { occurrences: told })
      failing = null
    } catch (error) {
      const { code } = toFailure(error)
      if (failing !== code && !stopping.signal.aborted) log("notifications_not_delivered", { code })
      failing = code
    }
  })
  return {
    start() {
      stopping = new AbortController()
      trigger.start()
    },
    async stop() {
      stopping.abort()
      await trigger.stop()
    },
  }
}

export const toFailure = (error: unknown) =>
  error instanceof OperationError ? error.toFailure() : { code: "defect" as const, message: "Unexpected failure" }

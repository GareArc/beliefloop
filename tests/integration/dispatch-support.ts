import { asc } from "drizzle-orm"
import type { Investigator, ReviewDesk, TraceEvent } from "../../contracts"
import { compose, type CompositionOptions, DEFAULT_SETTINGS, type Settings } from "../../src/composition"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { dispatchCursor, dispatches } from "../../src/infrastructure/postgres/schema/dispatch"
import { ControlledClock } from "../clock"
import { RecordingReviewDesk } from "../doubles/interaction"
import { SIMULATED_KEY, simulatedModels, simulatedServices } from "../simulated-services"
import { createEmptyDatabase, memoryUrlOf } from "./support"

process.env[SIMULATED_KEY] = "sk-simulated"

export type ArrangeOptions = {
  vendorUrl: string
  settings?: Partial<Settings>
  around?: (investigator: Investigator) => Investigator
  databaseUrl?: string
  clock?: ControlledClock
  desk?: ReviewDesk
}

// The application as the CLI composes it, on an empty PostgreSQL database and with a clock that the test moves. The
// Investigator, the projection and the Review Desk are SIMULATED. Lifecycle, Trace, dispatch and gateway are real.
export async function arrange(options: ArrangeOptions) {
  const { vendorUrl, around, clock = new ControlledClock(), desk = new RecordingReviewDesk() as ReviewDesk } = options
  const empty = options.databaseUrl ? null : await createEmptyDatabase()
  const databaseUrl = options.databaseUrl ?? empty!.url
  const logged: { event: string; fields: Record<string, unknown> }[] = []
  const listeners = new Set<() => void>()
  const log: CompositionOptions["log"] = (event, fields = {}) => {
    if (process.env.SHOW_LOG) console.log(event, JSON.stringify(fields))
    logged.push({ event, fields })
    for (const look of listeners) look()
  }
  // A pool that lost a connection often uses up the whole time.
  const settings = { ...DEFAULT_SETTINGS, databaseCloseMs: 1_000, ...options.settings }
  const app = await compose(
    { databaseUrl, memoryDatabaseUrl: memoryUrlOf(databaseUrl), host: "127.0.0.1", port: 0 },
    {
      log,
      clock,
      settings,
      modelConfig: simulatedModels(vendorUrl),
      bindServices: platform => simulatedServices(platform, desk, around),
    },
  )
  const { db } = app.database
  const traces = createPostgresTraceStore(app.database)
  const { runtime, investigate } = app.investigations!
  return {
    databaseUrl,
    settings,
    clock,
    desk,
    logged,
    runtime,
    investigate,
    core: app.core,
    database: app.database,
    events: (event: string) => logged.filter(entry => entry.event === event).map(({ fields }) => fields),
    // Resolves once the application has logged this event `times` times since it was composed.
    until: (event: string, times = 1) =>
      new Promise<void>(resolve => {
        const look = () => {
          if (logged.filter(entry => entry.event === event).length < times) return
          listeners.delete(look)
          resolve()
        }
        listeners.add(look)
        look()
      }),
    tasks: () => db.select().from(dispatches).orderBy(asc(dispatches.minWatermark), asc(dispatches.taskId)),
    cursor: async () => (await db.select().from(dispatchCursor))[0]!.watermark,
    commits: () => app.core.read({ after: 0, limit: 10_000 }),
    async runsOf(taskId: string): Promise<TraceEvent[][]> {
      const runs = await Promise.all((await traces.runsOf(taskId)).map(runId => traces.findRun(runId)))
      return runs.map(run => run!.events)
    },
    async end() {
      await runtime.stop()
      await app.close()
      listeners.clear()
      await empty?.drop()
    },
  }
}
// Moves the time while `work` waits for its next poll, but never while a run waits for its deadline.
export async function whileTimePasses<T>({ clock, settings, core }: Arranged, work: Promise<T>): Promise<T> {
  let done = false
  const end = work.finally(() => (done = true))
  while (!done) {
    await Promise.race([end, clock.untilWaitingFor(settings.pollMs)])
    if (clock.isWaitingFor(settings.limits.timeoutMs)) await core.snapshot()
    else clock.advance(settings.pollMs)
  }
  return end
}

export type Arranged = Awaited<ReturnType<typeof arrange>>

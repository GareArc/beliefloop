import { asc, sql } from "drizzle-orm"
import { ActorKind, type CognitiveWorkUnit, type TraceEvent } from "../../contracts"
import { compose, type CompositionOptions, DEFAULT_SETTINGS, type Settings } from "../../src/composition"
import type { Database } from "../../src/infrastructure/postgres/database"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { dispatchCursor, dispatches } from "../../src/infrastructure/postgres/schema/dispatch"
import { candidates, seeds } from "../../src/infrastructure/postgres/schema/scheduling"
import { DispatchState } from "../../src/runtime/dispatch-store"
import { ControlledClock } from "../clock"
import { RecordingTickets } from "../doubles/tickets"
import { SIMULATED_KEY, simulatedModels, simulatedServices, type SimulationOptions } from "../simulated-services"
import { createEmptyDatabase, memoryUrlOf } from "./support"

process.env[SIMULATED_KEY] = "sk-simulated"

export type ArrangeOptions = SimulationOptions & {
  vendorUrl: string
  settings?: Partial<Settings>
  databaseUrl?: string
  clock?: ControlledClock
  tickets?: RecordingTickets
}

// The simulated Investigator infers something from every Seed, so its own Beliefs would keep it busy until the allowance
// ends. The tests of one step let only outside evidence start, and see the questions as private candidates.
// dispatch-seeds.test.ts and dispatch-candidates.test.ts cover the rest.
export const OUTSIDE_ONLY = { periodMs: 60 * 60_000, seeds: 1_000, internalSeeds: 0 }

// Stores a pending task as a flush would, for a test that starts with one.
export async function storeTask({ db }: Pick<Database, "db">, task: { taskId: string; unit: CognitiveWorkUnit; causes: string[] }, now: Date) {
  const { taskId, unit, causes } = task
  const row = { taskId, role: ActorKind.Investigator, seeds: unit.seeds, minWatermark: unit.minWatermark, causes, attempts: 0, claimableAt: now.toISOString() }
  await db.insert(dispatches).values({ ...row, state: DispatchState.Pending })
}

// The application as the CLI composes it, on an empty PostgreSQL database and with a clock that the test moves. The
// Investigator, the reviewer, the projection and the Tickets are SIMULATED. Lifecycle, Trace, dispatch and gateway are real.
export async function arrange(options: ArrangeOptions) {
  const { vendorUrl, databaseUrl: _, settings: __, clock = new ControlledClock(), tickets = new RecordingTickets(), ...simulation } = options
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
  const settings = { ...DEFAULT_SETTINGS, databaseCloseMs: 1_000, allowance: OUTSIDE_ONLY, ...options.settings }
  const app = await compose(
    { databaseUrl, memoryDatabaseUrl: memoryUrlOf(databaseUrl), host: "127.0.0.1", port: 0 },
    {
      log,
      clock,
      settings,
      modelConfig: simulatedModels(vendorUrl),
      bindServices: platform => {
        tickets.beliefs = platform.core
        return simulatedServices(platform, tickets, simulation)
      },
    },
  )
  const { db } = app.database
  const traces = createPostgresTraceStore(app.database)
  const { runtime, investigate, reader } = app.investigations
  return {
    databaseUrl,
    settings,
    clock,
    tickets,
    logged,
    runtime,
    reader,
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
    seeds: () => db.select().from(seeds).orderBy(asc(seeds.id)),
    candidates: () => db.select().from(candidates).orderBy(asc(candidates.operationId), asc(candidates.resultIndex), asc(candidates.outputIndex)),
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

// Lets the next `times` attempts to store candidates fail, as if the database went away right after the commit.
export async function failStaging({ db }: Pick<Database, "db">, times: number) {
  await db.execute(sql.raw(`
    create sequence staging_attempts;
    create function fail_staging() returns trigger language plpgsql as $$
    begin
      if nextval('staging_attempts') <= ${times} then raise exception 'simulated' using errcode = '55000'; end if;
      return null;
    end $$;
    create trigger fail_staging before insert on candidates for each statement execute function fail_staging();
  `))
}

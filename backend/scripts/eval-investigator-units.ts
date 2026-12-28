// Runs the units of one recorded run on copies of one prepared state, committed and indexed. With isolation `unit`, as for
// solo Seeds, every unit gets a copy of its own, so nothing that an earlier unit commits, indexes or publishes can reach a
// later one. With isolation `run`, the units follow each other on one copy, as in production.
import { beliefKey, type BeliefRef, BeliefState, type EmbeddingModel, type Investigator, OperationError, ReadStatus } from "@beliefloop/contracts"
import type { Isolation, RunRecord } from "../evals/investigator/evaluation"
import { type Application, compose, type Platform, type Settings } from "../src/composition"
import { createPostgresTraceStore } from "../src/infrastructure/postgres/trace-store"
import { RecordingTickets, simulatedReviewer } from "../tests/doubles/tickets"
import { administer, createEmptyDatabase, memoryUrlOf } from "../tests/integration/support"

export const configOf = (databaseUrl: string) => ({ databaseUrl, memoryDatabaseUrl: memoryUrlOf(databaseUrl), host: "127.0.0.1", port: 0 })
export const nameIn = (url: string) => new URL(url).pathname.slice(1)

// The databases are shared with other work and can be busy for a moment. Only for steps that call no model.
export async function patiently<T>(what: string, work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work()
    } catch (error) {
      if (attempt === 4) throw error
      console.error(`${what}: attempt ${attempt} failed, trying again: ${String(error)}`)
      await Bun.sleep(attempt * 2_000)
    }
  }
}

// Copies the Core and the Memory database together, so that Beliefs, index and IDs are the same in every copy.
async function copyOf(base: string): Promise<{ url: string; drop(): Promise<void> }> {
  const { url, drop } = await createEmptyDatabase()
  await drop()
  try {
    await administer(`create database ${nameIn(url)} template ${nameIn(base)}`)
    await administer(`create database ${nameIn(memoryUrlOf(url))} template ${nameIn(memoryUrlOf(base))}`)
  } catch (error) {
    await drop()
    throw error
  }
  return { url, drop }
}

type Unit = RunRecord["units"][number]
type Seeds = { name: string; ref: BeliefRef }[]
export type UnitsOptions = {
  what: string
  // Nobody may be connected to it.
  databaseUrl: string
  units: Seeds[]
  isolation: Isolation
  settings: Settings
  encoder: EmbeddingModel
  log: (event: string) => void
  investigatorFor(app: Application): Promise<Investigator>
  // Beliefs that the units find there. None of them may be retired by one.
  existing: BeliefRef[]
}

export async function investigateUnits(options: UnitsOptions): Promise<{ units: Unit[]; withdrawn: BeliefRef[] }> {
  const { units, isolation } = options
  const shares = isolation === "unit" ? units.map(unit => [unit]) : [units]
  const results = []
  for (const share of shares) results.push(await onOneCopy(share, options))
  const withdrawn = new Map(results.flatMap(({ withdrawn }) => withdrawn).map(ref => [beliefKey(ref), ref]))
  return { units: results.flatMap(({ units }) => units), withdrawn: [...withdrawn.values()] }
}

async function onOneCopy(share: Seeds[], { what, databaseUrl, settings, encoder, log, investigatorFor, existing }: UnitsOptions) {
  let investigator: Investigator | null = null
  const { app, database } = await patiently(what, async () => {
    const database = await copyOf(databaseUrl)
    try {
      // Nothing drains here, so no question leaves its judgment and the reviewer and the Tickets are never reached.
      // The read that the Investigator gets needs the open application, so it is bound after `compose`.
      const tickets = new RecordingTickets()
      const bindServices = ({ memory }: Platform) => ({ reviewer: simulatedReviewer(memory.read), publisher: tickets, tickets, investigator: { investigate: (...args: Parameters<Investigator["investigate"]>) => investigator!.investigate(...args) } })
      return { app: await compose(configOf(database.url), { log, encoder, settings, bindServices }), database }
    } catch (error) {
      await database.drop()
      throw error
    }
  })
  try {
    investigator = await patiently(what, () => investigatorFor(app))
    const traces = createPostgresTraceStore(app.database)
    const units: Unit[] = []
    for (const seeds of share) {
      // A neutral ID, because it reaches the invocation.
      const taskId = `task-${crypto.randomUUID()}`
      const started = performance.now()
      const error = await app.investigations.investigate(taskId, seeds.map(({ ref }) => ref)).then(
        () => null,
        (cause: unknown) => (cause instanceof OperationError ? `${cause.code}: ${cause.message}` : `defect: ${String(cause)}`),
      )
      const ms = Math.round(performance.now() - started)
      // The run may have cost money, so its trace is read with patience.
      const recorded = await patiently(`${what} trace`, async () => Promise.all((await traces.runsOf(taskId)).map(runId => traces.findRun(runId))))
      units.push({
        taskId, seeds: seeds.map(({ name }) => name), ms, error,
        events: recorded.flatMap(found => found?.events ?? []),
      })
    }
    const withdrawn: BeliefRef[] = []
    for (const ref of existing) {
      const found = await patiently(`${what} existing Beliefs`, () => app.core.get(ref))
      if (found.status !== ReadStatus.Ok || found.value.state !== BeliefState.Active) withdrawn.push(ref)
    }
    return { units, withdrawn }
  } finally {
    await app.close()
    await database.drop()
  }
}

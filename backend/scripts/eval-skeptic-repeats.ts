// REAL MODEL, INVENTED RECORDS AND QUESTIONS. Puts the prepared questions of evals/skeptic/repeats.json through the real
// dispatch, final review and publication, on a database of its own for each scenario, and scores which ones become
// Tickets. SIMULATED: the judgment that proposes the questions, and the clock, which is moved ahead instead of waiting.
//
//   bun run eval:skeptic:repeats run --out <dir> [--runs 2] [--only <scenario>,<scenario>]
//   bun run eval:skeptic:repeats score --out <dir>
//
// `--out` belongs outside the repository, because the recorded events hold the raw answers of the model. Exits with 2,
// without a call, if the key of the profile is not set.
import { mkdir, readdir } from "node:fs/promises"
import { parseArgs } from "node:util"
import { ActorKind, type BeliefRef, beliefKey, Classification, type ExecutionContext, type Investigator, OutputType, TraceEventName, type TraceEvent } from "../contracts"
import { RepeatExpectations, type Reviewed, Scenarios, type Scenario, scoreRepeats } from "../evals/skeptic/evaluation"
import { compose, DEFAULT_SETTINGS } from "../src/composition"
import { openDatabase } from "../src/infrastructure/postgres/database"
import { createInteractionStore } from "../src/infrastructure/postgres/interaction-store"
import { candidates } from "../src/infrastructure/postgres/schema/scheduling"
import { createPostgresTraceStore } from "../src/infrastructure/postgres/trace-store"
import { createInteraction } from "../src/modules/interaction"
import { createCandidateReviewer, REVIEW } from "../src/modules/investigation"
import { breakDownUsage, traceReads } from "../src/modules/trace"
import { systemClock } from "../src/shared/clock"
import { createEmptyDatabase, memoryUrlOf } from "../tests/integration/support"
import { indexCorpus } from "./joint-corpus"
import { admitCapture } from "./skeptic-records"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, runs: { type: "string", default: "2" }, only: { type: "string" } },
})
const load = async (name: string): Promise<unknown> => Bun.file(new URL(`../evals/skeptic/${name}.json`, import.meta.url)).json()
const { scenarios } = Scenarios.parse(await load("repeats"))
const { questions: expectations } = RepeatExpectations.parse(await load("repeats-expectations"))
type Stored = { scenario: string; repeat: number; questions: Reviewed[]; errors: string[]; events: TraceEvent[] }

if (!values.out) throw new Error("--out <dir> is required")
const out = values.out
if (positionals[0] === "run") await run()
else if (positionals[0] !== "score") throw new Error("Use run or score")
await score()

async function run() {
  if (!process.env.DEEPSEEK_API_KEY) {
    console.error("PENDING: no live call was made. Set DEEPSEEK_API_KEY.")
    process.exit(2)
  }
  const wanted = values.only?.split(",") ?? scenarios.map(({ id }) => id)
  const chosen = scenarios.filter(({ id }) => wanted.includes(id))
  if (chosen.length < wanted.length) throw new Error("--only names an unknown scenario")
  await mkdir(out, { recursive: true })
  for (let repeat = 0; repeat < Number(values.runs); repeat++) {
    await Promise.all(
      chosen.map(async scenario => {
        // A run that breaks must not take the others with it: they cost money.
        const stored = await perform(scenario, repeat).catch((error): Stored => ({ scenario: scenario.id, repeat, questions: [], errors: [String(error)], events: [] }))
        await Bun.write(`${out}/${scenario.id}_${repeat}.json`, JSON.stringify(stored))
        console.error(`${scenario.id} #${repeat + 1} ended ${stored.errors.join("; ")}`)
      }),
    )
  }
}

// Asks all questions of the scenario at once and finds nothing else. It calls no model.
function asking(own: Scenario, refs: Map<string, BeliefRef>, read: Parameters<typeof traceReads>[0]): Investigator {
  return {
    async investigate(unit, context: ExecutionContext) {
      const reads = traceReads(read, context)
      const first = beliefKey([...refs.values()][0]!)
      const results = await Promise.all(
        unit.seeds.map(async seed => {
          const questions = beliefKey(seed) === first ? own.questions : []
          const outputs = await Promise.all(
            questions.map(async ({ about, evidence, question, reason, argument }) => {
              const premises = evidence.map(name => refs.get(name)!)
              const opened = await Promise.all(premises.map(ref => reads.get(ref)))
              return {
                type: OutputType.Review,
                classification: Classification.OpenQuestion,
                intent: { target: { ref: refs.get(about)! }, question, reason, delivery: "board" as const },
                basis: { source_refs: [], premise_refs: premises, reason: argument },
                reads: opened.map(({ trace }) => trace),
              }
            }),
          )
          return { seed, status: "covered" as const, outputs }
        }),
      )
      return (await context.trace.recordJudgment(unit, { results })).record
    },
  }
}

async function perform(own: Scenario, repeat: number): Promise<Stored> {
  const empty = await createEmptyDatabase()
  const errors: string[] = []
  const refs = new Map<string, BeliefRef>()
  let ahead = 0
  const clock = { ...systemClock, now: () => new Date(Date.now() + ahead) }
  const settings = { ...DEFAULT_SETTINGS, pollMs: 200, retryDelayMs: 5_000 }
  const ofTickets = openDatabase(empty.url, settings.databaseCallMs)
  const app = await compose(
    { databaseUrl: empty.url, memoryDatabaseUrl: memoryUrlOf(empty.url), host: "127.0.0.1", port: 0 },
    {
      log: (event, fields = {}) => void (/fail|error/.test(event) && errors.push(`${event} ${JSON.stringify(fields)}`)),
      clock,
      settings,
      bindServices({ core, memory, models }) {
        const tickets = createInteraction({
          store: createInteractionStore(ofTickets),
          beliefs: core,
          deliver: () => Promise.reject(new Error("Nothing is resolved here")),
          clock,
          attempts: 1,
          retryDelayMs: settings.retryDelayMs,
          leaseMs: settings.handoffLeaseMs,
        })
        const reviewer = createCandidateReviewer({ read: memory.read, gateway: models.generation(ActorKind.Skeptic) })
        return { reviewer, publisher: tickets, tickets, investigator: asking(own, refs, memory.read) }
      },
    },
  )
  try {
    for (const record of own.records) for (const [name, ref] of await admitCapture(app.core, record, clock.now())) refs.set(name, ref)
    await indexCorpus(app)
    await app.investigations.runtime.drain()
    for (let round = 0; round < settings.candidates.reviews; round++) {
      ahead += settings.candidates.quietMs
      await app.investigations.runtime.drain()
    }
    return { scenario: own.id, repeat, ...(await outcomes()), errors }
  } finally {
    await app.close()
    await ofTickets.close()
    await empty.drop()
  }

  async function outcomes(): Promise<Pick<Stored, "questions" | "events">> {
    const store = createPostgresTraceStore(app.database)
    const rows = await app.database.db.select().from(candidates)
    const nameOf = (outputIndex: number) => own.questions[outputIndex]!.name
    const byTicket = new Map(rows.filter(({ ticketId }) => ticketId).map(({ ticketId, outputIndex }) => [ticketId!, nameOf(outputIndex)]))
    const events: TraceEvent[] = []
    const questions: Reviewed[] = []
    for (const { operationId, resultIndex, outputIndex, state, round, reason } of rows.sort((a, b) => a.outputIndex - b.outputIndex)) {
      const runs = await store.runsOf(`review-${operationId}-${resultIndex}-${outputIndex}-${round}`)
      const reviewed = (await Promise.all(runs.map(runId => store.findRun(runId)))).flatMap(run => run?.events ?? [])
      events.push(...reviewed)
      const data = reviewed.map(event => event.data as Record<string, any>)
      const disposition = data[reviewed.findIndex(({ name }) => name === TraceEventName.DispositionRecorded)]
      const callId = data.find(({ operation }) => operation === REVIEW)?.callId
      const verdict = data.find(call => call.callId === callId && "output" in call)?.output?.verdict ?? null
      questions.push({ name: nameOf(outputIndex), state, repeats: byTicket.get(disposition?.repeats) ?? null, verdict, reason: reason ?? disposition?.basis?.reason ?? null })
    }
    return { questions, events }
  }
}

async function score() {
  const files = (await readdir(out)).filter(name => name.endsWith(".json")).sort()
  const runs: Stored[] = await Promise.all(files.map(name => Bun.file(`${out}/${name}`).json()))
  console.log(
    JSON.stringify(
      {
        runs: runs.length,
        errors: runs.flatMap(({ scenario, repeat, errors }) => errors.map(error => `${scenario} #${repeat + 1}: ${error}`)),
        score: scoreRepeats(runs, expectations),
        questions: runs.map(({ scenario, repeat, questions }) => ({ run: `${scenario} #${repeat + 1}`, questions: questions.map(({ name, state, repeats, verdict }) => `${name}: ${state}${repeats ? `, repeats ${repeats}` : ""} (${verdict ?? "-"})`) })),
        // Unknown counters stand beside what was reported and are never counted as zero.
        usage: breakDownUsage(runs.flatMap(({ events }) => events)).map(({ model, purpose, calls, failed, unfinished, tokens }) => ({ model, purpose, calls, failed, unfinished, tokens })),
      },
      null,
      2,
    ),
  )
}

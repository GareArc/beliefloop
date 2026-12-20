// Run by trace.test.ts as a process of its own. It decides the operations race-0, race-1 and so on, starting when its
// input closes, and prints how each attempt ended.
import { ActorKind, OperationError, SeedStatus } from "../../contracts"
import { openDatabase } from "../../src/infrastructure/postgres/database"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { createTraceRecorder } from "../../src/modules/trace"

const [url, name, count] = process.argv.slice(2) as [string, string, string]
const database = openDatabase(url)
const store = createPostgresTraceStore(database)
const seed = { belief_id: "B-1", revision: 1 }

await store.findRun("warm-up")
console.log("ready")
await Bun.stdin.text()
const outcomes = await Promise.all(
  Array.from({ length: Number(count) }, (_, index) => {
    const run = { runId: `${name}-${index}`, taskId: `race-${index}`, actor: { kind: ActorKind.Investigator, id: name } }
    const results = [{ seed, status: SeedStatus.Unresolved, reason: `Decided by ${name}`, outputs: [] }]
    return createTraceRecorder({ store }, run)
      .recordJudgment({ seeds: [seed], minWatermark: 0 }, { results })
      .then(
        () => "recorded",
        error => (error instanceof OperationError ? error.code : String(error)),
      )
  }),
)
console.log(JSON.stringify(outcomes))
// Stops without closing anything, as a crash would.
process.exit(0)

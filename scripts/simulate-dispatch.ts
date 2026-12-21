// Sends 100 pieces of SIMULATED evidence through the real Lifecycle, Runtime, Runner, gateway and Trace, on an empty
// database of its own that it drops again. The Investigator, its model vendor, the projection and the Review Desk are
// SIMULATED. It proves dispatch, not cognition.
import { compose } from "../src/composition"
import { logToConsole } from "../src/shared/log"
import { RecordingReviewDesk } from "../tests/doubles/interaction"
import { createEmptyDatabase, memoryUrlOf } from "../tests/integration/support"
import { admitEvidence, SIMULATED_KEY, simulatedModels, simulatedServices } from "../tests/simulated-services"

process.env[SIMULATED_KEY] = "sk-simulated"
const vendor = Bun.serve({
  port: 0,
  fetch: () =>
    Response.json({
      model: "simulated",
      choices: [{ message: { role: "assistant", content: '{"answer":"simulated"}' }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }),
})
const database = await createEmptyDatabase()
const app = await compose(
  { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
  {
    log: (event, fields) => logToConsole(event, { simulated: true, ...fields }),
    modelConfig: simulatedModels(vendor.url.href),
    bindServices: platform => simulatedServices(platform, new RecordingReviewDesk()),
  },
)
await admitEvidence(app.core, "simulated-evidence", 100)
const result = await app.investigations!.runtime.drain()
const { watermark } = await app.core.snapshot()
logToConsole("simulation_ended", { simulated: true, ...result, commits: watermark })
await app.close()
await database.drop()
process.exit(result.completed === 10 ? 0 : 1)

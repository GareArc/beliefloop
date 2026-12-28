// Sends 100 pieces of SIMULATED evidence through the real Lifecycle, Runtime, Runner, gateway and Trace, on an empty
// database of its own that it drops again. The Investigator, its model vendor, the reviewer, the projection and the Tickets
// are SIMULATED. Only the evidence is investigated, and every question ends as a private candidate. It proves dispatch, not
// cognition.
import { compose, DEFAULT_SETTINGS } from "../src/composition"
import { logToConsole } from "../src/shared/log"
import { RecordingTickets } from "../tests/doubles/tickets"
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
    // The simulated Investigator infers something from everything, so inferences would go on until the allowance ends.
    settings: { ...DEFAULT_SETTINGS, allowance: { ...DEFAULT_SETTINGS.allowance, internalSeeds: 0 } },
    modelDefaults: simulatedModels(vendor.url.href),
    bindServices: platform => simulatedServices(platform, new RecordingTickets(platform.core)),
  },
)
await admitEvidence(app.core, "simulated-evidence", 100)
const result = await app.investigations.runtime.drain()
const { watermark } = await app.core.snapshot()
logToConsole("simulation_ended", { simulated: true, ...result, commits: watermark })
await app.close()
await database.drop()
process.exit(result.completed === 10 ? 0 : 1)

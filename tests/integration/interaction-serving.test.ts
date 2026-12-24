// The application as the server runs it: resolutions are handed over in the background. The vendor is SIMULATED.
import { expect, setDefaultTimeout, test } from "bun:test"
import { AdmissionStatus, OperationErrorCode, ReadStatus } from "../../contracts"
import { type Application, compose } from "../../src/composition"
import type { Log } from "../../src/shared/log"
import { ControlledClock } from "../clock"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { completion, fakeVendor, status } from "../unit/models/support"
import { conclude, createFinding, discuss, publishedBy, TWO_DEFAULTS } from "./interaction-support"
import { createEmptyDatabase, memoryUrlOf, spawnApp } from "./support"

setDefaultTimeout(20_000)
process.env[SIMULATED_KEY] = "sk-simulated"
const vendor = fakeVendor()

async function start(databaseUrl: string) {
  const processed: ReturnType<typeof Promise.withResolvers<string>>[] = []
  const log: Log = (event, fields) => {
    if (event === "resolution_processed") processed.shift()?.resolve(String(fields!.status))
  }
  const app = await compose(
    { databaseUrl, memoryDatabaseUrl: memoryUrlOf(databaseUrl), host: "127.0.0.1", port: 0 },
    { log, clock: new ControlledClock(Date.UTC(2026, 3, 1)), modelConfig: simulatedModels(vendor.url) },
  )
  // Watch before the step that causes it.
  const nextOutcome = () => {
    processed.push(Promise.withResolvers<string>())
    return processed.at(-1)!.promise
  }
  return { app, nextOutcome }
}

const intakeOf = async ({ interaction }: Application, ticketId: string) => {
  const found = await interaction.inspect(ticketId)
  return found.status === ReadStatus.Ok ? found.value : null
}

test("a served resolution ends in assertions or stays failed until a retry, and both outlast a restart", async () => {
  const database = await createEmptyDatabase()
  try {
    vendor.reply(status(400))
    const first = await start(database.url)
    const { interaction } = first.app
    const finding = await createFinding(first.app.database)
    const ticket = await publishedBy(interaction, await finding.approve())
    await discuss(interaction, ticket.id)
    const { resolution } = (await conclude(interaction, ticket.id)) as { resolution: unknown }
    const failed = first.nextOutcome()
    first.app.resolutions.start()
    expect(await failed).toBe(AdmissionStatus.Failed)
    await first.app.close()

    const second = await start(database.url)
    const before = await intakeOf(second.app, ticket.id)
    expect(before).toMatchObject({ ticket, resolution, intake: { admission: { status: AdmissionStatus.Failed } } })
    expect(before!.intake!.admission).not.toMatchObject({ failure: { code: OperationErrorCode.Unavailable } })
    vendor.reply(completion({ content: JSON.stringify({ beliefs: TWO_DEFAULTS }) }))
    await second.app.interaction.retry(ticket.id)
    const admitted = second.nextOutcome()
    second.app.resolutions.start()
    expect(await admitted).toBe(AdmissionStatus.Admitted)
    expect(await intakeOf(second.app, ticket.id)).toMatchObject({ ticket, resolution, intake: { admission: { status: AdmissionStatus.Admitted } } })
    await second.app.close()
  } finally {
    await database.drop()
  }
})

test("the server hands over what waits from before its start", async () => {
  const database = await createEmptyDatabase()
  try {
    const earlier = await start(database.url)
    const finding = await createFinding(earlier.app.database)
    const ticket = await publishedBy(earlier.app.interaction, await finding.approve())
    await conclude(earlier.app.interaction, ticket.id)
    await earlier.app.close()

    // It has no key for its model, so the handoff fails for good and says so.
    const app = spawnApp({ DATABASE_URL: database.url })
    await app.waitFor("resolution_processed")
    const { code, output } = await app.exit("SIGTERM")
    expect(code).toBe(0)
    expect(output).toContain(`"ticketId":"${ticket.id}","status":"failed"`)
  } finally {
    await database.drop()
  }
})

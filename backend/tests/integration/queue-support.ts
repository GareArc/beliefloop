import { DOCUMENTS, PULL_REQUESTS } from "../../evals/development/scenario"
import { compose } from "../../src/composition"
import { createGitHubReader } from "../../src/infrastructure/github/reader"
import { ControlledClock } from "../clock"
import { SIMULATED_IDENTITY } from "../identity"
import { simulatedModels } from "../simulated-services"
import { conclude, createFinding, discuss, publishedBy } from "./interaction-support"
import { encoderA } from "./memory-support"
import { memoryUrlOf } from "./support"

// Leaves one of each kind for a server to work off: a document that nobody read, a due repository with an earlier pull
// request, a conclusion that nobody admitted, and Beliefs that nobody investigated.
export async function fillQueue(databaseUrl: string, vendorUrl: string, githubUrl: string) {
  const app = await compose(
    { databaseUrl, memoryDatabaseUrl: memoryUrlOf(databaseUrl), host: "127.0.0.1", port: 0 },
    { identity: SIMULATED_IDENTITY, log: () => {}, clock: new ControlledClock(Date.now()), github: createGitHubReader({ apiUrl: githubUrl }), encoder: encoderA(), modelDefaults: simulatedModels(vendorUrl) },
  )
  const { repository, mergedAt } = PULL_REQUESTS.webLimit
  await app.sources.addDocument({ name: DOCUMENTS.exception.name, content: DOCUMENTS.exception.text })
  await app.sources.addRepository(repository)
  await app.sources.backfill(repository, { since: new Date(mergedAt) })
  const finding = await createFinding(app.database)
  const ticket = await publishedBy(app.interaction, await finding.approve())
  await discuss(app.interaction, ticket.id)
  await conclude(app.interaction, ticket.id)
  return { app, ticketId: ticket.id }
}

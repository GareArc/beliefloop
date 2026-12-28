// Calls the default generation profile of models.yaml for real: a tool call, a structured answer and usage.
// Costs two small model calls. Exits with 2, not with success, if the key is not set. Never runs in CI.
import { ActorKind } from "../contracts"
import { createModels, parseModelConfig } from "../src/infrastructure/models"
import { checkGeneration } from "./generation-check"

const PENDING = 2

const config = parseModelConfig(await Bun.file(new URL("../models.yaml", import.meta.url)).text())
const { generation, missingSecrets } = createModels(config, process.env)
if (missingSecrets.length > 0) {
  console.log(`PENDING: no live call was made. Set ${missingSecrets.join(", ")} and run this command again.`)
  process.exit(PENDING)
}

process.exit((await checkGeneration(generation(ActorKind.Investigator))) ? 0 : 1)

// Checks an installed command-line tool with its REAL login: the version, the kind of login and the directory. That asks no
// model. With --spend-quota it also makes three small calls, which count against the plan of the account: a tool call, a
// structured answer and a streamed text. Only the owner of the account decides that. Never runs in CI.
//   bun scripts/smoke-cli.ts <claude-code|codex|antigravity> <executable> <home> <model> [--spend-quota]
// Exits with 0 if everything was right, with 1 if not, and with 2 if no call was made. How to run it in the image, and why
// two of the tools are not for use: docs/cli-models.md
import { ActorKind, OperationError, RunKind } from "../contracts"
import { createCliModels, createModelsFrom } from "../src/infrastructure/models"
import { DRIVERS } from "../src/infrastructure/models/cli"
import { type CliProfile, REFUSED_DRIVERS } from "../src/modules/models"
import { OPEN_GATE } from "../src/shared/paid-calls"
import { SimulatedTrace, simulatedExecution } from "../tests/doubles/execution"
import { checkGeneration } from "./generation-check"

const PENDING = 2
const [driver, executable, home, model, consent] = process.argv.slice(2)
const isDriver = (name: string | undefined): name is CliProfile["driver"] => name !== undefined && Object.hasOwn(DRIVERS, name)
if (!isDriver(driver) || !executable || !home || !model) {
  console.error("Usage: bun scripts/smoke-cli.ts <claude-code|codex|antigravity> <executable> <home> <model> [--spend-quota]")
  process.exit(1)
}

const profile: CliProfile = { adapter: "cli", name: "smoke", driver, model, provider: driver, installation: { driver, executable, home }, maxRequestBytes: 262_144, tools: true }
// Whoever runs this uses their own account for themselves.
const cli = createCliModels({ isSingleUser: async () => true })
const problem = await cli.problemOf(profile)
console.log(JSON.stringify({ driver, checkedVersions: DRIVERS[driver].versions, model, problem, refusedInModelsYaml: REFUSED_DRIVERS[driver] }))
if (problem) process.exit(1)
if (consent !== "--spend-quota") {
  console.log("PENDING: no model was asked. Add --spend-quota to make three small calls with this account.")
  process.exit(PENDING)
}

const source = { generation: async () => ({ profile, apiKey: null, concurrentCalls: 1, priceOf: () => null }), embedding: () => Promise.reject(new Error("Nothing is embedded here")) }
const models = createModelsFrom(source, { embedding: { adapter: "transformers", name: "local", model: "Xenova/multilingual-e5-small", maxRequestBytes: 1 }, concurrentCalls: 1, missingSecrets: [] }, OPEN_GATE, cli)
let isRight = await checkGeneration(models.generation(ActorKind.Investigator))
try {
  let pieces = 0
  const context = simulatedExecution({ taskId: "smoke-cli", actor: { kind: ActorKind.Investigator, id: "smoke" }, trace: new SimulatedTrace(), signal: AbortSignal.timeout(120_000) })
  const { text, usage } = await models.generation(RunKind.Assistant).stream({ instructions: "Answer in one sentence.", messages: [{ role: "user", content: "Why is the sky blue?" }], maxOutputTokens: 500 }, context, () => void (pieces += 1))
  console.log(JSON.stringify({ streamed: { characters: text.length, pieces, usage } }))
  isRight &&= text !== "" && usage !== null
} catch (error) {
  if (!(error instanceof OperationError)) throw error
  console.log(JSON.stringify({ streamed: null, failure: error.toFailure() }))
  isRight = false
}
process.exit(isRight ? 0 : 1)

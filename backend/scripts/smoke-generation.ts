// Calls one model for real: a tool call, a structured answer and usage. It COSTS two small model calls and sends an invented
// question only. Exits with 2, not with success, if the key is not set. Never runs in CI.
//
//   bun run smoke:generation                                          the default profile of models.yaml
//   SMOKE_PROVIDER=openrouter SMOKE_MODEL=<id> SMOKE_API_KEY=<key> bun run smoke:generation
//
// SMOKE_PROVIDER is a kind of provider, see docs/model-platform.md. SMOKE_BASE_URL is needed for a kind without an address of
// its own, and for another region.
import { z } from "zod"
import { ActorKind, type ModelMessage, ModelPurpose, OperationError } from "@beliefloop/contracts"
import { createModels, parseModelConfig } from "../src/infrastructure/models"
import { SimulatedTrace, simulatedExecution } from "../tests/doubles/execution"

const PENDING = 2
const MAX_OUTPUT_TOKENS = 2_000

const { SMOKE_PROVIDER: adapter, SMOKE_MODEL: model, SMOKE_BASE_URL: baseUrl, SMOKE_API_KEY: key } = process.env
if (adapter && !model) {
  console.log("PENDING: no live call was made. SMOKE_PROVIDER needs SMOKE_MODEL.")
  process.exit(PENDING)
}
const named = adapter && {
  // A server of your own can need no key.
  profiles: { smoke: { adapter, model, ...(baseUrl && { baseUrl }), ...((key || !baseUrl) && { keyEnv: "SMOKE_API_KEY" }), ...(adapter === "openai-compatible" && { provider: "smoke" }) }, local: { adapter: "transformers", model: "Xenova/multilingual-e5-small" } },
  generation: "smoke",
  embedding: "local",
}
const config = parseModelConfig(named ? JSON.stringify(named) : await Bun.file(new URL("../models.yaml", import.meta.url)).text())
const { generation, missingSecrets } = createModels(config, process.env)
if (missingSecrets.length > 0) {
  console.log(`PENDING: no live call was made. Set ${missingSecrets.join(", ")} and run this command again.`)
  process.exit(PENDING)
}

const trace = new SimulatedTrace()
const context = simulatedExecution({
  taskId: "smoke-generation",
  actor: { kind: ActorKind.Investigator, id: "smoke" },
  trace,
  signal: AbortSignal.timeout(120_000),
})
// The model cannot know this value, so a right answer proves that it read the tool result.
const code = crypto.randomUUID().slice(0, 8)
const request = {
  instructions: "Look up the release code with the tool. Then answer in JSON with the exact code.",
  tools: [
    {
      name: "read_release_code",
      description: "Returns the release code of one product",
      input_schema: {
        type: "object",
        properties: { product: { type: "string" } },
        required: ["product"],
        additionalProperties: false,
      },
    },
  ],
  output: z.strictObject({ product: z.string(), code: z.string() }),
  maxOutputTokens: MAX_OUTPUT_TOKENS,
}
const question: ModelMessage = { role: "user", content: "What is the release code of the community product?" }

try {
  const gateway = generation(ActorKind.Investigator)
  const first = await gateway.generate({ ...request, purpose: ModelPurpose.Planning, messages: [question] }, context)
  const calls = first.type === "tool_calls" ? first.message.toolCalls : []
  const results = calls.map(({ id }): ModelMessage => ({ role: "tool", toolCallId: id, content: { code } }))
  const second =
    first.type === "tool_calls"
      ? await gateway.generate(
          { ...request, purpose: ModelPurpose.Judgment, messages: [question, first.message, ...results] },
          context,
        )
      : null
  const checks = {
    toolCall: calls.length > 0 && calls.every(call => call.name === "read_release_code"),
    structuredOutput: second?.type === "output" && second.output.code === code,
    usage: first.usage !== null && second !== null && second.usage !== null,
  }
  const valid = Object.values(checks).every(Boolean)
  const evidence = trace.events.map(({ name, data }) => ({ name, model: (data as { model?: unknown }).model }))
  console.log(JSON.stringify({ valid, ...checks, evidence }))
  process.exit(valid ? 0 : 1)
} catch (error) {
  if (!(error instanceof OperationError)) throw error
  console.log(JSON.stringify({ valid: false, failure: error.toFailure() }))
  process.exit(1)
}

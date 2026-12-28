// Calls the default generation profile of models.yaml for real: a tool call, a structured answer and usage.
// Costs two small model calls. Exits with 2, not with success, if the key is not set. Never runs in CI.
import { z } from "zod"
import { ActorKind, type ModelMessage, ModelPurpose, OperationError } from "@beliefloop/contracts"
import { createModels, parseModelConfig } from "../src/infrastructure/models"
import { SimulatedTrace, simulatedExecution } from "../tests/doubles/execution"

const PENDING = 2
const MAX_OUTPUT_TOKENS = 2_000

const config = parseModelConfig(await Bun.file(new URL("../models.yaml", import.meta.url)).text())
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

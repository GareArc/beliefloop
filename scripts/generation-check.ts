import { z } from "zod"
import { ActorKind, type ModelGateway, type ModelMessage, ModelPurpose, OperationError } from "../contracts"
import { SimulatedTrace, simulatedExecution } from "../tests/doubles/execution"

const MAX_OUTPUT_TOKENS = 2_000

// Asks a live model for a tool call and a structured answer, which are two calls. Prints the evidence, and resolves to
// whether everything was right.
export async function checkGeneration(gateway: ModelGateway): Promise<boolean> {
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
    return valid
  } catch (error) {
    if (!(error instanceof OperationError)) throw error
    console.log(JSON.stringify({ valid: false, failure: error.toFailure() }))
    return false
  }
}

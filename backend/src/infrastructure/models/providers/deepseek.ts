import { createDeepSeek } from "@ai-sdk/deepseek"
import { NAMED_MODELS } from "./openai-compatible"
import type { GenerationProvider } from "./provider"
import { normalizeUsage } from "./usage"

// Another name is only needed for a second address, such as that of a proxy.
export const deepSeek: GenerationProvider = {
  id: "deepseek",
  label: "DeepSeek",
  defaultName: "deepseek",
  defaultBaseUrl: "https://api.deepseek.com",
  // The SDK writes the schema into the instructions.
  capabilities: { structuredOutput: "json" },
  connect: ({ baseUrl: baseURL, apiKey, model, fetch }) => createDeepSeek({ apiKey, baseURL, fetch })(model),
  readUsage: normalizeUsage,
  models: NAMED_MODELS,
}

import { createDeepSeek } from "@ai-sdk/deepseek"
import { namedModel } from "../../../modules/models"
import { NAMED_MODELS } from "./openai-compatible"
import type { ProviderAdapter } from "./provider"
import { normalizeUsage } from "./usage"

// Another name is only needed for a second address, such as that of a proxy. It has no embedding.
export const deepSeek: ProviderAdapter = {
  id: "deepseek",
  label: "DeepSeek",
  defaultName: "deepseek",
  defaultBaseUrl: "https://api.deepseek.com",
  otherBaseUrls: [],
  needsKey: true,
  generation: {
    // The SDK writes the schema into the instructions.
    capabilities: { structuredOutput: "json" },
    knownModels: [namedModel("deepseek-flash", { contextLength: 1_000_000, maxOutputTokens: 393_216, tools: true })],
    connect: ({ baseUrl: baseURL, apiKey, model, fetch }) => createDeepSeek({ apiKey: apiKey ?? "", baseURL, fetch })(model),
    readUsage: normalizeUsage,
  },
  models: NAMED_MODELS,
}

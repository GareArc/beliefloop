import { namedModel } from "../../../modules/models"
import { NAMED_MODELS, openAICompatibleProvider } from "./openai-compatible"

// Vendors that speak the protocol of OpenAI with small differences. The addresses and the numbers were read in the
// documentation of each vendor in December 2026. No model is a limit: any name that the vendor knows can be typed.

// https://developers.openai.com/api/docs
export const openAI = openAICompatibleProvider({
  id: "openai",
  label: "OpenAI",
  defaultName: "openai",
  defaultBaseUrl: "https://api.openai.com/v1",
  generation: {
    knownModels: [namedModel("gpt-6-luna", { name: "GPT-6 Luna", contextLength: 1_050_000, maxOutputTokens: 128_000, tools: true, structuredOutput: "schema" })],
    // Its reasoning models refuse the old name of the limit.
    adjust: ({ max_tokens, ...body }) => ({ ...body, max_completion_tokens: max_tokens }),
  },
  embedding: { knownModels: [{ id: "text-embedding-3-small", dimensions: 1_536 }, { id: "text-embedding-3-large", dimensions: 3_072 }] },
  models: { ...NAMED_MODELS, needsKey: true },
})

// https://www.alibabacloud.com/help/en/model-studio. A key belongs to one region, and each region has an address. The
// documentation names no list of models for this protocol.
export const qwen = openAICompatibleProvider({
  id: "qwen",
  label: "Alibaba Cloud Model Studio (Qwen)",
  defaultName: "qwen",
  defaultBaseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
  otherBaseUrls: ["https://dashscope.aliyuncs.com/compatible-mode/v1", "https://cn-hongkong.dashscope.aliyuncs.com/compatible-mode/v1"],
  generation: {
    // Not every model takes a schema, and every one takes this.
    capabilities: { structuredOutput: "json" },
    knownModels: [
      namedModel("qwen-flash", { name: "Qwen Flash", contextLength: 1_000_000, tools: true }),
      namedModel("qwen3.5-flash", { name: "Qwen 3.5 Flash", contextLength: 1_000_000, maxOutputTokens: 64_000, tools: true }),
      namedModel("qwen3.8-flash", { name: "Qwen 3.8 Flash", contextLength: 1_000_000, maxOutputTokens: 128_000, tools: true }),
    ],
    // It promises JSON only while the model does not think.
    adjust: body => ({ ...body, enable_thinking: false }),
  },
  // Some of its models take no more texts at once.
  embedding: { knownModels: [{ id: "qwen3.7-text-embedding", dimensions: 1_024 }, { id: "text-embedding-v4", dimensions: 1_024 }], maxTexts: 10 },
  models: undefined,
})

// A server that somebody runs, such as Ollama, vLLM or LM Studio. Most of them take no key.
export const selfHosted = openAICompatibleProvider({ id: "self-hosted", label: "Local or self-hosted (OpenAI-compatible)", defaultName: "local", needsKey: false })

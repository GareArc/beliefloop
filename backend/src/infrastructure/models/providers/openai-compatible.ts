import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { z } from "zod"
import { UNKNOWN_CAPABILITIES } from "../../../modules/models"
import type { GenerationProvider, ModelList } from "./provider"
import { normalizeUsage } from "./usage"

const List = z.object({ data: z.array(z.unknown()) })
const Entry = z.object({ id: z.string().min(1) })

// Says the names and nothing else, which is all that the protocol promises.
export const NAMED_MODELS: ModelList = {
  path: "/models",
  read(body) {
    const list = List.safeParse(body)
    if (!list.success) return null
    return list.data.data.flatMap(entry => {
      const { data } = Entry.safeParse(entry)
      return data ? [{ ...UNKNOWN_CAPABILITIES, id: data.id, name: null, price: null }] : []
    })
  },
}

// Everybody who speaks the protocol of OpenAI. A profile names the endpoint.
export const openAICompatible: GenerationProvider = {
  id: "openai-compatible",
  label: "OpenAI-compatible",
  defaultName: null,
  defaultBaseUrl: null,
  capabilities: {},
  connect: ({ provider: name, baseUrl: baseURL, apiKey, model, fetch }) =>
    createOpenAICompatible({ name, apiKey, baseURL, fetch, supportsStructuredOutputs: true, includeUsage: true })(model),
  readUsage: normalizeUsage,
  models: NAMED_MODELS,
}

// The one kind of remote embedding.
export const connectEmbedding = ({ provider: name, baseUrl: baseURL, apiKey, model, fetch }: Parameters<GenerationProvider["connect"]>[0]) =>
  createOpenAICompatible({ name, apiKey, baseURL, fetch }).embeddingModel(model)

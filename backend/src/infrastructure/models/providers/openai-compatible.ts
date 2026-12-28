import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { wrapLanguageModel } from "ai"
import { z } from "zod"
import { type ModelList, namedModel } from "../../../modules/models"
import type { Connection, EmbeddingConnection, GenerationPart, ProviderAdapter, RemoteEmbeddingPart } from "./provider"
import { normalizeUsage } from "./usage"

const List = z.object({ data: z.array(z.unknown()) })
const Entry = z.object({ id: z.string().min(1) })

// Says the names and nothing else, which is all that the protocol promises.
export const NAMED_MODELS: ModelList = {
  path: "/models",
  needsKey: false,
  isForAccount: false,
  read(body) {
    const list = List.safeParse(body)
    if (!list.success) return null
    return list.data.data.flatMap(entry => {
      const { data } = Entry.safeParse(entry)
      return data ? [namedModel(data.id)] : []
    })
  },
}

type Body = Record<string, unknown>
type Variant = Pick<ProviderAdapter, "id" | "label"> &
  Partial<Omit<ProviderAdapter, "generation" | "embedding">> & {
    generation?: Partial<GenerationPart> & {
      // Changes the request where the vendor differs from the protocol.
      adjust?: (body: Body) => Body
    }
    embedding?: Partial<RemoteEmbeddingPart>
  }

// What a server takes at once if its operator changed nothing: https://huggingface.co/docs/text-embeddings-inference/cli_arguments
const MAX_TEXTS = 32

// Whoever speaks the protocol of OpenAI is one of these, with data instead of code of its own. What is left out is what the
// protocol says.
export function openAICompatibleProvider({ generation: { adjust, ...generation } = {}, embedding, ...variant }: Variant): ProviderAdapter {
  return {
    defaultName: null,
    defaultBaseUrl: null,
    otherBaseUrls: [],
    needsKey: true,
    models: NAMED_MODELS,
    ...variant,
    generation: { capabilities: {}, knownModels: [], connect: connection => connectChat(connection, adjust), readUsage: normalizeUsage, ...generation },
    embedding: { knownModels: [], maxTexts: MAX_TEXTS, connect: connectEmbedding, ...embedding },
  }
}

const connectEmbedding = ({ provider: name, baseUrl: baseURL, apiKey, model, fetch }: EmbeddingConnection) =>
  createOpenAICompatible({ name, baseURL, fetch, ...(apiKey !== null && { apiKey }) }).embeddingModel(model)

function connectChat({ provider: name, baseUrl: baseURL, apiKey, model, structuredOutput, fetch }: Connection, adjust?: (body: Body) => Body) {
  const takesSchema = structuredOutput === null || structuredOutput === "schema"
  const sdk = createOpenAICompatible({ name, baseURL, fetch, supportsStructuredOutputs: takesSchema, includeUsage: true, ...(apiKey !== null && { apiKey }), ...(adjust && { transformRequestBody: adjust }) })(model)
  if (takesSchema) return sdk
  // The model only promises JSON, so the instructions have to say which. The SDK would leave the schema out.
  return wrapLanguageModel({
    model: sdk,
    middleware: {
      specificationVersion: "v4",
      async transformParams({ params }) {
        const { responseFormat, prompt } = params
        if (responseFormat?.type !== "json" || !responseFormat.schema) return params
        const rule = `Answer with JSON alone. It has to conform to this JSON schema:\n${JSON.stringify(responseFormat.schema)}`
        const [first, ...others] = prompt
        // One system message, because some models take no second one.
        return { ...params, prompt: first?.role === "system" ? [{ ...first, content: `${first.content}\n\n${rule}` }, ...others] : [{ role: "system", content: rule }, ...prompt] }
      },
    },
  })
}

// Everybody else who speaks the protocol. Somebody names the endpoint.
export const openAICompatible = openAICompatibleProvider({ id: "openai-compatible", label: "Other (OpenAI-compatible)" })

import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { wrapLanguageModel } from "ai"
import { z } from "zod"
import { type ModelList, namedModel } from "../../../modules/models"
import type { Connection, GenerationProvider } from "./provider"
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
type Variant = Pick<GenerationProvider, "id" | "label"> &
  Partial<GenerationProvider> & {
    // Changes the request where the vendor differs from the protocol.
    adjust?: (body: Body) => Body
  }

// Whoever speaks the protocol of OpenAI is one of these, with data instead of code of its own. What is left out is what the
// protocol says.
export function openAICompatibleProvider({ adjust, ...variant }: Variant): GenerationProvider {
  return {
    defaultName: null,
    defaultBaseUrl: null,
    otherBaseUrls: [],
    needsKey: true,
    capabilities: {},
    knownModels: [],
    connect: connection => connectChat(connection, adjust),
    readUsage: normalizeUsage,
    models: NAMED_MODELS,
    ...variant,
  }
}

function connectChat({ provider: name, baseUrl: baseURL, apiKey, model, structuredOutput, fetch }: Connection, adjust?: Variant["adjust"]) {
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

// The one kind of remote embedding.
export const connectEmbedding = ({ provider: name, baseUrl: baseURL, apiKey, model, fetch }: Pick<Connection, "provider" | "baseUrl" | "model" | "fetch"> & { apiKey: string }) =>
  createOpenAICompatible({ name, apiKey, baseURL, fetch }).embeddingModel(model)

import { z } from "zod"
import { type ModelList, type ModelMetadata, namedModel, type StructuredOutput } from "../../../modules/models"
import { openAICompatibleProvider } from "./openai-compatible"

// https://openrouter.ai/docs/api. It sells the models of many vendors behind one address and one key.

const Price = z.string().nullish().catch(null)
const Limit = z.number().int().positive().nullish().catch(null)
const Entry = z.object({
  id: z.string().min(1),
  name: z.string().nullish().catch(null),
  context_length: Limit,
  architecture: z.object({ input_modalities: z.array(z.string()).nullish(), output_modalities: z.array(z.string()).nullish() }).partial().nullish().catch(null),
  top_provider: z.object({ max_completion_tokens: Limit }).partial().nullish().catch(null),
  supported_parameters: z.array(z.string()).nullish().catch(null),
  expiration_date: z.string().nullish().catch(null),
  pricing: z
    .object({ prompt: Price, completion: Price, request: Price, internal_reasoning: Price, input_cache_read: Price, discount: z.number().min(0).max(1).nullish().catch(null), overrides: z.unknown() })
    .partial()
    .nullish()
    .catch(null),
})
type Entry = z.infer<typeof Entry>

const AMOUNT = /^(\d+(?:\.\d+)?)(?:[eE]([+-]?\d+))?$/
const PER_MILLION = 6
const DECIMALS = 12
// From US dollars for one token, as a decimal text, to US dollars for a million. The point is moved in the text, so no binary
// fraction is multiplied. Null for everything that is no price, also for the "-1" of a model without a fixed one.
export function perMillion(perToken: string | null | undefined, discount = 0): number | null {
  const [, digits, exponent = "0"] = AMOUNT.exec(perToken?.trim() ?? "") ?? []
  if (digits === undefined) return null
  const price = Number(`${digits}e${Number(exponent) + PER_MILLION}`)
  return discount === 0 ? price : Number((price * (1 - discount)).toFixed(DECIMALS))
}

function priceOf({ pricing }: Entry): Pick<ModelMetadata, "price" | "hasOtherPrices"> {
  const discount = pricing?.discount ?? 0
  const [input, output, cachedInput] = [pricing?.prompt, pricing?.completion, pricing?.input_cache_read].map(price => perMillion(price, discount))
  if (input == null || output == null) return { price: null, hasOtherPrices: false }
  const isFee = (price: string | null | undefined) => price != null && perMillion(price) !== 0
  const reasoning = pricing?.internal_reasoning
  const hasTiers = Array.isArray(pricing?.overrides) ? pricing.overrides.length > 0 : pricing?.overrides != null
  return { price: { input, cachedInput: cachedInput ?? null, output }, hasOtherPrices: hasTiers || isFee(pricing?.request) || (isFee(reasoning) && perMillion(reasoning, discount) !== output) }
}

function outputOf(parameters: string[] | null | undefined): StructuredOutputOf {
  if (!parameters) return null
  return parameters.includes("structured_outputs") ? "schema" : parameters.includes("response_format") ? "json" : "none"
}
type StructuredOutputOf = (typeof StructuredOutput)[keyof typeof StructuredOutput] | null

const MODELS: ModelList = {
  // What this account may use, by its own settings for providers and privacy. The public list ignores them, so it never takes the
  // place of this one.
  path: "/models/user",
  needsKey: true,
  isForAccount: true,
  read(body) {
    const list = z.object({ data: z.array(z.unknown()) }).safeParse(body)
    if (!list.success) return null
    return list.data.data.flatMap(entry => {
      const { data: model } = Entry.safeParse(entry)
      if (!model) return []
      const { supported_parameters: parameters, architecture, top_provider: top, expiration_date: ends } = model
      return [
        namedModel(model.id, {
          name: model.name ?? null,
          contextLength: model.context_length ?? null,
          maxOutputTokens: top?.max_completion_tokens ?? null,
          inputModalities: architecture?.input_modalities ?? null,
          outputModalities: architecture?.output_modalities ?? null,
          tools: parameters ? parameters.includes("tools") : null,
          structuredOutput: outputOf(parameters),
          endsOn: ends && !Number.isNaN(Date.parse(ends)) ? new Date(ends).toISOString().slice(0, 10) : null,
          ...priceOf(model),
        }),
      ]
    })
  },
}

const Key = z.object({ data: z.object({ limit_remaining: z.number().nullish() }) })
const Cost = z.object({ cost: z.number(), is_byok: z.boolean().nullish() })

export const openRouter = openAICompatibleProvider({
  id: "openrouter",
  label: "OpenRouter",
  defaultName: "openrouter",
  defaultBaseUrl: "https://openrouter.ai/api/v1",
  embedding: { knownModels: [{ id: "openai/text-embedding-3-small", dimensions: 1_536 }] },
  models: MODELS,
  key: {
    path: "/key",
    read(body) {
      const { data } = Key.safeParse(body)
      return data ? { canPay: data.data.limit_remaining == null ? null : data.data.limit_remaining > 0 } : null
    },
  },
  generation: {
    // Without this it would drop what a vendor behind it does not support, such as the schema. It names no other model to go on
    // with, so none answers in place of the chosen one.
    adjust: body => ({ ...body, provider: { require_parameters: true } }),
    // In US dollars. With the key of a vendor that the account brought, the vendor charges beside it, so this is not the cost.
    readCost(raw) {
      const { data } = Cost.safeParse(raw)
      return data && !data.is_byok ? data.cost : null
    },
  },
})

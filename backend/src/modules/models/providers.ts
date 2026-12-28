import { z } from "zod"
import type { RunKind } from "@beliefloop/contracts"
import type { ModelPrice } from "./prices"

// What the platform knows about the providers of models. It names no vendor: every vendor is a definition that the composition
// root hands in, and `src/infrastructure/models/providers` holds the code behind it.

// `schema`: the model can be held to a JSON schema. `json`: it only promises JSON, so the schema has to stand in the
// instructions. `none`: neither.
export const StructuredOutput = { Schema: "schema", Json: "json", None: "none" } as const

const Tokens = z.int().positive().nullable()
// What decides whether and how a model is called. Null means that nobody said it, which is neither yes nor no.
export const ModelLimits = z.strictObject({
  contextLength: Tokens,
  maxOutputTokens: Tokens,
  tools: z.boolean().nullable(),
  structuredOutput: z.enum(StructuredOutput).nullable(),
})
export type ModelLimits = z.infer<typeof ModelLimits>
export type ModelCapabilities = ModelLimits & { inputModalities: string[] | null; outputModalities: string[] | null }
export const UNKNOWN_CAPABILITIES: ModelCapabilities = { contextLength: null, maxOutputTokens: null, inputModalities: null, outputModalities: null, tools: null, structuredOutput: null }

// A model as its provider lists it. `id` is what a call names.
export type ModelMetadata = ModelCapabilities & {
  id: string
  name: string | null
  // The price of an ordinary call, or null if it has none that is known. Zero only if the provider says zero.
  price: ModelPrice | null
  // Whether a call can cost something else than `price`: a fee for each request, or another price for a long input.
  hasOtherPrices: boolean
  // The day from which the provider does not serve it any more.
  endsOn: string | null
}
export const namedModel = (id: string, known: Partial<ModelMetadata> = {}): ModelMetadata => ({ ...UNKNOWN_CAPABILITIES, name: null, price: null, hasOtherPrices: false, endsOn: null, ...known, id })

// How to ask for the models without running one.
export type ModelList = {
  // Below the address of the endpoint.
  path: string
  // Whether the provider shows the list only with a valid key. Then an answer proves the key.
  needsKey: boolean
  // Whether it is what this one account may use, rather than all that the provider has.
  isForAccount: boolean
  // Null if this is no list. An entry that cannot be read is left out, and what it does not say is unknown.
  read(body: unknown): ModelMetadata[] | null
}
// An operation that does nothing but look at the key. `canPay` is null if it does not say so.
export type KeyCheck = { path: string; read(body: unknown): { canPay: boolean | null } | null }

export type ProviderDefinition = {
  // What `adapter` names, in the defaults and in the settings.
  id: string
  label: string
  // The name of the provider if nobody gives another, and its address. Null if somebody has to say it.
  defaultName: string | null
  defaultBaseUrl: string | null
  // The other addresses of the vendor itself. These and the default one need no approval by the operator, because they belong
  // to the vendor that an Admin chose. Every other address does.
  otherBaseUrls: string[]
  // False if an endpoint can work without one. Then no key is sent, and none counts as missing.
  needsKey: boolean
  // True if its models run on this server. Then it has no address and no key, costs nothing, is always there, and nobody adds it.
  isLocal?: boolean
  // One part for each type of model that it serves. Another type of model is another part here, with a gateway of its own.
  generation?: {
    // What holds for all of its models.
    capabilities: Partial<ModelCapabilities>
    // Models that are known without a list, with what the vendor documents about them. Nothing is limited to them.
    knownModels: ModelMetadata[]
  }
  // Which models are known with the length of their vectors. For any other one an Admin says it.
  embedding?: { knownModels: { id: string; dimensions: number }[] }
  // Left out if the vendor has no list. Then a name is typed.
  models?: ModelList
  key?: KeyCheck
}
export const MODEL_TYPES = ["generation", "embedding"] as const
export type ModelType = (typeof MODEL_TYPES)[number]
export const typesOf = (definition: ProviderDefinition): ModelType[] => MODEL_TYPES.filter(type => definition[type] !== undefined)
export type ProviderDefinitions = ReadonlyMap<string, ProviderDefinition>

export const officialAddresses = ({ defaultBaseUrl, otherBaseUrls }: ProviderDefinition): string[] => [...(defaultBaseUrl === null ? [] : [defaultBaseUrl]), ...otherBaseUrls]

// Every role asks for JSON. These also let the model use tools.
const ROLES_WITH_TOOLS: ReadonlySet<RunKind> = new Set<RunKind>(["investigator", "skeptic", "assistant"])
export const needsTools = (role: RunKind): boolean => ROLES_WITH_TOOLS.has(role)
// Whether it is known that the model cannot do the work of the role. What is unknown is no reason.
export const cannotServe = (role: RunKind, { tools, structuredOutput }: Pick<ModelCapabilities, "tools" | "structuredOutput">): boolean => structuredOutput === StructuredOutput.None || (tools === false && needsTools(role))
// Null in the modalities is unknown, and then the model stays in the list.
export const isTextModel = ({ inputModalities, outputModalities }: ModelCapabilities): boolean => [inputModalities, outputModalities].every(kinds => kinds === null || kinds.includes("text"))

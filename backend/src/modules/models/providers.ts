import type { ModelPrice } from "./prices"

// What the platform knows about the providers of models. It names no vendor: every vendor is a definition that the composition
// root hands in, and `src/infrastructure/models/providers` holds the code behind it.

// What a model can do. Null means that nobody said it, which is neither yes nor no.
export type ModelCapabilities = {
  // Both in tokens.
  contextLength: number | null
  maxOutputTokens: number | null
  inputModalities: string[] | null
  outputModalities: string[] | null
  tools: boolean | null
  // `schema`: it can be held to a JSON schema. `json`: it only promises JSON, so the schema has to stand in the instructions.
  structuredOutput: "schema" | "json" | "none" | null
}
export const UNKNOWN_CAPABILITIES: ModelCapabilities = { contextLength: null, maxOutputTokens: null, inputModalities: null, outputModalities: null, tools: null, structuredOutput: null }

// A model as its provider lists it. `id` is what a call names.
export type ModelMetadata = ModelCapabilities & { id: string; name: string | null; price: ModelPrice | null }

export type ProviderDefinition = {
  // What `adapter` in models.yaml names.
  id: string
  label: string
  // The name of the provider if a profile gives none, and its address. Null if every profile has to say it.
  defaultName: string | null
  defaultBaseUrl: string | null
  // What holds for all of its models.
  capabilities: Partial<ModelCapabilities>
}

export type ProviderDefinitions = ReadonlyMap<string, ProviderDefinition>

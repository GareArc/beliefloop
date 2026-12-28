import type { LanguageModel } from "ai"
import type { ModelUsage } from "@beliefloop/contracts"
import type { ModelMetadata, ProviderDefinition } from "../../../modules/models"

export type SdkModel = Exclude<LanguageModel, string>
export type Endpoint = { baseUrl: string; apiKey: string }

// How to reach the models of one vendor, or of everybody who speaks one protocol. Whatever is particular about a vendor ends
// here. The gateway owns limits, retries, the budget, the pause and Trace, so an implementation has none of them.
export type GenerationProvider = ProviderDefinition & {
  // Made anew for each physical call, so no key outlives a change of the settings. Every request has to go through `fetch`,
  // because the gate of paid calls stands there.
  connect(model: Endpoint & { provider: string; model: string; fetch: typeof fetch }): SdkModel
  // Reads the `usage` field as the vendor wrote it. Null if it cannot be relied on.
  readUsage(raw: unknown): ModelUsage | null
  // What the vendor says that the call cost, in US dollars. Left out if it never says so.
  readCost?(raw: unknown): number | null
  // Asks for the models without running one. Left out if the vendor has no such list. Then a name is typed.
  models?: ModelList
}

export type ModelList = {
  // Below the address of the endpoint.
  path: string
  // Null if this is no list. An entry that cannot be read is left out, and what it does not say is unknown.
  read(body: unknown): ModelMetadata[] | null
}

// The providers of one deployment, by ID. Nobody can add one later.
export type ProviderRegistry = ReadonlyMap<string, GenerationProvider>
export function createProviderRegistry(providers: GenerationProvider[]): ProviderRegistry {
  const registry = new Map(providers.map(provider => [provider.id, provider]))
  if (registry.size < providers.length) throw new Error("Two model providers have the same ID")
  return registry
}

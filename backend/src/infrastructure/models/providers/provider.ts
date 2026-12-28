import type { EmbeddingModel as SdkEmbedding, LanguageModel } from "ai"
import type { ModelUsage } from "@beliefloop/contracts"
import type { ModelLimits, ProviderDefinition } from "../../../modules/models"

export type SdkModel = Exclude<LanguageModel, string>
export type SdkEmbeddingModel = Extract<SdkEmbedding, { specificationVersion: "v4" }>
// `apiKey` is null for an endpoint without one.
export type EmbeddingConnection = { provider: string; model: string; baseUrl: string; apiKey: string | null; fetch: typeof fetch }
// `structuredOutput` is how this model can be asked for JSON, or null if nobody knows.
export type Connection = EmbeddingConnection & { structuredOutput: ModelLimits["structuredOutput"] }

// How to reach the models of one vendor, or of everybody who speaks one protocol. Whatever is particular about a vendor ends
// here. The gateways own limits, retries, the budget, the pause and Trace, so an implementation has none of them.
//
// Each type of model is one part, and each part has one gateway. A provider has the parts that it serves.
export type ProviderAdapter = Omit<ProviderDefinition, "generation" | "embedding"> & {
  generation?: GenerationPart
  embedding?: RemoteEmbeddingPart | KnownEmbeddings
  // How the key, and whatever else the vendor insists on, goes with the requests for `models` and `key`. Left out if it is a
  // bearer token. `connect` leaves this to the SDK.
  headersWith?(apiKey: string): Record<string, string>
}

export type GenerationPart = NonNullable<ProviderDefinition["generation"]> & {
  // Made anew for each physical call, so no key outlives a change of the settings. Every request has to go through `fetch`,
  // because the gate of paid calls stands there.
  connect(connection: Connection): SdkModel
  // Reads the `usage` field as the vendor wrote it. Null if it cannot be relied on.
  readUsage(raw: unknown): ModelUsage | null
  // What the vendor says that the call cost, in US dollars. Left out if it never says so.
  readCost?(raw: unknown): number | null
}

// All that there is to say about a provider whose models run on this server.
type KnownEmbeddings = NonNullable<ProviderDefinition["embedding"]>
export type RemoteEmbeddingPart = KnownEmbeddings & {
  // As for generation.
  connect(connection: EmbeddingConnection): SdkEmbeddingModel
  // More texts are sent in several calls.
  maxTexts: number
}

// The providers of one deployment, by ID. Nobody can add one later.
export type ProviderRegistry = ReadonlyMap<string, ProviderAdapter>
export function createProviderRegistry(providers: ProviderAdapter[]): ProviderRegistry {
  const registry = new Map(providers.map(provider => [provider.id, provider]))
  if (registry.size < providers.length) throw new Error("Two model providers have the same ID")
  return registry
}

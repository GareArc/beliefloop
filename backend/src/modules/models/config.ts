import type { RunKind } from "@beliefloop/contracts"
import { ConfigurationError, EndpointUrl } from "../../shared/config"
import { type ModelLimits, type ProviderDefinition, officialAddresses, type ProviderDefinitions } from "./providers"

export const DEFAULT_MAX_REQUEST_BYTES = 256 * 1024
const DEFAULT_CONCURRENT_CALLS = 4

// What a deployment starts with, as code. Everything else is a setting. `keyEnv` names the variable that gives the key until
// the settings hold one.
type EndpointDefault = { adapter: string; model: string; provider?: string; baseUrl?: string; keyEnv?: string | null; maxRequestBytes?: number }
export type ProfileDefault = EndpointDefault & Partial<ModelLimits>
// `dimensions` can be left out for a model that its provider knows.
export type EmbeddingDefault = EndpointDefault & { dimensions?: number }
export type ModelDefaults = {
  profiles: Record<string, ProfileDefault>
  // The profile of every role that has no other one.
  generation: string
  roles?: Partial<Record<RunKind, string>>
  embedding: EmbeddingDefault
  concurrentCalls?: number
}

// `provider` tells endpoints apart that serve a model under the same name, in usage and in vector spaces.
type Endpoint = { name: string; adapter: string; provider: string; model: string; keyEnv: string | null; maxRequestBytes: number }
export type GenerationProfile = Endpoint & ModelLimits & { baseUrl: string }
// `baseUrl` is null for a model that runs on this server.
export type EmbeddingProfile = Endpoint & { baseUrl: string | null; dimensions: number }
// There is one embedding at a time, so it needs no name of its own.
export const EMBEDDING_PROFILE = "embedding"

export type ModelConfig = {
  generation: GenerationProfile
  embedding: EmbeddingProfile
  roles: Partial<Record<RunKind, GenerationProfile>>
  concurrentCalls: number
}

// What is known about the model of a profile: what `profile` says itself, then what the definition says about this model, then
// what holds for all models of the provider. The rest stays null, which keeps nobody from trying.
export function completed(profile: Omit<GenerationProfile, keyof ModelLimits> & Partial<ModelLimits>, definitions: ProviderDefinitions): GenerationProfile {
  const { knownModels, capabilities } = definitions.get(profile.adapter)!.generation!
  const known = knownModels.find(({ id }) => id === profile.model)
  const limit = <K extends keyof ModelLimits>(name: K): ModelLimits[K] => profile[name] ?? known?.[name] ?? (capabilities as Partial<ModelLimits>)[name] ?? (null as ModelLimits[K])
  return { ...profile, tools: limit("tools"), contextLength: limit("contextLength"), maxOutputTokens: limit("maxOutputTokens"), structuredOutput: limit("structuredOutput") }
}

// One endpoint with one credential, or this server itself. That one has no address and no key.
export type ModelProvider = { name: string; label: string; adapter: string; baseUrl: string | null; needsKey: boolean; variables: string[] }

// What applies unless somebody changed it, and what an Admin can choose from.
export type ModelCatalog = {
  definitions: ProviderDefinitions
  config: ModelConfig
  profiles: ReadonlyMap<string, GenerationProfile>
  providers: ReadonlyMap<string, ModelProvider>
}

// Two spellings of one address are the same: the case of the host, a default port and a slash at the end do not count.
export const addressOf = (url: string) => (URL.canParse(url) ? new URL(url).href : url).replace(/\/+$/, "")

// The only addresses that a key or a prompt may go to: the built-in ones, and what the operator approved beside them.
// Everything else is refused, also localhost and private networks. Each entry is one address with its path, not a pattern.
// The one addition is the address of a vendor itself, for a provider of that kind alone.
export type EndpointPolicy = { addresses: string[]; isApproved(url: string, adapter?: string): boolean }
export function createEndpointPolicy({ providers, definitions }: Pick<ModelCatalog, "providers" | "definitions">, approved: string[] = []): EndpointPolicy {
  // Shown as the defaults spell them, so that a client finds the present address among them.
  const builtIn = [...providers.values()].flatMap(({ baseUrl }) => (baseUrl === null ? [] : [baseUrl]))
  const addresses = new Map([...approved, ...builtIn].map(url => [addressOf(url), url]))
  return { addresses: [...addresses.values()].toSorted(), isApproved: (url, adapter = "") => addresses.has(addressOf(url)) || isOfficial(url, definitions.get(adapter)) }
}

const isOfficial = (url: string, definition: ProviderDefinition | undefined) => definition !== undefined && officialAddresses(definition).some(address => addressOf(address) === addressOf(url))

// Diagnostics name the setting and the rule it broke, never its value.
const broken = (subject: string, problem: string) => new ConfigurationError(`Invalid model defaults: ${subject}: ${problem}`)

export function createModelCatalog({ profiles: given, generation, roles = {}, embedding, concurrentCalls = DEFAULT_CONCURRENT_CALLS }: ModelDefaults, definitions: ProviderDefinitions): ModelCatalog {
  const providers = new Map<string, ModelProvider>()

  // A name of a provider stands for one address, because its credential is sent there and nowhere else.
  function endpointOf(name: string, type: "generation" | "embedding", { adapter, model, provider: named, baseUrl: address, keyEnv = null, maxRequestBytes = DEFAULT_MAX_REQUEST_BYTES }: EndpointDefault) {
    const definition = definitions.get(adapter)
    if (!definition?.[type]) throw broken(name, `this version has no adapter "${adapter}" for this type of model`)
    const provider = named ?? definition.defaultName
    const baseUrl = definition.isLocal ? null : (address ?? definition.defaultBaseUrl)
    if (provider === null) throw broken(name, "it names no provider")
    if (!definition.isLocal && !EndpointUrl.safeParse(baseUrl).success) throw broken(name, "its baseUrl is no address without credentials and a query")
    const known = providers.get(provider)
    if (!known) providers.set(provider, { name: provider, label: provider === definition.defaultName ? definition.label : provider, adapter, baseUrl, needsKey: definition.needsKey, variables: [] })
    else if (known.adapter !== adapter || addressOf(known.baseUrl ?? "") !== addressOf(baseUrl ?? "")) throw broken(name, `its provider "${provider}" already stands for another endpoint. Give it a name of its own`)
    const { variables } = providers.get(provider)!
    if (keyEnv !== null && !variables.includes(keyEnv)) variables.push(keyEnv)
    return { name, adapter, provider, model, baseUrl, keyEnv, maxRequestBytes }
  }

  const profiles = new Map(Object.entries(given).map(([name, { tools, contextLength, maxOutputTokens, structuredOutput, ...endpoint }]) => {
    const { baseUrl, ...rest } = endpointOf(name, "generation", endpoint)
    return [name, completed({ ...rest, baseUrl: baseUrl!, tools, contextLength, maxOutputTokens, structuredOutput }, definitions)] as const
  }))
  const profileOf = (purpose: string, name: string) => {
    const profile = profiles.get(name)
    if (!profile) throw broken(purpose, `there is no profile "${name}"`)
    return profile
  }
  const { dimensions, ...rest } = embedding
  const endpoint = endpointOf(EMBEDDING_PROFILE, "embedding", rest)
  const length = dimensions ?? dimensionsOf(definitions.get(endpoint.adapter)!, endpoint.model)
  if (length === null) throw broken(EMBEDDING_PROFILE, "it does not say how many dimensions the model has")
  // What runs on this server needs no setup, so it can always be chosen.
  for (const { id, label, defaultName, isLocal } of definitions.values()) {
    if (isLocal && defaultName !== null && !providers.has(defaultName)) providers.set(defaultName, { name: defaultName, label, adapter: id, baseUrl: null, needsKey: false, variables: [] })
  }
  return {
    definitions,
    profiles,
    providers,
    config: {
      generation: profileOf("generation", generation),
      embedding: { ...endpoint, dimensions: length },
      roles: Object.fromEntries(Object.entries(roles).map(([role, name]) => [role, profileOf(role, name)])),
      concurrentCalls,
    },
  }
}

// Null if nobody but an Admin can say it.
export const dimensionsOf = ({ embedding }: ProviderDefinition, model: string): number | null => embedding?.knownModels.find(({ id }) => id === model)?.dimensions ?? null

import type { RunKind, EmbeddingModel, ModelGateway, TextGateway } from "@beliefloop/contracts"
import { EmbeddingAdapter, type EmbeddingProfile, type GenerationProfile, keyMissing, type ModelCatalog, type ModelConfig, type ModelSettings, parseModelCatalog as parseCatalog, parseModelConfig as parseConfig, type RemoteEmbeddingProfile } from "../../modules/models"
import { OPEN_GATE, type PaidCallGate } from "../../shared/paid-calls"
import { CallSlots } from "./calls"
import { createLocalEmbedding, createRemoteEmbedding } from "./embedding"
import { createGenerationGateway } from "./generation"
import { type ProviderRegistry, PROVIDERS } from "./providers"

export { type ModelConfig, runsLocally } from "../../modules/models"
export { createModelDirectory } from "./directory"
export { createProviderRegistry, type GenerationProvider, type ProviderRegistry, PROVIDERS } from "./providers"

export const parseModelConfig = (yaml: string, providers: ProviderRegistry = PROVIDERS): ModelConfig => parseConfig(yaml, providers)
export const parseModelCatalog = (yaml: string, providers: ProviderRegistry = PROVIDERS): ModelCatalog => parseCatalog(yaml, providers)

export type Models = {
  // The model of the role. A gateway stays valid: with settings that can change, each call uses the committed ones.
  generation(role: RunKind): ModelGateway & TextGateway
  embedding: EmbeddingModel
  // Names of the variables without a key at the start, for a command that ends if one is missing. A server asks
  // `ModelSettings.readiness` instead. What needs a key rejects every call with `misconfigured`, and the rest still works.
  missingSecrets: string[]
  close(): Promise<void>
}

// Says what to call and with which key, at the moment of a call. Rejects with ModelConfigurationError if something is missing.
export type ModelSource = Pick<ModelSettings, "resolve" | "embedding">

// The models of one fixed configuration, with the keys that the environment holds now. It has no prices, so its calls record
// no estimate.
export function createModels(config: ModelConfig, environment: Record<string, string | undefined>, gate: PaidCallGate = OPEN_GATE, providers: ProviderRegistry = PROVIDERS): Models {
  const { generation, roles, embedding, concurrentCalls } = config
  const remote = embedding.adapter === EmbeddingAdapter.OpenAICompatible ? [embedding] : []
  const variables = [generation, ...Object.values(roles), ...remote].map(({ keyEnv }) => keyEnv)
  const keys = new Map(variables.flatMap(name => (name === null ? [] : [[name, environment[name]?.trim() || null] as const])))
  const withKey = <P extends GenerationProfile | RemoteEmbeddingProfile>(profile: P) => {
    const apiKey = keys.get(profile.keyEnv ?? "") ?? null
    if (apiKey === null && profile.keyEnv !== null) throw keyMissing(profile)
    return { profile, apiKey, concurrentCalls, priceOf: () => null }
  }
  const source: ModelSource = {
    resolve: async role => withKey(roles[role] ?? generation),
    embedding: async profile => {
      const bound = withKey(profile)
      return { ...bound, apiKey: bound.apiKey! }
    },
  }
  const missingSecrets = [...keys].flatMap(([name, key]) => (key ? [] : [name]))
  return createModelsFrom(source, { embedding, concurrentCalls, missingSecrets }, gate, providers)
}

// The models that `source` names at each call. The embedding profile is fixed.
export function createModelsFrom(
  source: ModelSource,
  { embedding, concurrentCalls, missingSecrets }: { embedding: EmbeddingProfile; concurrentCalls: number; missingSecrets: string[] },
  gate: PaidCallGate,
  providers: ProviderRegistry,
): Models {
  const slots = new CallSlots(concurrentCalls)
  const sized = <T extends { concurrentCalls: number }>(bound: T): T => {
    slots.resize(bound.concurrentCalls)
    return bound
  }
  const { model, close } = createEmbedding()
  return { generation: role => createGenerationGateway(async () => sized(await source.resolve(role)), providers, slots, gate), embedding: model, missingSecrets, close }

  function createEmbedding(): { model: EmbeddingModel; close(): Promise<void> } {
    if (embedding.adapter === EmbeddingAdapter.Transformers) {
      const model = createLocalEmbedding(embedding)
      return { model, close: () => model.close() }
    }
    const bindingNow = async () => sized(await source.embedding(embedding))
    return { model: createRemoteEmbedding(embedding, bindingNow, slots, gate), close: async () => {} }
  }
}

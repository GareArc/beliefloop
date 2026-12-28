import type { EmbeddingModel, ModelGateway, RunKind, TextGateway, VectorSpace } from "@beliefloop/contracts"
import { createModelCatalog as catalogOf, type EmbeddingProfile, type GenerationProfile, keyMissing, type ModelCatalog, type ModelDefaults, type ModelSettings } from "../../modules/models"
import { OPEN_GATE, type PaidCallGate } from "../../shared/paid-calls"
import { CallSlots } from "./calls"
import { createRemoteEmbedding, type RemoteEmbedding } from "./embedding"
import { createGenerationGateway } from "./generation"
import { createLocalEmbedding, type LocalEmbedding } from "./local-embedding"
import { type ProviderRegistry, PROVIDERS } from "./providers"

export { type ModelDefaults, runsLocally } from "../../modules/models"
export { DEFAULT_MODELS, LOCAL_EMBEDDING } from "./providers/defaults"
export { createModelDirectory } from "./directory"
export { createProviderRegistry, type ProviderAdapter, type ProviderRegistry, PROVIDERS } from "./providers"

export const createModelCatalog = (defaults: ModelDefaults, providers: ProviderRegistry = PROVIDERS): ModelCatalog => catalogOf(defaults, providers)

export type Models = {
  // The model of the role. A gateway stays valid: with settings that can change, each call uses the committed ones.
  generation(role: RunKind): ModelGateway & TextGateway
  embeddings: {
    // The one that is chosen now.
    now(): Promise<Embedding>
    // The one that made the vectors of this space, as long as its provider can still be asked. Null if there is none.
    forSpace(space: VectorSpace): Promise<Embedding | null>
  }
  // Names of the variables without a key at the start, for a command that ends if one is missing. A server asks
  // `ModelSettings.readiness` instead. What needs a key rejects every call with `misconfigured`, and the rest still works.
  missingSecrets: string[]
  close(): Promise<void>
}

// Says what to call and with which key, at the moment of a call. Rejects with ModelConfigurationError if something is missing.
type Embedding = EmbeddingModel & Partial<Pick<RemoteEmbedding, "maxTexts">>
export type ModelSource = Pick<ModelSettings, "resolve" | "embedding" | "embeddingsLike" | "embeddingBinding">

// The models of `defaults` as they are, with the keys that the environment holds now. It has no prices, so its calls record
// no estimate.
export function createModels(defaults: ModelDefaults, environment: Record<string, string | undefined>, gate: PaidCallGate = OPEN_GATE, providers: ProviderRegistry = PROVIDERS): Models & { embedding: EmbeddingModel } {
  const { generation, roles, embedding, concurrentCalls } = catalogOf(defaults, providers).config
  const variables = [generation, ...Object.values(roles), embedding].map(({ keyEnv }) => keyEnv)
  const keys = new Map(variables.flatMap(name => (name === null ? [] : [[name, environment[name]?.trim() || null] as const])))
  const bindingOf = (profile: GenerationProfile | EmbeddingProfile) => {
    const apiKey = keys.get(profile.keyEnv ?? "") ?? null
    if (apiKey === null && profile.keyEnv !== null) throw keyMissing(profile)
    return { apiKey, concurrentCalls, priceOf: () => null }
  }
  const source: ModelSource = {
    async resolve(role) {
      const profile = roles[role] ?? generation
      return { profile, ...bindingOf(profile) }
    },
    embedding: async () => embedding,
    embeddingsLike: async () => [embedding],
    embeddingBinding: async profile => bindingOf(profile),
  }
  const missingSecrets = [...keys].flatMap(([name, key]) => (key ? [] : [name]))
  const { open, ...models } = platformOf(source, { concurrentCalls, missingSecrets }, gate, providers)
  return { ...models, embedding: open(embedding) }
}

// The models that `source` names at each call.
export function createModelsFrom(source: ModelSource, options: { concurrentCalls: number; missingSecrets: string[] }, gate: PaidCallGate, providers: ProviderRegistry): Models {
  const { open: _, ...models } = platformOf(source, options, gate, providers)
  return models
}

function platformOf(source: ModelSource, { concurrentCalls, missingSecrets }: { concurrentCalls: number; missingSecrets: string[] }, gate: PaidCallGate, providers: ProviderRegistry): Models & { open(profile: EmbeddingProfile): Embedding } {
  const slots = new CallSlots(concurrentCalls)
  const sized = <T extends { concurrentCalls: number }>(bound: T): T => {
    slots.resize(bound.concurrentCalls)
    return bound
  }
  // Loading one takes seconds and much memory, so it stays until the process ends.
  const local = new Map<string, LocalEmbedding>()
  function open(profile: EmbeddingProfile): Embedding {
    const { adapter, model, baseUrl } = profile
    if (baseUrl !== null) {
      const part = providers.get(adapter)?.embedding
      if (!part || !("connect" in part)) throw new Error(`No provider of embeddings is registered as "${adapter}"`)
      return createRemoteEmbedding({ ...profile, baseUrl }, part, async () => sized(await source.embeddingBinding(profile)), slots, gate)
    }
    const opened = local.get(model) ?? createLocalEmbedding(profile)
    local.set(model, opened)
    return opened
  }
  return {
    open,
    generation: role => createGenerationGateway(async () => sized(await source.resolve(role)), providers, slots, gate),
    embeddings: {
      now: async () => open(await source.embedding()),
      async forSpace(space) {
        const candidates = await source.embeddingsLike(space.model, space.dimensions)
        return candidates.map(open).find(candidate => Bun.deepEquals(candidate.space, space)) ?? null
      },
    },
    missingSecrets,
    close: async () => void (await Promise.all([...local.values()].map(model => model.close()))),
  }
}

import type { ActorKind, EmbeddingModel, ModelGateway, VectorSpace } from "../../../contracts"
import { ModelConfigurationError } from "../../shared/model-configuration"
import { OPEN_GATE, type PaidCallGate } from "../../shared/paid-calls"
import { CallSlots } from "./calls"
import {
  Adapter,
  type EmbeddingProfile,
  type GenerationProfile,
  type ModelConfig,
  type RemoteEmbeddingProfile,
} from "./config"
import { createLocalEmbedding, createRemoteEmbedding, remoteSpace } from "./embedding"
import { createGenerationGateway } from "./generation"

export { type ModelConfig, parseModelConfig } from "./config"
export { runsLocally } from "./embedding"

export type Models = {
  // The profile bound to the role, or the default one.
  generation(role: ActorKind): ModelGateway
  embedding: EmbeddingModel
  // Names of unset variables. What needs one rejects every call with `misconfigured`, and the rest still works.
  missingSecrets: string[]
  close(): Promise<void>
}

export function createModels(
  { generation, embedding, roles, concurrentCalls }: ModelConfig,
  environment: Record<string, string | undefined>,
  gate: PaidCallGate = OPEN_GATE,
): Models {
  const slots = new CallSlots(concurrentCalls)
  const missing = new Set<string>()
  const secret = (name: string) => {
    const value = environment[name]?.trim()
    if (!value) missing.add(name)
    return value
  }

  const gateways = new Map<string, ModelGateway>()
  const bind = (profile: GenerationProfile): ModelGateway => {
    const key = secret(profile.keyEnv)
    const gateway =
      gateways.get(profile.name) ??
      (key ? createGenerationGateway(profile, key, slots, gate) : { generate: rejectWithout(profile) })
    gateways.set(profile.name, gateway)
    return gateway
  }
  const standard = bind(generation)
  const overrides = new Map(Object.entries(roles).map(([role, profile]) => [role, bind(profile)]))
  const { model, close } = createEmbedding(embedding, secret, slots, gate)

  return { generation: role => overrides.get(role) ?? standard, embedding: model, missingSecrets: [...missing], close }
}

function createEmbedding(
  profile: EmbeddingProfile,
  secret: (name: string) => string | undefined,
  slots: CallSlots,
  gate: PaidCallGate,
): { model: EmbeddingModel; close(): Promise<void> } {
  if (profile.adapter === Adapter.Transformers) {
    const model = createLocalEmbedding(profile)
    return { model, close: () => model.close() }
  }
  const key = secret(profile.keyEnv)
  const space: VectorSpace = remoteSpace(profile)
  const model = key ? createRemoteEmbedding(profile, key, slots, gate) : { space, embed: rejectWithout(profile) }
  return { model, close: async () => {} }
}

// The message names the variable, never a value.
function rejectWithout({ name, provider, model, keyEnv }: GenerationProfile | RemoteEmbeddingProfile): () => Promise<never> {
  return async () => {
    throw new ModelConfigurationError(`${keyEnv} is not set`, { profile: name, provider, model })
  }
}

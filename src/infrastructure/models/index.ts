import type { RunKind, EmbeddingModel, ModelGateway, TextGateway } from "../../../contracts"
import { Adapter, type EmbeddingProfile, isCli, keyMissing, type ModelConfig, type ModelSettings, type RemoteEmbeddingProfile, type RemoteGenerationProfile } from "../../modules/models"
import { OPEN_GATE, type PaidCallGate } from "../../shared/paid-calls"
import { CallSlots } from "./calls"
import type { CliModels } from "./cli"
import { createLocalEmbedding, createRemoteEmbedding } from "./embedding"
import { createGenerationGateway } from "./generation"

export { type ModelConfig, parseModelConfig, runsLocally } from "../../modules/models"
export { createEndpointChecker } from "./check"
export { createCliModels } from "./cli"
export { ACCOUNT_ACTIONS, type AccountAction, runAccountCommand } from "./cli/account"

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
export type ModelSource = Pick<ModelSettings, "generation" | "embedding">

// The models of one fixed configuration, with the keys that the environment holds now. It has no prices, so its calls record
// no estimate.
export function createModels(config: ModelConfig, environment: Record<string, string | undefined>, gate: PaidCallGate = OPEN_GATE, cli: CliModels | null = null): Models {
  const { generation, roles, embedding, concurrentCalls } = config
  const remote = embedding.adapter === Adapter.OpenAICompatible ? [embedding] : []
  const variables = [...[generation, ...Object.values(roles)].flatMap(profile => (isCli(profile) ? [] : [profile])), ...remote].map(({ keyEnv }) => keyEnv)
  const keys = new Map(variables.map(name => [name, environment[name]?.trim() || null]))
  const withKey = <P extends RemoteGenerationProfile | RemoteEmbeddingProfile>(profile: P) => {
    const apiKey = keys.get(profile.keyEnv)
    if (!apiKey) throw keyMissing(profile)
    return { profile, apiKey, concurrentCalls, priceOf: () => null }
  }
  const source: ModelSource = {
    async generation(role) {
      const profile = roles[role] ?? generation
      return isCli(profile) ? { profile, apiKey: null, concurrentCalls, priceOf: () => null } : withKey(profile)
    },
    embedding: async profile => withKey(profile),
  }
  const missingSecrets = [...keys].flatMap(([name, key]) => (key ? [] : [name]))
  return createModelsFrom(source, { embedding, concurrentCalls, missingSecrets }, gate, cli)
}

// The models that `source` names at each call. The embedding profile is fixed.
export function createModelsFrom(
  source: ModelSource,
  { embedding, concurrentCalls, missingSecrets }: { embedding: EmbeddingProfile; concurrentCalls: number; missingSecrets: string[] },
  gate: PaidCallGate,
  cli: CliModels | null = null,
): Models {
  const slots = new CallSlots(concurrentCalls)
  const sized = <T extends { concurrentCalls: number }>(bound: T): T => {
    slots.resize(bound.concurrentCalls)
    return bound
  }
  const { model, close } = createEmbedding()
  return { generation: role => createGenerationGateway(async () => sized(await source.generation(role)), slots, gate, cli), embedding: model, missingSecrets, close }

  function createEmbedding(): { model: EmbeddingModel; close(): Promise<void> } {
    if (embedding.adapter === Adapter.Transformers) {
      const model = createLocalEmbedding(embedding)
      return { model, close: () => model.close() }
    }
    const bindingNow = async () => sized(await source.embedding(embedding))
    return { model: createRemoteEmbedding(embedding, bindingNow, slots, gate), close: async () => {} }
  }
}

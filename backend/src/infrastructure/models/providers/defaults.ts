import { ActorKind } from "@beliefloop/contracts"
import type { EmbeddingDefault, ModelDefaults } from "../../../modules/models"

const FLASH = { adapter: "deepseek", model: "deepseek-flash", keyEnv: "DEEPSEEK_API_KEY" }
// Runs on the CPU of this server, so the search works before anybody entered a key.
export const LOCAL_EMBEDDING: EmbeddingDefault = { adapter: "transformers", model: "Xenova/multilingual-e5-small" }

// What a new deployment starts with. An Admin changes all of it in the settings.
export const DEFAULT_MODELS: ModelDefaults = {
  profiles: {
    standard: FLASH,
    // For Providers. They send a whole capture, and a repair sends it again with the earlier answer.
    extraction: { ...FLASH, maxRequestBytes: 1024 * 1024 },
  },
  generation: "standard",
  roles: { [ActorKind.Provider]: "extraction" },
  embedding: LOCAL_EMBEDDING,
}

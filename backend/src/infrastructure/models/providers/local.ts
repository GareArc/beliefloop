import { LOCAL_MODELS, LOCAL_PROVIDER } from "../../../modules/models"
import type { ProviderAdapter } from "./provider"

// The models that run on this server. ../local-embedding.ts runs them.
export const local: ProviderAdapter = {
  id: "transformers",
  label: "On this server",
  defaultName: LOCAL_PROVIDER,
  defaultBaseUrl: null,
  otherBaseUrls: [],
  needsKey: false,
  isLocal: true,
  embedding: { knownModels: Object.entries(LOCAL_MODELS).map(([id, { dimensions }]) => ({ id, dimensions })) },
}

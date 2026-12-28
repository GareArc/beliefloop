import { deepSeek } from "./deepseek"
import { openAICompatible } from "./openai-compatible"
import { createProviderRegistry } from "./provider"

export { createProviderRegistry, type GenerationProvider, type ProviderRegistry } from "./provider"

// Every provider that this version supports. See docs/model-platform.md for how to add one.
export const PROVIDERS = createProviderRegistry([deepSeek, openAICompatible])

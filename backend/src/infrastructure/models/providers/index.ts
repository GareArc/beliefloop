import { deepSeek } from "./deepseek"
import { openAICompatible } from "./openai-compatible"
import { openRouter } from "./openrouter"
import { openAI, qwen, selfHosted } from "./presets"
import { createProviderRegistry } from "./provider"

export { createProviderRegistry, type GenerationProvider, type ProviderRegistry } from "./provider"

// Every kind of provider that this version supports, in the order in which it is offered. See docs/model-platform.md for how to
// add one.
export const PROVIDERS = createProviderRegistry([deepSeek, openRouter, openAI, qwen, selfHosted, openAICompatible])

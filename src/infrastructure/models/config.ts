import { z } from "zod"
import { ActorKind, Text } from "../../../contracts"
import { ConfigurationError } from "../../shared/config"
import { LOCAL_MODELS, type LocalModelName } from "./local-models"

const DEFAULT_MAX_REQUEST_BYTES = 256 * 1024
const DEFAULT_CONCURRENT_CALLS = 4

export const Adapter = {
  DeepSeek: "deepseek",
  OpenAICompatible: "openai-compatible",
  Transformers: "transformers",
} as const

const BaseUrl = z.url({ protocol: /^https?$/, error: "must be an http(s) URL" }).refine(
  value => {
    if (!URL.canParse(value)) return true
    const { username, password, search, hash } = new URL(value)
    return !(username || password || search || hash)
  },
  { error: "must not contain credentials, a query or a fragment" },
)

const maxRequestBytes = z.int().positive().default(DEFAULT_MAX_REQUEST_BYTES)
const remote = {
  model: Text,
  keyEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/, "must be the name of an environment variable"),
  maxRequestBytes,
}
// `provider` tells endpoints apart that serve a model under the same name, in usage and in vector spaces.
const openAICompatible = {
  ...remote,
  adapter: z.literal(Adapter.OpenAICompatible),
  provider: z.string().regex(/^[a-z][a-z0-9-]*$/, "must be a short lowercase name"),
  baseUrl: BaseUrl,
}
// False declares a model without tool calling, so that a request with tools fails before any call.
const tools = z.boolean().default(true)

const GenerationProfile = z.discriminatedUnion("adapter", [
  z
    .strictObject({ ...remote, adapter: z.literal(Adapter.DeepSeek), baseUrl: BaseUrl.optional(), tools })
    .transform(profile => ({ ...profile, provider: Adapter.DeepSeek })),
  z.strictObject({ ...openAICompatible, tools }),
])
const EmbeddingProfile = z.discriminatedUnion("adapter", [
  z.strictObject({ ...openAICompatible, dimensions: z.int().positive() }),
  z.strictObject({
    adapter: z.literal(Adapter.Transformers),
    model: z.enum(Object.keys(LOCAL_MODELS) as LocalModelName[]),
    maxRequestBytes,
  }),
])

const Selection = z.strictObject({
  profiles: z.record(z.string(), z.unknown()),
  generation: Text,
  embedding: Text,
  roles: z.partialRecord(z.enum(ActorKind), Text).default({}),
  concurrentCalls: z.int().positive().default(DEFAULT_CONCURRENT_CALLS),
})

type Named<T> = T & { name: string }
export type GenerationProfile = Named<z.infer<typeof GenerationProfile>>
export type EmbeddingProfile = Named<z.infer<typeof EmbeddingProfile>>
export type RemoteEmbeddingProfile = Extract<EmbeddingProfile, { adapter: typeof Adapter.OpenAICompatible }>
export type LocalEmbeddingProfile = Extract<EmbeddingProfile, { adapter: typeof Adapter.Transformers }>

export type ModelConfig = {
  generation: GenerationProfile
  embedding: EmbeddingProfile
  roles: Partial<Record<ActorKind, GenerationProfile>>
  concurrentCalls: number
}

// Validates the selected profiles only. Diagnostics name the setting and the rule it broke, never its value.
export function parseModelConfig(yaml: string): ModelConfig {
  const selection = parse(Selection, "models", parseYaml(yaml))
  const select = <T extends object>(schema: z.ZodType<T>, purpose: string, name: string): Named<T> => {
    if (!Object.hasOwn(selection.profiles, name)) {
      throw new ConfigurationError(`Invalid model configuration: ${purpose} selects the unknown profile "${name}"`)
    }
    return { ...parse(schema, `${purpose} profile "${name}"`, selection.profiles[name]), name }
  }
  const roles = Object.entries(selection.roles).map(([role, name]) => [role, select(GenerationProfile, role, name)])
  return {
    generation: select(GenerationProfile, "generation", selection.generation),
    embedding: select(EmbeddingProfile, "embedding", selection.embedding),
    roles: Object.fromEntries(roles),
    concurrentCalls: selection.concurrentCalls,
  }
}

function parseYaml(yaml: string): unknown {
  try {
    return Bun.YAML.parse(yaml)
  } catch {
    throw new ConfigurationError("Invalid model configuration: it is not valid YAML")
  }
}

function parse<T>(schema: z.ZodType<T>, subject: string, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (parsed.success) return parsed.data
  const problems = parsed.error.issues.map(({ path, message }) => [path.join("."), message].filter(Boolean).join(" "))
  throw new ConfigurationError(`Invalid model configuration: ${subject}: ${problems.join("; ")}`)
}

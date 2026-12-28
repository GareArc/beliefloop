import { z } from "zod"
import { RunKind, Text } from "@beliefloop/contracts"
import { ConfigurationError, EndpointUrl } from "../../shared/config"
import { LOCAL_MODELS, type LocalModelName } from "./local-models"

export const DEFAULT_MAX_REQUEST_BYTES = 256 * 1024
const DEFAULT_CONCURRENT_CALLS = 4

export const Adapter = {
  DeepSeek: "deepseek",
  OpenAICompatible: "openai-compatible",
  Transformers: "transformers",
} as const

const maxRequestBytes = z.int().positive().default(DEFAULT_MAX_REQUEST_BYTES)
const remote = {
  model: Text,
  keyEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/, "must be the name of an environment variable"),
  maxRequestBytes,
}
// `provider` tells endpoints apart that serve a model under the same name, in usage and in vector spaces.
const ProviderName = z.string().regex(/^[a-z][a-z0-9-]*$/, "must be a short lowercase name")
const openAICompatible = {
  ...remote,
  adapter: z.literal(Adapter.OpenAICompatible),
  provider: ProviderName,
  baseUrl: EndpointUrl,
}
// False declares a model without tool calling, so that a request with tools fails before any call.
const tools = z.boolean().default(true)

const GenerationProfile = z.discriminatedUnion("adapter", [
  // Another name is only needed for a second address, such as that of a proxy.
  z.strictObject({ ...remote, adapter: z.literal(Adapter.DeepSeek), provider: ProviderName.default(Adapter.DeepSeek), baseUrl: EndpointUrl.optional(), tools }),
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
  roles: z.partialRecord(z.enum(RunKind), Text).default({}),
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
  roles: Partial<Record<RunKind, GenerationProfile>>
  concurrentCalls: number
}

const readSelection = (yaml: string) => parse(Selection, "models", parseYaml(yaml))

// Validates the selected profiles only. Diagnostics name the setting and the rule it broke, never its value.
export function parseModelConfig(yaml: string): ModelConfig {
  const selection = readSelection(yaml)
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

// Where the adapter sends a call if a profile names no address.
const DEEPSEEK_URL = "https://api.deepseek.com"

// One endpoint with one credential.
export type ModelProvider = { name: string; adapter: GenerationProfile["adapter"]; baseUrl: string; variables: string[] }

// Everything that models.yaml offers: what applies unless somebody changed it, and what an Admin can choose from.
export type ModelCatalog = {
  config: ModelConfig
  profiles: ReadonlyMap<string, GenerationProfile>
  providers: ReadonlyMap<string, ModelProvider>
  // Profiles that nothing selects and that could not be selected, with the rule that they break.
  unusable: { name: string; problem: string }[]
}

// Two spellings of one address are the same: the case of the host, a default port and a slash at the end do not count.
export const addressOf = (url: string) => (URL.canParse(url) ? new URL(url).href : url).replace(/\/+$/, "")

// The only addresses that a key or a prompt may go to: those in models.yaml, and what the operator approved beside them.
// Everything else is refused, also localhost and private networks. Each entry is one address with its path, not a pattern.
export type EndpointPolicy = { addresses: string[]; isApproved(url: string): boolean }
export function createEndpointPolicy({ providers }: Pick<ModelCatalog, "providers">, approved: string[] = []): EndpointPolicy {
  // Shown as models.yaml spells them, so that a client finds the present address among them.
  const addresses = new Map([...approved, ...[...providers.values()].map(({ baseUrl }) => baseUrl)].map(url => [addressOf(url), url]))
  return { addresses: [...addresses.values()].toSorted(), isApproved: url => addresses.has(addressOf(url)) }
}

// A name of a provider stands for one address, because its credential is sent there and nowhere else.
export function parseModelCatalog(yaml: string): ModelCatalog {
  const config = parseModelConfig(yaml)
  const profiles = new Map<string, GenerationProfile>()
  const providers = new Map<string, ModelProvider>()
  const unusable: ModelCatalog["unusable"] = []

  function register(profile: GenerationProfile | RemoteEmbeddingProfile): string | null {
    const { provider: name, adapter, keyEnv, baseUrl = DEEPSEEK_URL } = profile
    const known = providers.get(name)
    if (!known) providers.set(name, { name, adapter, baseUrl, variables: [keyEnv] })
    else if (known.adapter !== adapter || addressOf(known.baseUrl) !== addressOf(baseUrl)) return `profile "${profile.name}": its provider "${name}" already stands for another endpoint. Give it a name of its own`
    else if (!known.variables.includes(keyEnv)) known.variables.push(keyEnv)
    return null
  }

  const selected = [config.generation, ...Object.values(config.roles), ...(config.embedding.adapter === Adapter.OpenAICompatible ? [config.embedding] : [])]
  for (const profile of selected) {
    const problem = register(profile)
    if (problem) throw new ConfigurationError(`Invalid model configuration: ${problem}`)
    if (profile !== config.embedding) profiles.set(profile.name, profile as GenerationProfile)
  }
  for (const [name, value] of Object.entries(readSelection(yaml).profiles)) {
    if (profiles.has(name) || name === config.embedding.name || EmbeddingProfile.safeParse(value).success) continue
    const parsed = GenerationProfile.safeParse(value)
    const problem = parsed.success ? register({ ...parsed.data, name }) : problemsOf(parsed.error)
    if (problem) unusable.push({ name, problem })
    else profiles.set(name, { ...parsed.data!, name })
  }
  return { config, profiles, providers, unusable }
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
  throw new ConfigurationError(`Invalid model configuration: ${subject}: ${problemsOf(parsed.error)}`)
}

const problemsOf = ({ issues }: z.ZodError) => issues.map(({ path, message }) => [path.join("."), message].filter(Boolean).join(" ")).join("; ")

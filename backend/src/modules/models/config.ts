import { z } from "zod"
import { RunKind, Text } from "@beliefloop/contracts"
import { ConfigurationError, EndpointUrl } from "../../shared/config"
import { LOCAL_MODELS, type LocalModelName } from "./local-models"
import { ModelLimits, type ProviderDefinition, officialAddresses, type ProviderDefinitions } from "./providers"

export const DEFAULT_MAX_REQUEST_BYTES = 256 * 1024
const DEFAULT_CONCURRENT_CALLS = 4

// Of an embedding. Those of generation are the providers that the composition root registers.
export const EmbeddingAdapter = { OpenAICompatible: "openai-compatible", Transformers: "transformers" } as const

const maxRequestBytes = z.int().positive().default(DEFAULT_MAX_REQUEST_BYTES)
const remote = {
  model: Text,
  keyEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/, "must be the name of an environment variable"),
  maxRequestBytes,
}
// `provider` tells endpoints apart that serve a model under the same name, in usage and in vector spaces.
const ProviderName = z.string().regex(/^[a-z][a-z0-9-]*$/, "must be a short lowercase name")

// models.yaml can say what a model can do. What it leaves out is taken from the definition of the provider.
const { tools, contextLength, maxOutputTokens, structuredOutput } = ModelLimits.shape
const limits = { tools: tools.default(null), contextLength: contextLength.default(null), maxOutputTokens: maxOutputTokens.default(null), structuredOutput: structuredOutput.default(null) }
const generationOf = ({ id, defaultName, defaultBaseUrl, needsKey }: ProviderDefinition) =>
  z.strictObject({
    ...remote,
    ...limits,
    // Null if the provider needs no key and models.yaml names none.
    keyEnv: needsKey ? remote.keyEnv : remote.keyEnv.nullable().default(null),
    adapter: z.literal(id),
    provider: defaultName === null ? ProviderName : ProviderName.default(defaultName),
    baseUrl: defaultBaseUrl === null ? EndpointUrl : EndpointUrl.default(defaultBaseUrl),
  })
type GenerationSchema = ReturnType<typeof generationOf>
const generationSchema = (definitions: ProviderDefinitions) => z.discriminatedUnion("adapter", [...definitions.values()].map(generationOf) as [GenerationSchema])
const EmbeddingProfile = z.discriminatedUnion("adapter", [
  z.strictObject({ ...remote, adapter: z.literal(EmbeddingAdapter.OpenAICompatible), provider: ProviderName, baseUrl: EndpointUrl, dimensions: z.int().positive() }),
  z.strictObject({
    adapter: z.literal(EmbeddingAdapter.Transformers),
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
export type GenerationProfile = Named<Omit<z.infer<GenerationSchema>, "keyEnv">> & { keyEnv: string | null }
export type EmbeddingProfile = Named<z.infer<typeof EmbeddingProfile>>
export type RemoteEmbeddingProfile = Extract<EmbeddingProfile, { adapter: typeof EmbeddingAdapter.OpenAICompatible }>
export type LocalEmbeddingProfile = Extract<EmbeddingProfile, { adapter: typeof EmbeddingAdapter.Transformers }>

export type ModelConfig = {
  generation: GenerationProfile
  embedding: EmbeddingProfile
  roles: Partial<Record<RunKind, GenerationProfile>>
  concurrentCalls: number
}

// What is known about the model of a profile: what `profile` says itself, then what the definition says about this model, then
// what holds for all models of the provider. The rest stays null, which keeps nobody from trying.
export function completed(profile: GenerationProfile, definitions: ProviderDefinitions): GenerationProfile {
  const { knownModels, capabilities } = definitions.get(profile.adapter)!
  const known = knownModels.find(({ id }) => id === profile.model)
  const limit = <K extends keyof ModelLimits>(name: K): ModelLimits[K] => (profile as ModelLimits)[name] ?? known?.[name] ?? (capabilities as Partial<ModelLimits>)[name] ?? null
  return { ...profile, tools: limit("tools"), contextLength: limit("contextLength"), maxOutputTokens: limit("maxOutputTokens"), structuredOutput: limit("structuredOutput") }
}

const readSelection = (yaml: string) => parse(Selection, "models", parseYaml(yaml))

// Validates the selected profiles only. Diagnostics name the setting and the rule it broke, never its value.
export function parseModelConfig(yaml: string, definitions: ProviderDefinitions): ModelConfig {
  const Generation = generationSchema(definitions)
  const selection = readSelection(yaml)
  const select = <T extends object>(schema: z.ZodType<T>, purpose: string, name: string): Named<T> => {
    if (!Object.hasOwn(selection.profiles, name)) {
      throw new ConfigurationError(`Invalid model configuration: ${purpose} selects the unknown profile "${name}"`)
    }
    return { ...parse(schema, `${purpose} profile "${name}"`, selection.profiles[name]), name }
  }
  const generationFor = (purpose: string, name: string) => completed(select(Generation, purpose, name), definitions)
  const roles = Object.entries(selection.roles).map(([role, name]) => [role, generationFor(role, name)])
  return {
    generation: generationFor("generation", selection.generation),
    embedding: select(EmbeddingProfile, "embedding", selection.embedding),
    roles: Object.fromEntries(roles),
    concurrentCalls: selection.concurrentCalls,
  }
}

// One endpoint with one credential.
export type ModelProvider = { name: string; label: string; adapter: string; baseUrl: string; needsKey: boolean; variables: string[] }

// Everything that models.yaml offers: what applies unless somebody changed it, and what an Admin can choose from.
export type ModelCatalog = {
  definitions: ProviderDefinitions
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
// The one addition is the address of a vendor itself, for a provider of that kind alone.
export type EndpointPolicy = { addresses: string[]; isApproved(url: string, adapter?: string): boolean }
export function createEndpointPolicy({ providers, definitions }: Pick<ModelCatalog, "providers" | "definitions">, approved: string[] = []): EndpointPolicy {
  // Shown as models.yaml spells them, so that a client finds the present address among them.
  const addresses = new Map([...approved, ...[...providers.values()].map(({ baseUrl }) => baseUrl)].map(url => [addressOf(url), url]))
  return { addresses: [...addresses.values()].toSorted(), isApproved: (url, adapter = "") => addresses.has(addressOf(url)) || isOfficial(url, definitions.get(adapter)) }
}

const isOfficial = (url: string, definition: ProviderDefinition | undefined) => definition !== undefined && officialAddresses(definition).some(address => addressOf(address) === addressOf(url))

// A name of a provider stands for one address, because its credential is sent there and nowhere else.
export function parseModelCatalog(yaml: string, definitions: ProviderDefinitions): ModelCatalog {
  const config = parseModelConfig(yaml, definitions)
  const Generation = generationSchema(definitions)
  const profiles = new Map<string, GenerationProfile>()
  const providers = new Map<string, ModelProvider>()
  const unusable: ModelCatalog["unusable"] = []

  function register(profile: GenerationProfile | RemoteEmbeddingProfile): string | null {
    const { provider: name, adapter, keyEnv, baseUrl } = profile
    const known = providers.get(name)
    if (!known) providers.set(name, { name, label: name, adapter, baseUrl, needsKey: definitions.get(adapter)?.needsKey ?? true, variables: keyEnv === null ? [] : [keyEnv] })
    else if (known.adapter !== adapter || addressOf(known.baseUrl) !== addressOf(baseUrl)) return `profile "${profile.name}": its provider "${name}" already stands for another endpoint. Give it a name of its own`
    else if (keyEnv !== null && !known.variables.includes(keyEnv)) known.variables.push(keyEnv)
    return null
  }

  const selected = [config.generation, ...Object.values(config.roles), ...(config.embedding.adapter === EmbeddingAdapter.OpenAICompatible ? [config.embedding] : [])]
  for (const profile of selected) {
    const problem = register(profile)
    if (problem) throw new ConfigurationError(`Invalid model configuration: ${problem}`)
    if (profile !== config.embedding) profiles.set(profile.name, profile as GenerationProfile)
  }
  for (const [name, value] of Object.entries(readSelection(yaml).profiles)) {
    if (profiles.has(name) || name === config.embedding.name || EmbeddingProfile.safeParse(value).success) continue
    const parsed = Generation.safeParse(value)
    const profile = parsed.data && completed({ ...parsed.data, name }, definitions)
    const problem = profile ? register(profile) : problemsOf(parsed.error!)
    if (problem) unusable.push({ name, problem })
    else profiles.set(name, profile!)
  }
  return { definitions, config, profiles, providers, unusable }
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

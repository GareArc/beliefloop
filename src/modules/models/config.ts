import { z } from "zod"
import { RunKind, Text } from "../../../contracts"
import { ConfigurationError, EndpointUrl } from "../../shared/config"
import { CliDriver, CliInstallation, REFUSED_DRIVERS } from "./cli"
import { LOCAL_MODELS, type LocalModelName } from "./local-models"

export const DEFAULT_MAX_REQUEST_BYTES = 256 * 1024
const DEFAULT_CONCURRENT_CALLS = 4

export const Adapter = {
  DeepSeek: "deepseek",
  OpenAICompatible: "openai-compatible",
  Transformers: "transformers",
  Cli: "cli",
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

// The profiles that send a request to an address, with a key.
const RemoteGenerationProfile = z.discriminatedUnion("adapter", [
  // Another name is only needed for a second address, such as that of a proxy.
  z.strictObject({ ...remote, adapter: z.literal(Adapter.DeepSeek), provider: ProviderName.default(Adapter.DeepSeek), baseUrl: EndpointUrl.optional(), tools }),
  z.strictObject({ ...openAICompatible, tools }),
])
// `installation` names an entry of `installations`, by default the one with the name of the driver.
const CliProfile = z.strictObject({ adapter: z.literal(Adapter.Cli), driver: z.enum(CliDriver), model: Text, installation: ProviderName.optional(), maxRequestBytes })
const GenerationProfile = z.discriminatedUnion("adapter", [...RemoteGenerationProfile.options, CliProfile])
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
  installations: z.record(ProviderName, CliInstallation).default({}),
  generation: Text,
  embedding: Text,
  roles: z.partialRecord(z.enum(RunKind), Text).default({}),
  concurrentCalls: z.int().positive().default(DEFAULT_CONCURRENT_CALLS),
})

type Named<T> = T & { name: string }
export type RemoteGenerationProfile = Named<z.infer<typeof RemoteGenerationProfile>>
// `provider` is the name of the installation, so usage tells two accounts apart. The tools of a request go into its text.
export type CliProfile = Named<Omit<z.infer<typeof CliProfile>, "installation"> & { provider: string; installation: CliInstallation; tools: true }>
export type GenerationProfile = RemoteGenerationProfile | CliProfile
export const isCli = (profile: { adapter: string }): profile is CliProfile => profile.adapter === Adapter.Cli
export type EmbeddingProfile = Named<z.infer<typeof EmbeddingProfile>>
export type RemoteEmbeddingProfile = Extract<EmbeddingProfile, { adapter: typeof Adapter.OpenAICompatible }>
export type LocalEmbeddingProfile = Extract<EmbeddingProfile, { adapter: typeof Adapter.Transformers }>

const problemIn = (subject: string, problem: string) => new ConfigurationError(`Invalid model configuration: ${subject}: ${problem}`)

// The profile with the installation that it names, or the rule that it breaks.
function resolve(name: string, profile: z.infer<typeof GenerationProfile>, { installations }: z.infer<typeof Selection>): GenerationProfile | string {
  if (profile.adapter !== Adapter.Cli) return { ...profile, name }
  const { driver, installation: provider = driver } = profile
  const refusal = REFUSED_DRIVERS[driver]
  if (refusal) return `the driver "${driver}" cannot be used. ${refusal}`
  const installation = Object.hasOwn(installations, provider) ? installations[provider]! : null
  if (!installation) return `installations has no "${provider}"`
  if (installation.driver !== driver) return `the installation "${provider}" is for the driver "${installation.driver}"`
  return { ...profile, name, provider, installation, tools: true }
}

export type ModelConfig = {
  generation: GenerationProfile
  embedding: EmbeddingProfile
  roles: Partial<Record<RunKind, GenerationProfile>>
  concurrentCalls: number
}

// Where the operator put the command-line tools, for the commands that sign them in.
export const parseInstallations = (yaml: string): Record<string, CliInstallation> => readSelection(yaml).installations

const readSelection = (yaml: string) => parse(Selection, "models", parseYaml(yaml))

// Validates the selected profiles only. Diagnostics name the setting and the rule it broke, never its value.
export function parseModelConfig(yaml: string): ModelConfig {
  const selection = readSelection(yaml)
  const read = <T extends object>(schema: z.ZodType<T>, purpose: string, name: string): Named<T> => {
    if (!Object.hasOwn(selection.profiles, name)) {
      throw new ConfigurationError(`Invalid model configuration: ${purpose} selects the unknown profile "${name}"`)
    }
    return { ...parse(schema, `${purpose} profile "${name}"`, selection.profiles[name]), name }
  }
  const select = (purpose: string, name: string): GenerationProfile => {
    const { name: _, ...profile } = read(GenerationProfile, purpose, name)
    const resolved = resolve(name, profile, selection)
    if (typeof resolved === "string") throw problemIn(`${purpose} profile "${name}"`, resolved)
    return resolved
  }
  const roles = Object.entries(selection.roles).map(([role, name]) => [role, select(role, name)])
  return {
    generation: select("generation", selection.generation),
    embedding: read(EmbeddingProfile, "embedding", selection.embedding),
    roles: Object.fromEntries(roles),
    concurrentCalls: selection.concurrentCalls,
  }
}

// Where the adapter sends a call if a profile names no address.
const DEEPSEEK_URL = "https://api.deepseek.com"

// One endpoint with one credential.
export type ModelProvider = { name: string; adapter: RemoteGenerationProfile["adapter"]; baseUrl: string; variables: string[] }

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
export type EndpointPolicy = { isApproved(url: string): boolean }
export function createEndpointPolicy({ providers }: Pick<ModelCatalog, "providers">, approved: string[] = []): EndpointPolicy {
  const addresses = new Set([...[...providers.values()].map(({ baseUrl }) => baseUrl), ...approved].map(addressOf))
  return { isApproved: url => addresses.has(addressOf(url)) }
}

// A name of a provider stands for one address, because its credential is sent there and nowhere else.
export function parseModelCatalog(yaml: string): ModelCatalog {
  const config = parseModelConfig(yaml)
  const profiles = new Map<string, GenerationProfile>()
  const providers = new Map<string, ModelProvider>()
  const unusable: ModelCatalog["unusable"] = []

  const installed = new Set<string>()
  const TAKEN = "is the name of an address and of an installation. Rename one of them"
  function register(profile: GenerationProfile | RemoteEmbeddingProfile): string | null {
    if (isCli(profile)) {
      if (providers.has(profile.provider)) return `profile "${profile.name}": "${profile.provider}" ${TAKEN}`
      installed.add(profile.provider)
      return null
    }
    const { provider: name, adapter, keyEnv, baseUrl = DEEPSEEK_URL } = profile
    if (installed.has(name)) return `profile "${profile.name}": "${name}" ${TAKEN}`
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
  const selection = readSelection(yaml)
  for (const [name, value] of Object.entries(selection.profiles)) {
    if (profiles.has(name) || name === config.embedding.name || EmbeddingProfile.safeParse(value).success) continue
    const parsed = GenerationProfile.safeParse(value)
    const profile = parsed.success ? resolve(name, parsed.data, selection) : problemsOf(parsed.error)
    const problem = typeof profile === "string" ? profile : register(profile)
    if (problem) unusable.push({ name, problem })
    else profiles.set(name, profile as GenerationProfile)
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
  throw problemIn(subject, problemsOf(parsed.error))
}

const problemsOf = ({ issues }: z.ZodError) => issues.map(({ path, message }) => [path.join("."), message].filter(Boolean).join(" ")).join("; ")

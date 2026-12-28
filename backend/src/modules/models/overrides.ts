import { z } from "zod"
import { ActorKind, RunKind, Text } from "@beliefloop/contracts"
import { EndpointUrl } from "../../shared/config"
import { completed, DEFAULT_MAX_REQUEST_BYTES, type GenerationProfile, type ModelCatalog, type ModelProvider } from "./config"
import { ModelPrice, ModelPrices } from "./prices"
import { ModelLimits } from "./providers"

// The roles that call a model. The Distiller is deferred, and a person or an agent calls none.
export const MODEL_ROLES = [ActorKind.Provider, ActorKind.Investigator, ActorKind.Skeptic, ActorKind.Dream, RunKind.Assistant] as const
export type ModelRole = (typeof MODEL_ROLES)[number]
const isModelRole = (role: RunKind): role is ModelRole => (MODEL_ROLES as readonly RunKind[]).includes(role)

// What the provider said about the model when somebody chose it, with its price. It is kept, so that nothing has to be asked
// for a call or a restart. The price is null if no estimate could rely on it.
const Listed = z.strictObject({ ...ModelLimits.shape, price: ModelPrice.nullable(), at: z.iso.datetime() })
export type ListedModel = z.infer<typeof Listed>

const Changes = z.strictObject({
  // Only for a profile that models.yaml does not have.
  provider: Text.nullable(),
  model: Text.nullable(),
  maxRequestBytes: z.int().positive().nullable(),
  // What an Admin entered about the model. It comes before what the provider says.
  entered: ModelLimits.nullable().default(null),
  listed: Listed.nullable().default(null),
})
export type ProfileChanges = z.infer<typeof Changes>

// What differs from models.yaml. Null means that the built-in value applies, so a later version of models.yaml reaches
// whatever nobody changed.
export const ModelOverrides = z.strictObject({
  generation: Text.nullable(),
  roles: z.partialRecord(z.enum(MODEL_ROLES), Text),
  profiles: z.record(Text, Changes),
  providers: z.record(Text, z.strictObject({ baseUrl: EndpointUrl })),
  // Providers that an Admin added, by name.
  added: z.record(Text, z.strictObject({ adapter: Text, label: Text, baseUrl: EndpointUrl })).default({}),
  concurrentCalls: z.int().positive().nullable(),
  // models.yaml has no price, so none is known until somebody enters it.
  prices: ModelPrices,
})
export type ModelOverrides = z.infer<typeof ModelOverrides>
export const NO_OVERRIDES: ModelOverrides = { generation: null, roles: {}, profiles: {}, providers: {}, added: {}, concurrentCalls: null, prices: {} }

export type ProfileOrigin = "built_in" | "changed" | "added"
export type RoleSource = "assigned" | "built_in" | "default"
export type SelectedProfile = { profile: GenerationProfile; origin: ProfileOrigin; entered: ModelLimits | null; listed: ListedModel | null }
export type SelectedRole = { name: string; source: RoleSource; profile: GenerationProfile | null }
// The models as they apply: models.yaml with the overrides laid over it.
export type ModelSelection = {
  // The name of the default profile.
  generation: string
  profiles: ReadonlyMap<string, SelectedProfile>
  // Added profiles whose provider does not exist any more.
  orphans: { name: string; problem: string }[]
  providers: ReadonlyMap<string, ModelProvider>
  // `profile` is null if there is none with this name. Nothing takes its place, so that no role changes its model silently.
  roleOf(role: RunKind): SelectedRole
  concurrentCalls: number
}

// Of a model that an Admin chose at a provider that an Admin added, as long as nobody says how much it can write. Roles ask
// for as much as the largest models write, and a vendor refuses a request above what the model can.
const ASSUMED_OUTPUT_TOKENS = 32_768
// A dense text has at least so many bytes for each token.
export const BYTES_PER_TOKEN = 2
const LARGEST_DEFAULT_REQUEST = 1024 * 1024

export function selectModels({ config, definitions, profiles: builtIn, providers: known }: ModelCatalog, overrides: ModelOverrides): ModelSelection {
  const providers = new Map([...known].map(([name, provider]) => [name, { ...provider, baseUrl: overrides.providers[name]?.baseUrl ?? provider.baseUrl }]))
  for (const [name, provider] of Object.entries(overrides.added)) {
    const definition = definitions.get(provider.adapter)
    // models.yaml comes first if a later version has the same name.
    if (definition && !providers.has(name)) providers.set(name, { ...provider, name, needsKey: definition.needsKey, variables: [] })
  }
  const profiles = new Map<string, SelectedProfile>()
  const orphans: ModelSelection["orphans"] = []
  for (const [name, profile] of builtIn) {
    const { baseUrl } = providers.get(profile.provider)!
    profiles.set(name, { profile: { ...profile, baseUrl }, origin: "built_in", entered: null, listed: null })
  }
  for (const [name, changes] of Object.entries(overrides.profiles)) {
    const { provider: of, entered, listed } = changes
    const base = of === null ? builtIn.get(name) : [...builtIn.values()].find(({ provider }) => provider === of)
    const provider = providers.get(base?.provider ?? of ?? "")
    if (!provider) {
      orphans.push({ name, problem: of === null ? "models.yaml has no such profile any more" : `There is no provider "${of}" any more` })
      continue
    }
    const model = changes.model ?? base!.model
    const isSame = base?.model === model
    const limit = <K extends keyof ModelLimits>(key: K): ModelLimits[K] => entered?.[key] ?? listed?.[key] ?? null
    const { adapter, baseUrl } = provider
    const profile = completed(
      {
        name,
        provider: provider.name,
        adapter,
        baseUrl,
        model,
        keyEnv: base?.keyEnv ?? provider.variables[0] ?? null,
        maxRequestBytes: 0,
        // What models.yaml says about another model of this provider is no knowledge about this one, but a restriction stays.
        tools: limit("tools") ?? (isSame || base?.tools === false ? base!.tools : null),
        contextLength: limit("contextLength") ?? (isSame ? base!.contextLength : null),
        maxOutputTokens: limit("maxOutputTokens") ?? (isSame ? base!.maxOutputTokens : null),
        structuredOutput: limit("structuredOutput") ?? (isSame ? base!.structuredOutput : null),
      },
      definitions,
    )
    if (!known.has(provider.name)) profile.maxOutputTokens ??= ASSUMED_OUTPUT_TOKENS
    const { contextLength } = profile
    // As much as the context holds. An unknown one keeps the usual limit.
    const byContext = contextLength === null || known.has(provider.name) ? DEFAULT_MAX_REQUEST_BYTES : Math.min(contextLength * BYTES_PER_TOKEN, LARGEST_DEFAULT_REQUEST)
    profile.maxRequestBytes = changes.maxRequestBytes ?? (of === null ? base!.maxRequestBytes : byContext)
    profiles.set(name, { profile, origin: of === null ? "changed" : "added", entered, listed })
  }
  const generation = overrides.generation ?? config.generation.name
  return {
    generation,
    profiles,
    orphans,
    providers,
    concurrentCalls: overrides.concurrentCalls ?? config.concurrentCalls,
    roleOf(role) {
      const assigned = isModelRole(role) ? overrides.roles[role] : undefined
      const fixed = config.roles[role]?.name
      const name = assigned ?? fixed ?? generation
      const source = assigned !== undefined ? "assigned" : fixed !== undefined ? "built_in" : "default"
      return { name, source, profile: profiles.get(name)?.profile ?? null }
    },
  }
}

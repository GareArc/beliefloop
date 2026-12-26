import { z } from "zod"
import { ActorKind, Text } from "../../../contracts"
import { DEFAULT_MAX_REQUEST_BYTES, type GenerationProfile, type ModelCatalog, type ModelProvider } from "./config"

// The roles that call a model. The Distiller is deferred, and a person or an agent calls none.
export const MODEL_ROLES = [ActorKind.Provider, ActorKind.Investigator, ActorKind.Skeptic, ActorKind.Dream] as const
export type ModelRole = (typeof MODEL_ROLES)[number]
const isModelRole = (role: ActorKind): role is ModelRole => (MODEL_ROLES as readonly ActorKind[]).includes(role)

const isLocal = ({ hostname }: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(hostname)
// Stricter than models.yaml, which only the operator writes: a key never travels in the clear.
const Address = z.string().max(2_048).refine(text => {
  const url = URL.canParse(text) ? new URL(text) : null
  if (!url || url.username || url.password || url.search || url.hash) return false
  return url.protocol === "https:" || (url.protocol === "http:" && isLocal(url))
}, "must be an https URL without credentials, a query or a fragment. Only localhost may use http")
export const isAddress = (text: string) => Address.safeParse(text).success

const Changes = z.strictObject({
  // Only for a profile that models.yaml does not have.
  provider: Text.nullable(),
  model: Text.nullable(),
  maxRequestBytes: z.int().positive().nullable(),
})

// What differs from models.yaml. Null means that the built-in value applies, so a later version of models.yaml reaches
// whatever nobody changed.
export const ModelOverrides = z.strictObject({
  generation: Text.nullable(),
  roles: z.partialRecord(z.enum(MODEL_ROLES), Text),
  profiles: z.record(Text, Changes),
  providers: z.record(Text, z.strictObject({ baseUrl: Address })),
  concurrentCalls: z.int().positive().nullable(),
})
export type ModelOverrides = z.infer<typeof ModelOverrides>
export const NO_OVERRIDES: ModelOverrides = { generation: null, roles: {}, profiles: {}, providers: {}, concurrentCalls: null }

export type ProfileOrigin = "built_in" | "changed" | "added"
export type RoleSource = "assigned" | "built_in" | "default"
export type SelectedRole = { name: string; source: RoleSource; profile: GenerationProfile | null }
// The models as they apply: models.yaml with the overrides laid over it.
export type ModelSelection = {
  // The name of the default profile.
  generation: string
  profiles: ReadonlyMap<string, { profile: GenerationProfile; origin: ProfileOrigin }>
  // Added profiles whose provider models.yaml does not have any more.
  orphans: { name: string; problem: string }[]
  providers: ReadonlyMap<string, ModelProvider>
  // `profile` is null if there is none with this name. Nothing takes its place, so that no role changes its model silently.
  roleOf(role: ActorKind): SelectedRole
  concurrentCalls: number
}

export function selectModels({ config, profiles: builtIn, providers: known }: ModelCatalog, overrides: ModelOverrides): ModelSelection {
  const providers = new Map([...known].map(([name, provider]) => [name, { ...provider, baseUrl: overrides.providers[name]?.baseUrl ?? provider.baseUrl }]))
  const profiles = new Map<string, { profile: GenerationProfile; origin: ProfileOrigin }>()
  const orphans: ModelSelection["orphans"] = []
  for (const [name, profile] of builtIn) {
    const { baseUrl } = providers.get(profile.provider)!
    profiles.set(name, { profile: { ...profile, baseUrl }, origin: "built_in" })
  }
  for (const [name, { provider: of, model, maxRequestBytes }] of Object.entries(overrides.profiles)) {
    const base = of === null ? builtIn.get(name) : [...builtIn.values()].find(({ provider }) => provider === of)
    if (!base) {
      orphans.push({ name, problem: of === null ? "models.yaml has no such profile any more" : `models.yaml has no profile of the provider "${of}" any more` })
      continue
    }
    const limit = of === null ? base.maxRequestBytes : DEFAULT_MAX_REQUEST_BYTES
    const profile = { ...base, name, baseUrl: providers.get(base.provider)!.baseUrl, model: model ?? base.model, maxRequestBytes: maxRequestBytes ?? limit }
    profiles.set(name, { profile, origin: of === null ? "changed" : "added" })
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

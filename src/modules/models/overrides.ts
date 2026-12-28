import { z } from "zod"
import { ActorKind, RunKind, Text } from "../../../contracts"
import { EndpointUrl } from "../../shared/config"
import { DEFAULT_MAX_REQUEST_BYTES, type GenerationProfile, isCli, type ModelCatalog, type ModelProvider } from "./config"
import { ModelPrices } from "./prices"

// The roles that call a model. The Distiller is deferred, and a person or an agent calls none.
export const MODEL_ROLES = [ActorKind.Provider, ActorKind.Investigator, ActorKind.Skeptic, ActorKind.Dream, RunKind.Assistant] as const
export type ModelRole = (typeof MODEL_ROLES)[number]
const isModelRole = (role: RunKind): role is ModelRole => (MODEL_ROLES as readonly RunKind[]).includes(role)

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
  providers: z.record(Text, z.strictObject({ baseUrl: EndpointUrl })),
  concurrentCalls: z.int().positive().nullable(),
  // models.yaml has no price, so none is known until somebody enters it.
  prices: ModelPrices,
})
export type ModelOverrides = z.infer<typeof ModelOverrides>
export const NO_OVERRIDES: ModelOverrides = { generation: null, roles: {}, profiles: {}, providers: {}, concurrentCalls: null, prices: {} }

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
  roleOf(role: RunKind): SelectedRole
  concurrentCalls: number
}

export function selectModels({ config, profiles: builtIn, providers: known }: ModelCatalog, overrides: ModelOverrides): ModelSelection {
  const providers = new Map([...known].map(([name, provider]) => [name, { ...provider, baseUrl: overrides.providers[name]?.baseUrl ?? provider.baseUrl }]))
  const profiles = new Map<string, { profile: GenerationProfile; origin: ProfileOrigin }>()
  const orphans: ModelSelection["orphans"] = []
  for (const [name, profile] of builtIn) {
    if (isCli(profile)) {
      profiles.set(name, { profile, origin: "built_in" })
      continue
    }
    const { baseUrl } = providers.get(profile.provider)!
    profiles.set(name, { profile: { ...profile, baseUrl }, origin: "built_in" })
  }
  for (const [name, { provider: of, model, maxRequestBytes }] of Object.entries(overrides.profiles)) {
    const base = of === null ? builtIn.get(name) : [...builtIn.values()].find(profile => !isCli(profile) && profile.provider === of)
    if (base && isCli(base)) {
      // It was changed while it still named an address. That says nothing about a tool on this server.
      profiles.delete(name)
      orphans.push({ name, problem: "models.yaml now runs this profile with a command-line tool, which only the operator can change. Remove the earlier change" })
      continue
    }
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

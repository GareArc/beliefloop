import { RunKind, OperationError, OperationErrorCode, type Timestamp } from "@beliefloop/contracts"
import type { Log } from "../../shared/log"
import { ModelConfigurationError } from "../../shared/model-configuration"
import type { ExecutionConfiguration } from "../../shared/paid-work"
import type { CurrentSettings, SecretChange, SettingsActor, SettingsService } from "../settings"
import { addressOf, createEndpointPolicy, dimensionsOf, EMBEDDING_PROFILE, type EmbeddingProfile, type GenerationProfile, type ModelCatalog } from "./config"
import { type ListedModel, MODEL_ROLES, ModelOverrides, type ModelRole, type ModelSelection, NO_OVERRIDES, type ProfileChanges, selectModels } from "./overrides"
import type { ModelPrice, ModelPrices } from "./prices"
import { cannotServe, isTextModel, type ModelLimits, type ModelMetadata } from "./providers"

// Which model each role uses, and with which key. The defaults of this version apply, and the settings hold what an Admin
// changed. Nothing is cached, so the next call of every process uses the version that is committed.
//
// While no version is stored, the environment gives the keys, as it always did. The first start with an encryption key takes
// them over, and from then on the environment counts for nothing.

type Keyed = { name: string; provider: string; model: string; keyEnv: string | null }

export type ModelState = {
  current: CurrentSettings<ModelOverrides>
  selection: ModelSelection
  // The key of this profile, or null.
  keyOf(profile: Keyed): string | null
  // The key of a provider, or null. It leaves the server only on its way to that provider.
  credentialOf(provider: string): string | null
  // The price of a model by its recorded name: what an Admin entered, or else what its provider said when `profile` was made.
  // Null if neither did.
  priceOf(model: string, profile?: string): ModelPrice | null
  problemOf(role: ModelRole): ModelProblem | null
  embeddingProblem(): ModelProblem | null
}

// Why the calls of a role, or of the embedding if `role` is null, are refused before they are sent.
// - key_missing: `variable` names the environment variable, which counts only while nothing was stored. An added provider has none.
// - profile_missing: the role names a profile that this version does not have.
// - address_not_approved: the stored address of its provider is not approved any more, so nothing is sent there.
export type ModelProblem =
  | { role: ModelRole | null; code: "key_missing"; provider: string; variable: string | null }
  | { role: ModelRole | null; code: "address_not_approved" }
  | { role: ModelRole; code: "profile_missing" }

// What is wrong with the settings as they are, before any call. `version` and `changedAt` are about every change, also one of a
// price. Whoever stopped after a refusal asks `configurationOf` instead.
export type ModelReadiness = { version: number; changedAt: Timestamp | null; canStoreKeys: boolean; problems: ModelProblem[] }

type Credentials = Record<string, SecretChange | undefined>
// Merged into what applies: a part that is left out stays, and null brings the built-in value back.
export type ModelPatch = {
  generation?: string | null
  roles?: Partial<Record<ModelRole, string | null>>
  profiles?: Record<string, { provider?: string; model?: string | null; maxRequestBytes?: number | null; limits?: ModelLimits | null } | null>
  // `keepKey` confirms that the stored key may be sent to the new address. `adapter` adds a provider, and null removes one.
  providers?: Record<string, { adapter?: string; label?: string; baseUrl?: string | null; keepKey?: boolean } | null>
  // `dimensions` is only needed for a model that this version does not know.
  embedding?: { provider: string; model: string; dimensions?: number } | null
  concurrentCalls?: number | null
  credentials?: Credentials
}
type Change = { actor: SettingsActor; expectedVersion: number; validateOnly: boolean }

export type ModelSettingsPorts = {
  catalog: ModelCatalog
  settings: Pick<SettingsService, "define">
  environment: Record<string, string | undefined>
  // What the operator approves beside the built-in addresses.
  endpoints?: string[]
  // What the provider says about one of its models, or null. It runs no model and never rejects.
  describe(endpoint: { adapter: string; baseUrl: string; apiKey: string | null }, model: string): Promise<ModelMetadata | null>
  now(): Date
  // Whether the server has a key to seal secrets with. Without one nothing can be changed: a stored version would cut off
  // the keys of the environment, and nobody could store others.
  canStoreKeys: boolean
  log: Log
}

const AREA = "models"
const MAX_ADDED_PROFILES = 50
const MAX_PRICES = 200
const MAX_ADDED_PROVIDERS = 20
const ADDED_NAME = /^[a-z][a-z0-9-]{0,39}$/

const invalid = (message: string) => new OperationError(OperationErrorCode.InvalidInput, message)
// Names the variable only where it still counts and nobody can store a key.
export const keyMissing = ({ name, provider, model, keyEnv }: Keyed, isStored = false) =>
  new ModelConfigurationError(isStored || keyEnv === null ? `No key is stored for the provider "${provider}"` : `${keyEnv} is not set`, { profile: name, provider, model })
export const notApproved = (provider: string) =>
  `The address of "${provider}" is not approved for this deployment. Use an approved one, or ask the operator to add it to MODEL_ENDPOINT_ALLOWLIST`
const without = <T>(record: Record<string, T>, name: string) => Object.fromEntries(Object.entries(record).filter(([key]) => key !== name))

export function createModelSettings({ catalog, settings, environment, endpoints, describe, now, canStoreKeys, log }: ModelSettingsPorts) {
  const store = settings.define({ area: AREA, values: ModelOverrides, defaults: NO_OVERRIDES })
  const { definitions, profiles: builtIn, providers } = catalog
  const policy = createEndpointPolicy(catalog, endpoints)
  const inEnvironment = new Map([...providers.values()].flatMap(({ variables }) => variables).flatMap(name => {
    const value = environment[name]?.trim()
    return value ? [[name, value] as const] : []
  }))

  function stateOf(current: CurrentSettings<ModelOverrides>): ModelState {
    const selection = selectModels(catalog, current.values)
    const keyOf = ({ provider, keyEnv }: Keyed) => (current.version === 0 ? inEnvironment.get(keyEnv ?? "") : current.secrets[provider]) ?? null
    // Of a profile that exists. What runs on this server needs neither an address nor a key.
    function problemWith(role: ModelRole | null, profile: GenerationProfile | EmbeddingProfile): ModelProblem | null {
      const { provider, adapter, baseUrl, keyEnv: variable } = profile
      if (baseUrl === null) return null
      if (!policy.isApproved(baseUrl, adapter)) return { role, code: "address_not_approved" }
      return selection.providers.get(provider)!.needsKey && keyOf(profile) === null ? { role, code: "key_missing", provider, variable } : null
    }
    return {
      current,
      selection,
      keyOf,
      credentialOf(name) {
        if (current.version > 0) return current.secrets[name] ?? null
        return providers.get(name)?.variables.map(variable => inEnvironment.get(variable)).find(value => value !== undefined) ?? null
      },
      // By the model that answered. Another one than was asked for has no price that anybody entered, so none is guessed. The
      // provider's own price is for the model that was asked for, whatever name it answers with, and one of an Admin replaces it.
      priceOf(model, name = "") {
        const { prices } = current.values
        const entered = (each: string) => (Object.hasOwn(prices, each) ? prices[each]! : null)
        const { profile, listed } = selection.profiles.get(name) ?? {}
        return entered(model) ?? (profile && listed?.price ? (entered(`${profile.provider}/${profile.model}`) ?? listed.price) : null)
      },
      problemOf(role) {
        const { profile } = selection.roleOf(role)
        return profile ? problemWith(role, profile) : { role, code: "profile_missing" }
      },
      embeddingProblem: () => problemWith(null, selection.embedding.profile),
    }
  }
  const read = async () => stateOf(await store.current())

  function merged(values: ModelOverrides, patch: ModelPatch): ModelOverrides {
    const next = { ...values }
    // First, so that the same change can use a provider that it adds.
    for (const [name, change] of Object.entries(patch.providers ?? {})) Object.assign(next, change === null ? withoutProvider(next, name) : withProvider(next, name, change))
    if (patch.generation !== undefined) next.generation = patch.generation
    if (patch.concurrentCalls !== undefined) next.concurrentCalls = patch.concurrentCalls
    if (patch.embedding !== undefined) next.embedding = patch.embedding && embeddingFrom(next, patch.embedding)
    for (const [role, name] of Object.entries(patch.roles ?? {}) as [ModelRole, string | null | undefined][]) {
      if (name === undefined) continue
      next.roles = name === null ? without(next.roles as Record<string, string>, role) : { ...next.roles, [role]: name }
    }
    for (const [name, change] of Object.entries(patch.profiles ?? {})) {
      if (change === null) {
        next.profiles = without(next.profiles, name)
        continue
      }
      const before = Object.hasOwn(next.profiles, name) ? next.profiles[name]! : { provider: null, model: null, maxRequestBytes: null, entered: null, listed: null }
      const { provider = before.provider, model = before.model, maxRequestBytes = before.maxRequestBytes } = change
      // What was known and entered is about one model.
      const isSame = provider === before.provider && model === before.model
      const entered = change.limits === undefined ? (isSame ? before.entered : null) : change.limits && (Object.values(change.limits).some(value => value !== null) ? change.limits : null)
      const listed = isSame ? before.listed : null
      const isAdded = provider !== null
      if (isAdded && builtIn.has(name)) throw invalid(`The profile "${name}" is built in, so its provider cannot be changed. Add a profile with another name`)
      if (!isAdded && !builtIn.has(name)) throw invalid(`There is no profile "${name}". Name a provider and a model to add it`)
      if (isAdded && !ADDED_NAME.test(name)) throw invalid(`"${name}" cannot name a profile. Use lowercase letters, digits and hyphens, at most 40`)
      if (isAdded && model === null) throw invalid(`The profile "${name}" needs a model`)
      if (isAdded && !definitionIn(next, provider).generation) throw invalid(`The provider "${provider}" has no model that writes text`)
      next.profiles = without(next.profiles, name)
      if (isAdded || model !== null || maxRequestBytes !== null || entered !== null) next.profiles = { ...next.profiles, [name]: { provider, model, maxRequestBytes, entered, listed } }
    }
    const removed = Object.entries(patch.providers ?? {}).flatMap(([name, change]) => (change === null ? [name] : []))
    const orphan = Object.entries(next.profiles).find(([, { provider }]) => provider !== null && removed.includes(provider))
    if (orphan) throw invalid(`The profile "${orphan[0]}" still uses the provider "${orphan[1].provider}". Remove the profile with it, or first`)
    if (next.embedding && removed.includes(next.embedding.provider)) throw invalid(`The search still uses the provider "${next.embedding.provider}". Choose another embedding with it, or first`)
    return next
  }

  // The length of the vectors is stored with the choice, so what a later version knows does not change what the index holds.
  function embeddingFrom(values: ModelOverrides, { provider, model, dimensions }: NonNullable<ModelPatch["embedding"]>): ModelOverrides["embedding"] {
    const definition = definitionIn(values, provider)
    if (!definition.embedding) throw invalid(`The provider "${provider}" has no embedding model`)
    const known = dimensionsOf(definition, model)
    if (definition.isLocal && known === null) throw invalid(`This server cannot run the model "${model}"`)
    if (known === null && dimensions === undefined) throw invalid(`Nobody knows how many dimensions the vectors of "${model}" have. Enter the number that its documentation names`)
    if (known !== null && dimensions !== undefined && dimensions !== known) throw invalid(`The vectors of "${model}" have ${known} dimensions`)
    return { provider, model, dimensions: known ?? dimensions! }
  }

  type ProviderChange = NonNullable<NonNullable<ModelPatch["providers"]>[string]>
  function withProvider(values: ModelOverrides, name: string, { adapter, label, baseUrl }: ProviderChange): Partial<ModelOverrides> {
    if (providers.has(name)) {
      if (adapter !== undefined || label !== undefined) throw invalid(`The provider "${name}" is built in, so only its address and its key can be changed. Add one with another name`)
      if (baseUrl === undefined) return {}
      checkRemote(values, name)
      return { providers: baseUrl === null ? without(values.providers, name) : { ...values.providers, [name]: { baseUrl } } }
    }
    const before = Object.hasOwn(values.added, name) ? values.added[name]! : null
    if (!before && adapter === undefined) throw invalid(`There is no provider "${name}"`)
    // Whoever adds one must not replace the key and the address of another one by its name.
    if (before && adapter !== undefined) throw invalid(`There is a provider "${name}" already. Choose another name`)
    if (!before && !ADDED_NAME.test(name)) throw invalid(`"${name}" cannot name a provider. Use lowercase letters, digits and hyphens, at most 40`)
    const definition = definitions.get(before?.adapter ?? adapter!)
    if (!definition || definition.isLocal) throw invalid(`This version has no kind of provider "${before?.adapter ?? adapter}" to add`)
    const address = baseUrl ?? (baseUrl === null ? null : before?.baseUrl) ?? definition.defaultBaseUrl
    if (address === null) throw invalid(`The provider "${name}" needs an address`)
    return { added: { ...values.added, [name]: { adapter: definition.id, label: label ?? before?.label ?? definition.label, baseUrl: address } } }
  }

  // Its key and its prices go with it. A profile that still uses it would stop the roles that use that.
  function withoutProvider(values: ModelOverrides, name: string): Partial<ModelOverrides> {
    if (providers.has(name)) throw invalid(`The provider "${name}" is built in, so it cannot be removed. Clear its key to stop using it`)
    if (!Object.hasOwn(values.added, name)) throw invalid(`There is no provider "${name}"`)
    const prices = Object.fromEntries(Object.entries(values.prices).filter(([model]) => !model.startsWith(`${name}/`)))
    return { added: without(values.added, name), prices }
  }

  const exists = ({ added }: ModelOverrides, name: string) => providers.has(name) || Object.hasOwn(added, name)
  function definitionIn(values: ModelOverrides, name: string) {
    const definition = exists(values, name) ? definitions.get(providers.get(name)?.adapter ?? values.added[name]!.adapter) : undefined
    if (!definition) throw invalid(`There is no provider "${name}"`)
    return definition
  }
  function checkRemote(values: ModelOverrides, name: string): void {
    if (definitionIn(values, name).isLocal) throw invalid(`The models of "${name}" run on this server. They have no address, no key and no price`)
  }
  // An added provider that is gone leaves no key behind.
  const clearedKeys = (before: ModelOverrides, after: ModelOverrides): Credentials => Object.fromEntries(Object.keys(before.added).filter(name => !exists(after, name)).map(name => [name, { action: "clear" as const }]))

  // An Admin chooses among the approved addresses. A key was given for one of them. Nobody can make this server send it to another one by changing the address alone.
  function checkAddresses(before: ModelState, after: ModelState, credentials: Credentials, isConfirmed: (provider: string) => boolean): void {
    for (const [name, { adapter, baseUrl }] of after.selection.providers) {
      const known = before.selection.providers.get(name)
      if (baseUrl === null || (known?.baseUrl && addressOf(baseUrl) === addressOf(known.baseUrl))) continue
      if (!policy.isApproved(baseUrl, adapter)) throw invalid(notApproved(name))
      if (before.current.stored[name] && !credentials[name] && !isConfirmed(name)) {
        throw invalid(`The address of "${name}" changes. Send its key with the same change, or confirm that the stored key goes there`)
      }
    }
  }

  // A model that is known to lack what a role needs cannot be given to it. Whoever had it already is not kept from other
  // changes, and what nobody knows is told and not refused.
  function checkCapabilities(before: ModelState, after: ModelState): void {
    for (const role of MODEL_ROLES) {
      const [{ profile: old }, { name, profile }] = [before.selection.roleOf(role), after.selection.roleOf(role)]
      if (!profile || !cannotServe(role, profile)) continue
      if (old && cannotServe(role, old) && old.model === profile.model && old.provider === profile.provider) continue
      const lacks = profile.tools === false ? "use tools" : "answer in JSON"
      throw invalid(`The model "${profile.model}" of the profile "${name}" cannot ${lacks}, and the role ${role} needs that. Choose another model for it`)
    }
  }

  function checkSelection({ current: { values }, selection }: ModelState): void {
    if (!selection.profiles.has(selection.generation)) throw invalid(`There is no profile "${selection.generation}" for the default`)
    for (const role of MODEL_ROLES) {
      const { name, profile } = selection.roleOf(role)
      if (!profile) throw invalid(`There is no profile "${name}" for the role ${role}`)
    }
    const added = Object.values(values.profiles).filter(({ provider }) => provider !== null).length
    if (added > MAX_ADDED_PROFILES) throw invalid(`At most ${MAX_ADDED_PROFILES} profiles can be added`)
    if (Object.keys(values.added).length > MAX_ADDED_PROVIDERS) throw invalid(`At most ${MAX_ADDED_PROVIDERS} providers can be added`)
  }

  // Null if another version stands there meanwhile. A change that breaks a rule changes nothing.
  async function change(
    { actor, expectedVersion, validateOnly }: Change,
    next: { values?: ModelOverrides; secrets?: Credentials; action?: "reset" },
    before: ModelState,
    check: (after: ModelState) => void,
  ): Promise<ModelState | null> {
    // The rules were checked against `before`, so the change has to follow on it.
    const input = { actor, expectedVersion, ...next }
    if (before.current.version !== expectedVersion) {
      // The settings record that it came too late, and store nothing of it.
      if (!validateOnly && expectedVersion < before.current.version) await store.change(input)
      return null
    }
    if (!validateOnly) {
      const stored = await store.change(input, after => check(stateOf(after)))
      return stored && stateOf(stored)
    }
    const prepared = stateOf((await store.prepare(input)).next)
    check(prepared)
    return prepared
  }

  // Asks the providers about the models that the change names. What they do not say in time stays unknown, and the change goes on.
  async function described(state: ModelState, patch: ModelPatch, credentials: Credentials): Promise<ModelOverrides> {
    const profiles: Record<string, ProfileChanges> = { ...state.current.values.profiles }
    await Promise.all(
      Object.entries(patch.profiles ?? {}).map(async ([name, change]) => {
        const stored = Object.hasOwn(profiles, name) ? profiles[name] : undefined
        const selected = state.selection.profiles.get(name)
        if (!change?.model || !stored || !selected) return
        const { provider, adapter, baseUrl, model } = selected.profile
        const proposed = credentials[provider]
        const apiKey = proposed ? (proposed.action === "replace" ? proposed.value : null) : state.keyOf(selected.profile)
        // The operator may have withdrawn an address since it was stored. Then no key goes there, and the role tells why.
        const found = policy.isApproved(baseUrl, adapter) ? await describe({ adapter, baseUrl, apiKey }, model) : null
        if (found && !isTextModel(found)) throw invalid(`The model "${model}" does not read and write text`)
        // A provider that is down, or does not list it any more, takes back nothing that was known about the same model.
        profiles[name] = { ...stored, listed: found ? listedFrom(found) : stored.listed }
      }),
    )
    return { ...state.current.values, profiles }
  }
  const listedFrom = ({ contextLength, maxOutputTokens, tools, structuredOutput, price, hasOtherPrices }: ModelMetadata): ListedModel => ({
    contextLength,
    maxOutputTokens,
    tools,
    structuredOutput,
    // An estimate from a price that does not always hold would look like knowledge.
    price: hasOtherPrices ? null : price,
    at: now().toISOString(),
  })

  async function open(): Promise<ModelState> {
    if (canStoreKeys) return read()
    throw new OperationError(OperationErrorCode.Misconfigured, "SETTINGS_ENCRYPTION_KEY is required to change the models")
  }

  return {
    catalog,
    policy,
    canStoreKeys,
    current: read,

    async update(request: Change, patch: ModelPatch): Promise<ModelState | null> {
      const before = await open()
      const { credentials = {} } = patch
      const isStale = before.current.version !== request.expectedVersion
      const check = (after: ModelState) => {
        checkSelection(after)
        checkAddresses(before, after, credentials, name => patch.providers?.[name]?.keepKey === true)
        checkCapabilities(before, after)
      }
      let values = before.current.values
      try {
        values = merged(values, patch)
        for (const name of Object.keys(credentials)) checkRemote(values, name)
        if (!isStale) {
          // Nothing is asked with a key before its address was approved.
          const next = stateOf({ ...before.current, values })
          checkSelection(next)
          checkAddresses(before, next, credentials, name => patch.providers?.[name]?.keepKey === true)
          values = await described(next, patch, credentials)
        }
      } catch (error) {
        // It may name what is gone meanwhile. Then the conflict is what the person has to know.
        if (!isStale) throw error
      }
      return change(request, { values, secrets: { ...credentials, ...clearedKeys(before.current.values, values) } }, before, check)
    },

    // Also while the rest of the settings is broken, so that a leaked key can be replaced at any time.
    async setCredential(request: Change, provider: string, credential: SecretChange): Promise<ModelState | null> {
      const before = await open()
      checkRemote(before.current.values, provider)
      return change(request, { secrets: { [provider]: credential } }, before, () => {})
    },

    // Null removes a price. What was called before keeps the estimate that was recorded with it.
    async setPrices(request: Change, patch: Record<string, ModelPrice | null>): Promise<ModelState | null> {
      const before = await open()
      let prices: ModelPrices = before.current.values.prices
      for (const [model, price] of Object.entries(patch)) {
        prices = without(prices, model)
        if (price === null) continue
        const [provider = "", ...name] = model.split("/")
        if (name.join("/").trim() === "") throw invalid(`"${model}" does not name a model. Write <provider>/<model>`)
        checkRemote(before.current.values, provider)
        prices = { ...prices, [model]: price }
      }
      if (Object.keys(prices).length > MAX_PRICES) throw invalid(`At most ${MAX_PRICES} models can have a price`)
      return change(request, { values: { ...before.current.values, prices } }, before, () => {})
    },

    // `keepKeys` confirms that a stored key may be sent to the built-in address again. The prices stay, because the
    // defaults have none to bring back. Added providers go with their keys and prices.
    async reset(request: Change, { keepKeys }: { keepKeys: boolean }): Promise<ModelState | null> {
      const before = await open()
      const { values } = before.current
      const prices = Object.fromEntries(Object.entries(values.prices).filter(([model]) => providers.has(model.split("/")[0]!)))
      const next = { ...NO_OVERRIDES, prices }
      return change(request, { values: next, secrets: clearedKeys(values, next), action: "reset" }, before, after => checkAddresses(before, after, {}, () => keepKeys))
    },

    async readiness(): Promise<ModelReadiness> {
      const state = await read()
      const problems = [...MODEL_ROLES.map(state.problemOf), state.embeddingProblem()].filter(problem => problem !== null)
      return { version: state.current.version, changedAt: state.current.updatedAt, canStoreKeys, problems }
    },

    // What a refusal of the role's calls can come from: the model and the address of its profile, with what the profile allows,
    // and the key of the provider. So a change of a price, of the calls at once, or of a role, profile or provider that this role
    // does not use is none for it. Neither is one of the embedding, whose refusal degrades a search and stops no work.
    async configurationOf(role: ModelRole): Promise<ExecutionConfiguration> {
      const { current, selection } = await read()
      const { profile } = selection.roleOf(role)
      // A key that is stored again counts as another one, because the account behind it may have credit by then. Those of the
      // environment stay as they are while the process runs.
      const key = profile && (current.sealed[profile.provider] ?? null)
      return { version: current.version, effective: JSON.stringify([profile && { ...profile, name: null }, key]) }
    },

    // What the next call of the role uses: the provider, the model and the key. Rejects with what is missing.
    async resolve(role: RunKind): Promise<{ profile: GenerationProfile; apiKey: string | null; concurrentCalls: number; priceOf(model: string): ModelPrice | null }> {
      const { current, selection, keyOf, priceOf } = await read()
      const { name, profile } = selection.roleOf(role)
      if (!profile) throw new ModelConfigurationError(`The role ${role} names the profile "${name}", and there is none`, { profile: name, provider: "none", model: "none" })
      // Also a stored address: the approval may have ended since.
      const { provider, model } = profile
      const { needsKey } = selection.providers.get(provider)!
      if (!policy.isApproved(profile.baseUrl, profile.adapter)) throw new ModelConfigurationError(notApproved(provider), { profile: name, provider, model })
      const apiKey = keyOf(profile)
      if (apiKey === null && needsKey) throw keyMissing(profile, canStoreKeys || current.version > 0)
      return { profile, apiKey, concurrentCalls: selection.concurrentCalls, priceOf: recorded => priceOf(recorded, name) }
    },

    // The model behind the search. The next search and the next indexing use it.
    embedding: async (): Promise<EmbeddingProfile> => (await read()).selection.embedding.profile,
    // The same model at every provider that could serve it now. An index that was built with an earlier choice needs its own model
    // until another one is there.
    async embeddingsLike(model: string, dimensions: number): Promise<EmbeddingProfile[]> {
      const { providers, embeddingAt } = (await read()).selection
      return [...providers.keys()].map(name => embeddingAt(name, model, dimensions)).filter(profile => profile !== null)
    },
    // The key for one call of `profile`. Its provider may have changed since. Then nothing is sent, because the vectors of another
    // address only look comparable.
    async embeddingBinding(profile: EmbeddingProfile): Promise<{ apiKey: string | null; concurrentCalls: number; priceOf(model: string): ModelPrice | null }> {
      const { current, selection, keyOf, priceOf } = await read()
      const { provider, model, baseUrl, adapter } = profile
      const about = { profile: EMBEDDING_PROFILE, provider, model }
      const present = selection.providers.get(provider)
      if (!present || present.adapter !== adapter || present.baseUrl !== baseUrl) throw new ModelConfigurationError(`The provider "${provider}" was changed`, about)
      if (baseUrl !== null && !policy.isApproved(baseUrl, adapter)) throw new ModelConfigurationError(notApproved(provider), about)
      const apiKey = keyOf(profile)
      if (apiKey === null && present.needsKey) throw keyMissing(profile, canStoreKeys || current.version > 0)
      return { apiKey, concurrentCalls: selection.concurrentCalls, priceOf: recorded => priceOf(recorded) }
    },

    // Once for each start. Logs the names of variables that have a value and no effect.
    async importEnvironment(): Promise<void> {
      const secrets: Record<string, string> = {}
      for (const { name, variables } of providers.values()) {
        const variable = variables.find(variable => inEnvironment.has(variable))
        if (variable) secrets[name] = inEnvironment.get(variable)!
      }
      const outcome = await store.importOnce(() => (Object.keys(secrets).length > 0 ? { values: NO_OVERRIDES, secrets } : null))
      const taken = outcome === "imported" ? Object.values(secrets) : outcome === "present" ? [] : null
      const ignored = taken && [...inEnvironment].filter(([, value]) => !taken.includes(value)).map(([variable]) => variable)
      if (ignored?.length) log("environment_ignored", { area: AREA, variables: ignored, note: "The settings hold these keys. Change them there" })
    },
  }
}
export type ModelSettings = ReturnType<typeof createModelSettings>

import { ApiError, ApiErrorCode, type Handlers, type MODEL_OPERATIONS, type ModelLimits, type ModelPrice, type ModelPrices, ModelRole, type ModelSettings } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"

// The model settings of the fixture server. What an Admin writes is visible afterwards, a stale version conflicts, and the
// invented keys only count as set or not. The word `refuse` in a key makes a provider refuse it. The rules are simpler than
// those of the real server, and no provider is asked.

type Row = ModelSettings["profiles"][number]
type State = Pick<ModelSettings, "version" | "origin" | "updatedAt" | "updatedBy"> & {
  generation: string
  assigned: Partial<Record<ModelRole, string>>
  profiles: Map<string, Pick<Row, "provider" | "model" | "maxRequestBytes" | "builtIn" | "limits" | "enteredLimits" | "listedAt">>
  addresses: Map<string, string>
  added: Map<string, { adapter: string; label: string }>
  keys: Map<string, string>
  embedding: { provider: string; model: string; dimensions: number } | null
  concurrentCalls: number
  prices: Map<string, ModelPrice>
}
type ModelHandlers = Handlers<typeof MODEL_OPERATIONS>

const example = EXAMPLES.getModelSettings.response
// This server itself has no address and no key, so nothing about it changes.
const REMOTE = example.providers.flatMap(provider => (provider.baseUrl === null ? [] : [{ ...provider, baseUrl: provider.baseUrl, builtInBaseUrl: provider.builtInBaseUrl! }]))
const LOCAL = example.providers.filter(({ baseUrl }) => baseUrl === null)
const DEFAULT_BYTES = 256 * 1024
// What the invented operator approved: the addresses of the example, and one more to try a change with.
const APPROVED = new Set([...REMOTE.map(({ builtInBaseUrl }) => builtInBaseUrl), "https://eu.models.example.com/v1"])
const invalid = (message: string) => new ApiError(ApiErrorCode.InvalidInput, message)

const kindOf = (adapter: string | undefined) => example.providerKinds.find(kind => kind.adapter === adapter)
const UNKNOWN: ModelLimits = { contextLength: null, maxOutputTokens: null, tools: null, structuredOutput: null }
const LISTED = EXAMPLES.listProviderModels.response.models

function checkAddress(provider: string, address: string, adapter?: string): void {
  if (!APPROVED.has(address) && !kindOf(adapter)?.baseUrls.includes(address)) throw invalid(`The address of "${provider}" is not approved for this deployment. Use an approved one, or ask the operator to add it to MODEL_ENDPOINT_ALLOWLIST`)
}

const limitsOf = ({ contextLength, maxOutputTokens, tools, structuredOutput }: ModelLimits): ModelLimits => ({ contextLength, maxOutputTokens, tools, structuredOutput })
const WITH_TOOLS: ReadonlySet<ModelRole> = new Set<ModelRole>(["investigator", "skeptic", "assistant"])
const noticesOf = (role: ModelRole, { limits: { tools, structuredOutput } }: { limits: ModelLimits }) => [...(tools === null && WITH_TOOLS.has(role) ? ["tools_unknown" as const] : []), ...(structuredOutput === null ? ["output_unknown" as const] : [])]

export function createFixtureModels(now: () => number): ModelHandlers {
  const { version, origin, updatedAt, updatedBy } = example
  // What this version assigns, which stays when an Admin ends an assignment.
  const fixed = new Map(example.roles.flatMap(({ role, profile, source }) => (source === "built_in" ? [[role, profile] as const] : [])))
  let state: State = {
    version,
    origin,
    updatedAt,
    updatedBy,
    generation: example.generation.profile,
    assigned: Object.fromEntries(example.roles.flatMap(({ role, profile, source }) => (source === "assigned" ? [[role, profile]] : []))),
    profiles: new Map(example.profiles.map(({ name, provider, model, maxRequestBytes, builtIn, limits, enteredLimits, listedAt }) => [name, { provider, model, maxRequestBytes, builtIn, limits, enteredLimits, listedAt }])),
    addresses: new Map(REMOTE.map(({ name, baseUrl }) => [name, baseUrl])),
    added: new Map(),
    keys: new Map(REMOTE.map(({ name }) => [name, "stored"])),
    embedding: null,
    concurrentCalls: example.concurrentCalls.value,
    prices: new Map(EXAMPLES.getModelPrices.response.prices.map(({ model, ...price }) => [model, price])),
  }

  // Nothing is indexed here, so another choice stays under way.
  function embeddingOf({ embedding, keys, added }: State): ModelSettings["embedding"] {
    if (!embedding) return example.embedding
    const { provider, model } = embedding
    const needsKey = !LOCAL.some(({ name }) => name === provider) && kindOf(added.get(provider)?.adapter)?.needsKey !== false
    return { ...example.embedding, ...embedding, source: "assigned", problem: needsKey && !keys.has(provider) ? "key_missing" : null, isIndexed: provider === example.embedding.provider && model === example.embedding.model }
  }

  function viewOf(of: State): ModelSettings {
    const { version, origin, updatedAt, updatedBy } = of
    const roles = Object.values(ModelRole).map(role => {
      const profile = of.assigned[role] ?? fixed.get(role) ?? of.generation
      const { provider, model } = of.profiles.get(profile)!
      return { role, profile, source: of.assigned[role] ? ("assigned" as const) : fixed.has(role) ? ("built_in" as const) : ("default" as const), provider, model, problem: of.keys.has(provider) ? null : ("key_missing" as const), notices: noticesOf(role, of.profiles.get(profile)!) }
    })
    return {
      ...example,
      version,
      origin,
      updatedAt,
      updatedBy,
      generation: { ...example.generation, profile: of.generation },
      roles,
      profiles: [...of.profiles].map(([name, profile]) => {
        const { builtIn, model, maxRequestBytes } = profile
        const isChanged = builtIn !== null && (builtIn.model !== model || builtIn.maxRequestBytes !== maxRequestBytes)
        return { name, ...profile, origin: builtIn === null ? "added" : isChanged ? "changed" : "built_in", usedBy: roles.filter(({ profile }) => profile === name).map(({ role }) => role) }
      }),
      providers: [...[
        ...REMOTE,
        ...[...of.added].map(([name, { adapter, label }]) => ({ name, label, adapter, origin: "added" as const, needsKey: kindOf(adapter)!.needsKey, builtInBaseUrl: of.addresses.get(name)!, canChangeBaseUrl: true, modelTypes: kindOf(adapter)!.modelTypes, embeddingModels: [] })),
      ].map(provider => ({ ...provider, baseUrl: of.addresses.get(provider.name)!, credential: { isSet: of.keys.has(provider.name), isReadable: true } })), ...LOCAL],
      embedding: embeddingOf(of),
      approvedBaseUrls: [...APPROVED].toSorted(),
      concurrentCalls: { ...example.concurrentCalls, value: of.concurrentCalls },
    }
  }

  function pricesOf({ version, origin, updatedAt, updatedBy, profiles, prices }: State): ModelPrices {
    const used = [...new Set([...profiles.values()].map(({ provider, model }) => `${provider}/${model}`))].sort()
    const known = [...prices].sort(([a], [b]) => (a < b ? -1 : 1)).map(([model, price]) => ({ model, ...price }))
    return { version, origin, updatedAt, updatedBy, canChange: true, prices: known, reported: [], unpriced: used.filter(model => !prices.has(model)) }
  }

  function write({ expectedVersion, validateOnly }: { expectedVersion: number; validateOnly: boolean }, viewerId: string, change: (next: State) => void): State {
    if (expectedVersion !== state.version) throw new ApiError(ApiErrorCode.Conflict, "Somebody changed the model settings meanwhile. Read them again")
    const next: State = { ...state, assigned: { ...state.assigned }, profiles: new Map(state.profiles), addresses: new Map(state.addresses), added: new Map(state.added), keys: new Map(state.keys), prices: new Map(state.prices) }
    change(next)
    for (const name of [next.generation, ...Object.values(next.assigned)]) if (!next.profiles.has(name)) throw invalid(`There is no profile "${name}"`)
    Object.assign(next, { version: state.version + 1, origin: "stored", updatedAt: new Date(now()).toISOString(), updatedBy: viewerId })
    if (!validateOnly) state = next
    return next
  }
  const change = (...args: Parameters<typeof write>) => viewOf(write(...args))
  const setKey = (next: State, provider: string, change: { action: "replace"; value: string } | { action: "clear" }) => (change.action === "clear" ? next.keys.delete(provider) : next.keys.set(provider, change.value))
  function checkProvider(name: string, code: ApiErrorCode = ApiErrorCode.InvalidInput, of = state): void {
    if (!of.addresses.has(name)) throw new ApiError(code, `There is no provider "${name}"`)
  }

  function addProvider(next: State, name: string, adapter: string, label?: string): void {
    const kind = kindOf(adapter)
    if (!kind) throw invalid(`This version has no kind of provider "${adapter}"`)
    if (example.providers.some(provider => provider.name === name)) throw invalid(`The provider "${name}" is built in, so only its address and its key can be changed. Add one with another name`)
    if (next.added.has(name) && next.added.get(name)!.adapter !== adapter) throw invalid(`The provider "${name}" already exists and is of another kind`)
    next.added.set(name, { adapter, label: label ?? kind.label })
    if (kind.defaultBaseUrl && !next.addresses.has(name)) next.addresses.set(name, kind.defaultBaseUrl)
  }

  function removeProvider(next: State, name: string): void {
    if (!next.added.has(name)) throw invalid(next.addresses.has(name) ? `The provider "${name}" is built in, so it cannot be removed. Clear its key to stop using it` : `There is no provider "${name}"`)
    next.added.delete(name)
    next.addresses.delete(name)
    next.keys.delete(name)
  }

  function changeProfile(next: State, name: string, change: { provider?: string; model?: string | null; maxRequestBytes?: number | null; limits?: ModelLimits | null } | null): void {
    const known = next.profiles.get(name)
    if (change === null) {
      if (known?.builtIn) next.profiles.set(name, { ...known, ...known.builtIn })
      else next.profiles.delete(name)
      return
    }
    if (known?.builtIn && change.provider) throw invalid(`The profile "${name}" is built in, so its provider cannot be changed`)
    const provider = change.provider ?? known?.provider
    const model = (change.model === null ? known?.builtIn?.model : change.model) ?? known?.model
    if (!provider || !model) throw invalid(`There is no profile "${name}". Name a provider and a model to add it`)
    checkProvider(provider, ApiErrorCode.InvalidInput, next)
    const isSame = known?.model === model && known.provider === provider
    const enteredLimits = change.limits === undefined ? (isSame ? known.enteredLimits : null) : change.limits
    const listed = LISTED.find(({ id }) => id === model)
    const base = isSame ? known.limits : listed ? limitsOf(listed) : UNKNOWN
    const limits = { ...base, ...Object.fromEntries(Object.entries(enteredLimits ?? {}).filter(([, value]) => value !== null)) }
    const listedAt = listed ? new Date(now()).toISOString() : (known?.listedAt ?? null)
    const maxRequestBytes = (change.maxRequestBytes === null ? known?.builtIn?.maxRequestBytes : (change.maxRequestBytes ?? known?.maxRequestBytes)) ?? DEFAULT_BYTES
    next.profiles.set(name, { provider, model, maxRequestBytes, limits, enteredLimits, listedAt, builtIn: known?.builtIn ?? null })
  }

  function embeddingFrom(next: State, { provider, model, dimensions }: NonNullable<Parameters<ModelHandlers["updateModelSettings"]>[0]["body"]["embedding"]>): State["embedding"] {
    const { modelTypes = [], embeddingModels = [] } = viewOf(next).providers.find(({ name }) => name === provider) ?? {}
    if (!modelTypes.includes("embedding")) throw invalid(`The provider "${provider}" has no embedding model`)
    const known = embeddingModels.find(known => known.model === model)?.dimensions ?? dimensions
    if (known === undefined) throw invalid(`Nobody knows how many dimensions the vectors of "${model}" have. Enter the number that its documentation names`)
    return { provider, model, dimensions: known }
  }

  return {
    getModelSettings: async () => viewOf(state),
    updateModelSettings: async ({ body, viewerId }) =>
      change(body, viewerId, next => {
        const { generation, roles = {}, profiles = {}, providers = {}, credentials = {}, embedding, concurrentCalls } = body
        for (const [name, change] of Object.entries(providers)) {
          if (change === null) removeProvider(next, name)
          else if (change.adapter !== undefined) addProvider(next, name, change.adapter, change.label)
          else checkProvider(name)
        }
        for (const [name, change] of Object.entries(profiles)) changeProfile(next, name, change)
        const orphan = [...next.profiles].find(([, { provider }]) => providers[provider] === null)
        if (orphan) throw invalid(`The profile "${orphan[0]}" still uses the provider "${orphan[1].provider}". Remove the profile with it, or first`)
        if (embedding !== undefined) next.embedding = embedding && embeddingFrom(next, embedding)
        if (next.embedding && providers[next.embedding.provider] === null) throw invalid(`The search still uses the provider "${next.embedding.provider}". Choose another embedding with it, or first`)
        if (generation !== undefined) next.generation = generation ?? example.generation.builtIn
        if (concurrentCalls !== undefined) next.concurrentCalls = concurrentCalls ?? example.concurrentCalls.builtIn
        for (const [role, name] of Object.entries(roles) as [ModelRole, string | null | undefined][]) {
          if (name) next.assigned[role] = name
          else if (name === null) delete next.assigned[role]
        }
        for (const [name, { baseUrl, keepKey }] of Object.entries(providers).flatMap(([name, change]) => (change === null ? [] : [[name, change] as const]))) {
          const address = baseUrl ?? (baseUrl === undefined ? next.addresses.get(name) : example.providers.find(provider => provider.name === name)?.builtInBaseUrl) ?? kindOf(next.added.get(name)?.adapter)?.defaultBaseUrl
          if (!address) throw invalid(`The provider "${name}" needs an address`)
          checkAddress(name, address, next.added.get(name)?.adapter)
          if (address !== next.addresses.get(name) && next.keys.has(name) && !credentials[name] && !keepKey) {
            throw invalid(`The address of "${name}" changes. Send its key with the same change, or confirm that the stored key goes there`)
          }
          next.addresses.set(name, address)
        }
        for (const [name, change] of Object.entries(credentials)) {
          checkProvider(name, ApiErrorCode.InvalidInput, next)
          setKey(next, name, change)
        }
      }),
    setModelCredential: async ({ params: { provider }, body, viewerId }) => {
      checkProvider(provider, ApiErrorCode.NotFound)
      return change(body, viewerId, next => setKey(next, provider, body.credential))
    },
    testModelProvider: async ({ params: { provider }, body }) => {
      checkProvider(provider, ApiErrorCode.NotFound)
      const baseUrl = body.baseUrl ?? state.addresses.get(provider)!
      checkAddress(provider, baseUrl, state.added.get(provider)?.adapter)
      const key = body.key ?? state.keys.get(provider)
      const outcome = key === undefined ? "key_missing" : key.includes("refuse") ? "refused" : "listed"
      return {
        provider,
        baseUrl,
        key: body.key !== undefined ? "proposed" : key === undefined ? "none" : "stored",
        outcome,
        isKeyValid: outcome === "listed" ? true : outcome === "refused" ? false : null,
        httpStatus: outcome === "listed" ? 200 : outcome === "refused" ? 401 : null,
        profiles: [...state.profiles].filter(([, profile]) => profile.provider === provider).map(([name, { model }]) => ({ name, model, isListed: outcome === "listed" ? name !== "second-opinion" : null })),
      }
    },
    listProviderModels: async ({ params: { provider } }) => {
      checkProvider(provider, ApiErrorCode.NotFound)
      const key = state.keys.get(provider)
      const outcome = key === undefined ? "key_missing" : key.includes("refuse") ? "refused" : "listed"
      const isListed = outcome === "listed"
      return { provider, outcome, isKeyValid: isListed ? true : outcome === "refused" ? false : null, readAt: key === undefined ? null : new Date(now()).toISOString(), isForAccount: isListed, models: isListed ? LISTED : [] }
    },
    resetModelSettings: async ({ body, viewerId }) =>
      change(body, viewerId, next => {
        const builtIn = new Map(REMOTE.map(({ name, builtInBaseUrl }) => [name, builtInBaseUrl]))
        if (!body.keepKeys && [...builtIn].some(([name, address]) => next.keys.has(name) && next.addresses.get(name) !== address)) throw invalid("The address of a provider changes. Confirm that the stored key goes there")
        next.assigned = {}
        next.generation = example.generation.builtIn
        next.profiles = new Map([...next.profiles].flatMap(([name, profile]) => (profile.builtIn ? [[name, { ...profile, ...profile.builtIn }] as const] : [])))
        next.addresses = builtIn
        for (const name of next.added.keys()) next.keys.delete(name)
        next.added = new Map()
        next.embedding = null
        next.concurrentCalls = example.concurrentCalls.builtIn
      }),
    getModelPrices: async () => pricesOf(state),
    updateModelPrices: async ({ body, viewerId }) =>
      pricesOf(
        write(body, viewerId, next => {
          for (const [model, price] of Object.entries(body.prices)) {
            const [provider = "", ...name] = model.split("/")
            if (price !== null && name.join("/").trim() === "") throw invalid(`"${model}" does not name a model. Write <provider>/<model>`)
            if (price !== null) checkProvider(provider)
            if (price === null) next.prices.delete(model)
            else next.prices.set(model, price)
          }
        }),
      ),
    getModelUsage: async ({ query }) => {
      const { from, to } = EXAMPLES.getModelUsage.response
      const period = { from: query.from ?? from, to: query.to ?? to }
      if (period.from > period.to) throw invalid("`from` is after `to`")
      return { ...EXAMPLES.getModelUsage.response, ...period, lines: EXAMPLES.getModelUsage.response.lines.filter(({ day }) => day >= period.from && day <= period.to) }
    },
  }
}

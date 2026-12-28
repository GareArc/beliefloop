import { ApiError, ApiErrorCode, type Handlers, type MODEL_OPERATIONS, type ModelPrice, type ModelPrices, ModelRole, type ModelSettings } from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"

// The model settings of the fixture server. What an Admin writes is visible afterwards, a stale version conflicts, and the
// invented keys only count as set or not. The word `refuse` in a key makes a provider refuse it. The rules are simpler than
// those of the real server, and no provider is asked.

type Row = ModelSettings["profiles"][number]
type State = Pick<ModelSettings, "version" | "origin" | "updatedAt" | "updatedBy"> & {
  generation: string
  assigned: Partial<Record<ModelRole, string>>
  profiles: Map<string, Pick<Row, "provider" | "model" | "maxRequestBytes" | "builtIn">>
  addresses: Map<string, string>
  keys: Map<string, string>
  concurrentCalls: number
  prices: Map<string, ModelPrice>
}
type ModelHandlers = Handlers<typeof MODEL_OPERATIONS>

const example = EXAMPLES.getModelSettings.response
const DEFAULT_BYTES = 256 * 1024
// What the invented operator approved: the addresses of the example, and one more to try a change with.
const APPROVED = new Set([...example.providers.map(({ builtInBaseUrl }) => builtInBaseUrl), "https://eu.models.example.com/v1"])
const invalid = (message: string) => new ApiError(ApiErrorCode.InvalidInput, message)

function checkAddress(provider: string, address: string): void {
  if (!APPROVED.has(address)) throw invalid(`The address of "${provider}" is not approved for this deployment. Use the one in models.yaml, or ask the operator to add it to MODEL_ENDPOINT_ALLOWLIST`)
}

export function createFixtureModels(now: () => number): ModelHandlers {
  const { version, origin, updatedAt, updatedBy } = example
  // What models.yaml assigns, which stays when an Admin ends an assignment.
  const fixed = new Map(example.roles.flatMap(({ role, profile, source }) => (source === "built_in" ? [[role, profile] as const] : [])))
  let state: State = {
    version,
    origin,
    updatedAt,
    updatedBy,
    generation: example.generation.profile,
    assigned: Object.fromEntries(example.roles.flatMap(({ role, profile, source }) => (source === "assigned" ? [[role, profile]] : []))),
    profiles: new Map(example.profiles.map(({ name, provider, model, maxRequestBytes, builtIn }) => [name, { provider, model, maxRequestBytes, builtIn }])),
    addresses: new Map(example.providers.map(({ name, baseUrl }) => [name, baseUrl])),
    keys: new Map(example.providers.map(({ name }) => [name, "stored"])),
    concurrentCalls: example.concurrentCalls.value,
    prices: new Map(EXAMPLES.getModelPrices.response.prices.map(({ model, ...price }) => [model, price])),
  }

  function viewOf(of: State): ModelSettings {
    const { version, origin, updatedAt, updatedBy } = of
    const roles = Object.values(ModelRole).map(role => {
      const profile = of.assigned[role] ?? fixed.get(role) ?? of.generation
      const { provider, model } = of.profiles.get(profile)!
      return { role, profile, source: of.assigned[role] ? ("assigned" as const) : fixed.has(role) ? ("built_in" as const) : ("default" as const), provider, model, problem: of.keys.has(provider) ? null : ("key_missing" as const) }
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
      providers: example.providers.map(provider => ({ ...provider, baseUrl: of.addresses.get(provider.name)!, credential: { isSet: of.keys.has(provider.name), isReadable: true } })),
      approvedBaseUrls: [...APPROVED].toSorted(),
      concurrentCalls: { ...example.concurrentCalls, value: of.concurrentCalls },
    }
  }

  function pricesOf({ version, origin, updatedAt, updatedBy, profiles, prices }: State): ModelPrices {
    const used = [...new Set([...profiles.values()].map(({ provider, model }) => `${provider}/${model}`))].sort()
    const known = [...prices].sort(([a], [b]) => (a < b ? -1 : 1)).map(([model, price]) => ({ model, ...price }))
    return { version, origin, updatedAt, updatedBy, canChange: true, prices: known, unpriced: used.filter(model => !prices.has(model)) }
  }

  function write({ expectedVersion, validateOnly }: { expectedVersion: number; validateOnly: boolean }, viewerId: string, change: (next: State) => void): State {
    if (expectedVersion !== state.version) throw new ApiError(ApiErrorCode.Conflict, "Somebody changed the model settings meanwhile. Read them again")
    const next: State = { ...state, assigned: { ...state.assigned }, profiles: new Map(state.profiles), addresses: new Map(state.addresses), keys: new Map(state.keys), prices: new Map(state.prices) }
    change(next)
    for (const name of [next.generation, ...Object.values(next.assigned)]) if (!next.profiles.has(name)) throw invalid(`There is no profile "${name}"`)
    Object.assign(next, { version: state.version + 1, origin: "stored", updatedAt: new Date(now()).toISOString(), updatedBy: viewerId })
    if (!validateOnly) state = next
    return next
  }
  const change = (...args: Parameters<typeof write>) => viewOf(write(...args))
  const setKey = (next: State, provider: string, change: { action: "replace"; value: string } | { action: "clear" }) => (change.action === "clear" ? next.keys.delete(provider) : next.keys.set(provider, change.value))
  function checkProvider(name: string, code: ApiErrorCode = ApiErrorCode.InvalidInput): void {
    if (!state.addresses.has(name)) throw new ApiError(code, `There is no provider "${name}"`)
  }

  function changeProfile(next: State, name: string, change: { provider?: string; model?: string | null; maxRequestBytes?: number | null } | null): void {
    const known = next.profiles.get(name)
    if (change === null) {
      if (known?.builtIn) next.profiles.set(name, { ...known, ...known.builtIn })
      else next.profiles.delete(name)
      return
    }
    if (known?.builtIn && change.provider) throw invalid(`models.yaml has the profile "${name}", so its provider cannot be changed`)
    const provider = change.provider ?? known?.provider
    const model = (change.model === null ? known?.builtIn?.model : change.model) ?? known?.model
    if (!provider || !model) throw invalid(`There is no profile "${name}". Name a provider and a model to add it`)
    checkProvider(provider)
    const maxRequestBytes = (change.maxRequestBytes === null ? known?.builtIn?.maxRequestBytes : (change.maxRequestBytes ?? known?.maxRequestBytes)) ?? DEFAULT_BYTES
    next.profiles.set(name, { provider, model, maxRequestBytes, builtIn: known?.builtIn ?? null })
  }

  return {
    getModelSettings: async () => viewOf(state),
    updateModelSettings: async ({ body, viewerId }) =>
      change(body, viewerId, next => {
        const { generation, roles = {}, profiles = {}, providers = {}, credentials = {}, concurrentCalls } = body
        for (const [name, change] of Object.entries(profiles)) changeProfile(next, name, change)
        if (generation !== undefined) next.generation = generation ?? example.generation.builtIn
        if (concurrentCalls !== undefined) next.concurrentCalls = concurrentCalls ?? example.concurrentCalls.builtIn
        for (const [role, name] of Object.entries(roles) as [ModelRole, string | null | undefined][]) {
          if (name) next.assigned[role] = name
          else if (name === null) delete next.assigned[role]
        }
        for (const [name, { baseUrl, keepKey }] of Object.entries(providers)) {
          checkProvider(name)
          const address = baseUrl ?? example.providers.find(provider => provider.name === name)!.builtInBaseUrl
          checkAddress(name, address)
          if (address !== next.addresses.get(name) && next.keys.has(name) && !credentials[name] && !keepKey) {
            throw invalid(`The address of "${name}" changes. Send its key with the same change, or confirm that the stored key goes there`)
          }
          next.addresses.set(name, address)
        }
        for (const [name, change] of Object.entries(credentials)) {
          checkProvider(name)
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
      checkAddress(provider, baseUrl)
      const key = body.key ?? state.keys.get(provider)
      const outcome = key === undefined ? "key_missing" : key.includes("refuse") ? "refused" : "listed"
      return {
        provider,
        baseUrl,
        key: body.key !== undefined ? "proposed" : key === undefined ? "none" : "stored",
        outcome,
        httpStatus: outcome === "listed" ? 200 : outcome === "refused" ? 401 : null,
        profiles: [...state.profiles].filter(([, profile]) => profile.provider === provider).map(([name, { model }]) => ({ name, model, isListed: outcome === "listed" ? name !== "second-opinion" : null })),
      }
    },
    resetModelSettings: async ({ body, viewerId }) =>
      change(body, viewerId, next => {
        const builtIn = new Map(example.providers.map(({ name, builtInBaseUrl }) => [name, builtInBaseUrl]))
        if (!body.keepKeys && [...builtIn].some(([name, address]) => next.keys.has(name) && next.addresses.get(name) !== address)) throw invalid("The address of a provider changes. Confirm that the stored key goes there")
        next.assigned = {}
        next.generation = example.generation.builtIn
        next.profiles = new Map([...next.profiles].flatMap(([name, profile]) => (profile.builtIn ? [[name, { ...profile, ...profile.builtIn }] as const] : [])))
        next.addresses = builtIn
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

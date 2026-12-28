import type { Id, ModelUsage, Timestamp } from "@beliefloop/contracts"
import { ApiError, ApiErrorCode, type Handlers, MAX_USAGE_DAYS, type MODEL_OPERATIONS, type ModelPrices as ModelPricesView, ModelNotice, type ModelPrice as ModelPriceView, type ModelProviderCheck, type ModelSettings as ModelSettingsView, type ModelUsageLine, type Principal, type ProviderModels, USAGE_EXCLUDES, WAITING_FOR_START } from "@beliefloop/contracts/http"
import { BYTES_PER_TOKEN, cannotServe, DEFAULT_MAX_REQUEST_BYTES, type EndpointCheck, type GenerationProfile, MODEL_ROLES, type ModelDirectory, type ModelLimits, type ModelMetadata, type ModelPrice, type ModelRole, type ModelSettings, type ModelState, needsTools, notApproved, officialAddresses, typesOf } from "../modules/models"
import { metaOf, secretOf } from "./settings"

// `known` is null if there were calls and none reported it. `unknownCalls` says how many did not, so a gap never looks like 0.
export type Measured = { known: number | null; unknownCalls: number }
// What a set of recorded calls adds up to. Whoever tells anything about usage takes these numbers from the same records.
export type MeasuredCalls = Record<"calls" | "failed" | "unfinished", number> & Record<keyof ModelUsage | "estimatedCostUsd" | "reportedCostUsd", Measured>
export type MeasuredLine = Pick<ModelUsageLine, "day" | "role" | "profile" | "model" | "purpose"> & MeasuredCalls
export interface ModelCallRecords {
  // Every call that started in this time, apart from those of private reviews. The end is not included.
  linesBetween(from: Date, end: Date): Promise<MeasuredLine[]>
}

export type ModelAdministrationPorts = {
  models: ModelSettings
  directory: ModelDirectory
  // Whether the search index was built with the chosen embedding. Null if nobody can tell now.
  isIndexed(): Promise<boolean | null>
  // The pause of paid calls.
  paidCalls: {
    pause(change: { by: Id; at: Timestamp; reason: string }): Promise<unknown>
  }
  records: ModelCallRecords
  // Says from the recorded name of a model whether somebody charges for it.
  isCharged(model: string): boolean
  now(): Date
}

const DAY_MS = 24 * 60 * 60_000
const DEFAULT_USAGE_DAYS = 7
const invalid = (message: string) => new ApiError(ApiErrorCode.InvalidInput, message)

function settled(state: ModelState | null): ModelState {
  if (state) return state
  throw new ApiError(ApiErrorCode.Conflict, "Somebody changed the model settings meanwhile. Read them again")
}
const changeOf = ({ expectedVersion, validateOnly }: { expectedVersion: number; validateOnly: boolean }, { memberId }: Principal) => ({
  actor: { kind: "member" as const, memberId },
  expectedVersion,
  validateOnly,
})

const priceView = ({ input, cachedInput, output }: ModelPrice): ModelPriceView => ({ inputUsdPerMillion: input, cachedInputUsdPerMillion: cachedInput, outputUsdPerMillion: output })
const limitsOf = ({ contextLength, maxOutputTokens, tools, structuredOutput }: ModelLimits): ModelLimits => ({ contextLength, maxOutputTokens, tools, structuredOutput })
const listedModel = ({ price, ...model }: ModelMetadata): ProviderModels["models"][number] => ({ ...model, price: price && priceView(price), unsuitableFor: MODEL_ROLES.filter(role => cannotServe(role, model)) })
const KEY_MISSING = { outcome: "key_missing", httpStatus: null, isKeyValid: null, models: null, at: null } as const
type Answer = EndpointCheck | typeof KEY_MISSING

// The models as an Admin manages them: which one each role uses, their keys, and what they used. What is valid is decided by
// the models module.
export function createModelHandlers({ models, directory, isIndexed, paidCalls, records, isCharged, now }: ModelAdministrationPorts): Handlers<typeof MODEL_OPERATIONS> {
  const { config, definitions, profiles: builtIn, providers: builtInProviders } = models.catalog

  async function view(state: ModelState): Promise<ModelSettingsView> {
    const { current, selection } = state
    const { profile: embedding } = selection.embedding
    const roles = MODEL_ROLES.map(role => {
      const { name, source, profile } = selection.roleOf(role)
      return { role, profile: name, source, provider: profile?.provider ?? null, model: profile?.model ?? null, problem: state.problemOf(role)?.code ?? null, notices: profile ? noticesOf(state, role, profile) : [] }
    })
    return {
      ...metaOf(current),
      canChange: models.canStoreKeys,
      generation: { profile: selection.generation, builtIn: config.generation.name },
      roles,
      profiles: [...selection.profiles.values()].map(({ profile: { name, provider, model, maxRequestBytes, ...known }, origin, entered, listed }) => {
        const limits = limitsOf(known)
        const own = origin === "added" ? undefined : builtIn.get(name)
        return { name, origin, provider, model, maxRequestBytes, limits, enteredLimits: entered, listedAt: listed?.at ?? null, builtIn: own ? { model: own.model, maxRequestBytes: own.maxRequestBytes } : null, usedBy: roles.filter(({ profile }) => profile === name).map(({ role }) => role) }
      }),
      unusableProfiles: selection.orphans,
      providers: [...selection.providers.values()].map(({ name, label, adapter, baseUrl, needsKey }) => ({
        name,
        label,
        origin: builtInProviders.has(name) ? "built_in" : "added",
        adapter,
        baseUrl,
        builtInBaseUrl: builtInProviders.get(name)?.baseUrl ?? baseUrl,
        needsKey,
        canChangeBaseUrl: baseUrl !== null,
        modelTypes: typesOf(definitions.get(adapter)!),
        embeddingModels: definitions.get(adapter)!.embedding?.knownModels.map(({ id: model, dimensions }) => ({ model, dimensions })) ?? [],
        credential: secretOf(current, name),
      })),
      providerKinds: [...definitions.values()].filter(({ isLocal }) => !isLocal).map(definition => {
        const { id: adapter, label, defaultName, defaultBaseUrl, needsKey, generation, models: list } = definition
        return { adapter, label, defaultName, defaultBaseUrl, baseUrls: officialAddresses(definition), needsKey, listsModels: list !== undefined, modelTypes: typesOf(definition), suggestedModels: generation?.knownModels.map(({ id }) => id) ?? [] }
      }),
      approvedBaseUrls: models.policy.addresses,
      embedding: {
        provider: embedding.provider,
        model: embedding.model,
        dimensions: embedding.dimensions,
        source: selection.embedding.source,
        builtIn: { provider: config.embedding.provider, model: config.embedding.model },
        problem: state.embeddingProblem()?.code ?? null,
        isIndexed: await isIndexed(),
      },
      concurrentCalls: { value: selection.concurrentCalls, builtIn: config.concurrentCalls },
    }
  }

  function noticesOf(state: ModelState, role: ModelRole, profile: GenerationProfile): ModelNotice[] {
    const { provider, model, name, tools, structuredOutput, contextLength, maxRequestBytes } = profile
    const notices: ModelNotice[] = []
    if (needsTools(role) && tools === null) notices.push(ModelNotice.ToolsUnknown)
    if (structuredOutput === null) notices.push(ModelNotice.OutputUnknown)
    // Without a limit of its own such a profile takes only what fits, so a long source would be refused.
    if (contextLength !== null && contextLength * BYTES_PER_TOKEN < Math.max(maxRequestBytes, DEFAULT_MAX_REQUEST_BYTES)) notices.push(ModelNotice.SmallContext)
    if (state.priceOf(`${provider}/${model}`, name) === null) notices.push(ModelNotice.PriceUnknown)
    return notices
  }

  function pricesOf({ current, selection }: ModelState): ModelPricesView {
    const { prices } = current.values
    const reported = [...selection.profiles.values()].flatMap(({ profile, listed }) => (listed?.price ? [{ model: `${profile.provider}/${profile.model}`, ...priceView(listed.price), readAt: listed.at }] : []))
    const latest = [...Map.groupBy(reported, ({ model }) => model).values()].map(found => found.toSorted((one, other) => (one.readAt < other.readAt ? 1 : -1))[0]!)
    const known = new Set([...Object.keys(prices), ...latest.map(({ model }) => model)])
    const used = [...[...selection.profiles.values()].map(({ profile }) => profile), ...(selection.embedding.profile.baseUrl === null ? [] : [selection.embedding.profile])]
    return {
      ...metaOf(current),
      canChange: models.canStoreKeys,
      prices: Object.keys(prices)
        .toSorted()
        .map(model => ({ model, ...priceView(prices[model]!) })),
      reported: latest.toSorted((one, other) => (one.model < other.model ? -1 : 1)),
      unpriced: [...new Set(used.map(({ provider, model }) => `${provider}/${model}`))].filter(model => !known.has(model)).toSorted(),
    }
  }

  function providerIn({ selection }: ModelState, name: string) {
    const provider = selection.providers.get(name)
    if (!provider) throw new ApiError(ApiErrorCode.NotFound, "There is no such provider")
    return provider
  }

  // Where a question goes, and with which key. Null if it needs a key and has none.
  function endpointOf(state: ModelState, name: string, proposed: { key?: string; baseUrl?: string } = {}) {
    const { adapter, needsKey, ...stored } = providerIn(state, name)
    const baseUrl = proposed.baseUrl ?? stored.baseUrl
    if (stored.baseUrl === null || baseUrl === null) throw invalid(`The models of "${name}" run on this server, so there is nothing to ask`)
    // Before anything is sent, and also for the stored address.
    if (!models.policy.isApproved(baseUrl, adapter)) throw invalid(notApproved(name))
    const apiKey = proposed.key ?? state.credentialOf(name)
    return { baseUrl, apiKey, endpoint: apiKey === null && needsKey ? null : { adapter, baseUrl, apiKey } }
  }

  const isUsable = (state: ModelState) => MODEL_ROLES.some(role => state.problemOf(role) === null)
  // A remote embedding costs money too, because it fills the index. Once a role works, paid work was agreed to, and it adds
  // nothing new.
  const isPaidSearch = (state: ModelState) => state.selection.embedding.profile.baseUrl !== null && state.embeddingProblem() === null
  const wouldStart = (before: ModelState, after: ModelState) => !isUsable(before) && (isUsable(after) || (!isPaidSearch(before) && isPaidSearch(after)))
  // A key and a model alone authorize no payment. Whoever sets up the first usable model may have imported much before, so its
  // work waits until an Admin starts it. The pause comes first, so no process can take up anything in between. Only an Admin
  // ends it, also if the change then fails: another change may rely on the same pause, or somebody may have asked for it.
  async function withoutStarting(change: (validateOnly: boolean) => Promise<ModelState | null>, { validateOnly }: { validateOnly: boolean }, { memberId: by }: Principal): Promise<ModelState | null> {
    if (!validateOnly) {
      const before = await models.current()
      if (!isUsable(before)) {
        const prepared = await change(true)
        if (prepared && wouldStart(before, prepared)) await paidCalls.pause({ by, at: now().toISOString(), reason: WAITING_FOR_START })
      }
    }
    return change(validateOnly)
  }

  return {
    getModelSettings: async () => view(await models.current()),

    async updateModelSettings({ body: { expectedVersion, validateOnly, ...patch }, principal }) {
      const change = (only: boolean) => models.update(changeOf({ expectedVersion, validateOnly: only }, principal), patch)
      return view(settled(await withoutStarting(change, { validateOnly }, principal)))
    },

    async setModelCredential({ params: { provider }, body, principal }) {
      providerIn(await models.current(), provider)
      const change = (validateOnly: boolean) => models.setCredential(changeOf({ ...body, validateOnly }, principal), provider, body.credential)
      return view(settled(await withoutStarting(change, body, principal)))
    },

    async resetModelSettings({ body, principal }) {
      const change = (validateOnly: boolean) => models.reset(changeOf({ ...body, validateOnly }, principal), body)
      return view(settled(await withoutStarting(change, body, principal)))
    },

    async testModelProvider({ params: { provider }, body }): Promise<ModelProviderCheck> {
      const state = await models.current()
      const { baseUrl, apiKey, endpoint } = endpointOf(state, provider, body)
      const key = body.key !== undefined ? "proposed" : apiKey === null ? "none" : "stored"
      const { outcome, httpStatus, isKeyValid, models: listed }: Answer = endpoint ? await directory.check(endpoint) : KEY_MISSING
      const names = listed && new Set(listed.map(({ id }) => id))
      const profiles = [...state.selection.profiles.values()].map(({ profile }) => profile).filter(profile => profile.provider === provider)
      return { provider, baseUrl, key, outcome, httpStatus, isKeyValid, profiles: profiles.map(({ name, model }) => ({ name, model, isListed: names && names.has(model) })) }
    },

    async listProviderModels({ params: { provider }, query }): Promise<ProviderModels> {
      const state = await models.current()
      const { endpoint } = endpointOf(state, provider)
      const definition = definitions.get(providerIn(state, provider).adapter)
      const { outcome, isKeyValid, models: listed, at }: Answer = endpoint ? await directory.list(endpoint, query.refresh) : KEY_MISSING
      const known = new Map(definition?.generation?.knownModels.map(model => [model.id, model]))
      // What the provider leaves open about a model is filled with what this version knows about it.
      const all = listed?.map(model => ({ ...model, ...Object.fromEntries(Object.entries(known.get(model.id) ?? {}).filter(([field]) => model[field as keyof ModelMetadata] === null)) }))
      return { provider, outcome, isKeyValid, readAt: at, isForAccount: listed !== null && definition?.models?.isForAccount === true, models: (all ?? [...known.values()]).map(listedModel) }
    },

    getModelPrices: async () => pricesOf(await models.current()),

    async updateModelPrices({ body, principal }) {
      const prices = Object.entries(body.prices).map(([model, price]) => [
        model,
        price && { input: price.inputUsdPerMillion, cachedInput: price.cachedInputUsdPerMillion, output: price.outputUsdPerMillion },
      ])
      return pricesOf(settled(await models.setPrices(changeOf(body, principal), Object.fromEntries(prices))))
    },

    async getModelUsage({ query }) {
      const to = query.to ?? dayOf(now())
      const from = query.from ?? dayOf(new Date(Date.parse(to) - (DEFAULT_USAGE_DAYS - 1) * DAY_MS))
      const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1
      if (days < 1) throw invalid("`from` is after `to`")
      if (days > MAX_USAGE_DAYS) throw invalid(`Ask for at most ${MAX_USAGE_DAYS} days`)
      const lines = await records.linesBetween(new Date(from), new Date(Date.parse(to) + DAY_MS))
      return { from, to, lines: lines.toSorted(byDayAndRole).map(line => toUsageLine(line, isCharged(line.model))), excludes: [...USAGE_EXCLUDES] }
    },
  }
}

const dayOf = (at: Date) => at.toISOString().slice(0, 10)

const keyOf = ({ role, profile, model, purpose }: MeasuredLine) => JSON.stringify([role, profile, model, purpose])
const byDayAndRole = (one: MeasuredLine, other: MeasuredLine) => (one.day === other.day ? (keyOf(one) < keyOf(other) ? -1 : 1) : one.day < other.day ? 1 : -1)

function toUsageLine({ estimatedCostUsd: cost, ...line }: MeasuredLine, isPaid: boolean): ModelUsageLine {
  const reported = ({ known, unknownCalls }: Measured) => ({ known: known ?? 0, unknownCalls })
  return {
    ...line,
    isPaid,
    inputTokens: reported(line.inputTokens),
    cachedInputTokens: reported(line.cachedInputTokens),
    outputTokens: reported(line.outputTokens),
    reasoningTokens: reported(line.reasoningTokens),
    totalTokens: reported(line.totalTokens),
    estimatedCostUsd: cost.known === null ? null : reported(cost),
    reportedCostUsd: line.reportedCostUsd.known === null ? null : reported(line.reportedCostUsd),
  }
}

import type { ModelUsage } from "@beliefloop/contracts"
import { ApiError, ApiErrorCode, type Handlers, MAX_USAGE_DAYS, type MODEL_OPERATIONS, type ModelPrices as ModelPricesView, type ModelProviderCheck, type ModelSettings as ModelSettingsView, type ModelUsageLine, type Principal, USAGE_EXCLUDES } from "@beliefloop/contracts/http"
import { type EndpointChecker, MODEL_ROLES, type ModelSettings, type ModelState, notApproved } from "../modules/models"
import { metaOf, secretOf } from "./settings"

// `known` is null if there were calls and none reported it. `unknownCalls` says how many did not, so a gap never looks like 0.
export type Measured = { known: number | null; unknownCalls: number }
// What a set of recorded calls adds up to. Whoever tells anything about usage takes these numbers from the same records.
export type MeasuredCalls = Record<"calls" | "failed" | "unfinished", number> & Record<keyof ModelUsage | "estimatedCostUsd", Measured>
export type MeasuredLine = Pick<ModelUsageLine, "day" | "role" | "profile" | "model" | "purpose"> & MeasuredCalls
export interface ModelCallRecords {
  // Every call that started in this time, apart from those of private reviews. The end is not included.
  linesBetween(from: Date, end: Date): Promise<MeasuredLine[]>
}

export type ModelAdministrationPorts = {
  models: ModelSettings
  checker: EndpointChecker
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

// The models as an Admin manages them: which one each role uses, their keys, and what they used. What is valid is decided by
// the models module.
export function createModelHandlers({ models, checker, records, isCharged, now }: ModelAdministrationPorts): Handlers<typeof MODEL_OPERATIONS> {
  const { config, profiles: builtIn, providers: builtInProviders, unusable } = models.catalog
  const { embedding } = config

  function view(state: ModelState): ModelSettingsView {
    const { current, selection } = state
    const roles = MODEL_ROLES.map(role => {
      const { name, source, profile } = selection.roleOf(role)
      return { role, profile: name, source, provider: profile?.provider ?? null, model: profile?.model ?? null, problem: state.problemOf(role)?.code ?? null }
    })
    return {
      ...metaOf(current),
      canChange: models.canStoreKeys,
      generation: { profile: selection.generation, builtIn: config.generation.name },
      roles,
      profiles: [...selection.profiles.values()].map(({ profile: { name, provider, model, maxRequestBytes }, origin }) => {
        const own = origin === "added" ? undefined : builtIn.get(name)
        return { name, origin, provider, model, maxRequestBytes, builtIn: own ? { model: own.model, maxRequestBytes: own.maxRequestBytes } : null, usedBy: roles.filter(({ profile }) => profile === name).map(({ role }) => role) }
      }),
      unusableProfiles: [...unusable, ...selection.orphans],
      providers: [...selection.providers.values()].map(({ name, adapter, baseUrl }) => ({
        name,
        adapter,
        baseUrl,
        builtInBaseUrl: builtInProviders.get(name)!.baseUrl,
        canChangeBaseUrl: !("provider" in embedding && embedding.provider === name),
        credential: secretOf(current, name),
      })),
      approvedBaseUrls: models.policy.addresses,
      embedding: {
        profile: embedding.name,
        provider: "provider" in embedding ? embedding.provider : null,
        model: embedding.model,
        problem: state.embeddingProblem()?.code ?? null,
      },
      concurrentCalls: { value: selection.concurrentCalls, builtIn: config.concurrentCalls },
    }
  }

  function pricesOf({ current, selection }: ModelState): ModelPricesView {
    const { prices } = current.values
    const used = [...[...selection.profiles.values()].map(({ profile }) => profile), ...("provider" in embedding ? [embedding] : [])]
    return {
      ...metaOf(current),
      canChange: models.canStoreKeys,
      prices: Object.keys(prices)
        .toSorted()
        .map(model => {
          const { input, cachedInput, output } = prices[model]!
          return { model, inputUsdPerMillion: input, cachedInputUsdPerMillion: cachedInput, outputUsdPerMillion: output }
        }),
      unpriced: [...new Set(used.map(({ provider, model }) => `${provider}/${model}`))].filter(model => !Object.hasOwn(prices, model)).toSorted(),
    }
  }

  function checkProvider(name: string): void {
    if (!builtInProviders.has(name)) throw new ApiError(ApiErrorCode.NotFound, "There is no such provider")
  }

  return {
    getModelSettings: async () => view(await models.current()),

    async updateModelSettings({ body: { expectedVersion, validateOnly, ...patch }, principal }) {
      return view(settled(await models.update(changeOf({ expectedVersion, validateOnly }, principal), patch)))
    },

    async setModelCredential({ params: { provider }, body, principal }) {
      checkProvider(provider)
      return view(settled(await models.setCredential(changeOf(body, principal), provider, body.credential)))
    },

    async resetModelSettings({ body, principal }) {
      return view(settled(await models.reset(changeOf(body, principal), body)))
    },

    async testModelProvider({ params: { provider }, body }): Promise<ModelProviderCheck> {
      checkProvider(provider)
      const state = await models.current()
      const profiles = [...state.selection.profiles.values()].map(({ profile }) => profile).filter(profile => profile.provider === provider)
      const baseUrl = body.baseUrl ?? state.selection.providers.get(provider)!.baseUrl
      // Before anything is sent, and also for the stored address.
      if (!models.policy.isApproved(baseUrl)) throw invalid(notApproved(provider))
      const stored = state.credentialOf(provider)
      const apiKey = body.key ?? stored
      const key = body.key !== undefined ? "proposed" : stored === null ? "none" : "stored"
      const { adapter } = builtInProviders.get(provider)!
      const { outcome, httpStatus, models: listed } = apiKey === null ? { outcome: "key_missing" as const, httpStatus: null, models: null } : await checker.check({ adapter, baseUrl, apiKey })
      const names = listed && new Set(listed.map(({ id }) => id))
      return { provider, baseUrl, key, outcome, httpStatus, profiles: profiles.map(({ name, model }) => ({ name, model, isListed: names && names.has(model) })) }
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
  }
}

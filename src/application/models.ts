import type { ActorKind, ModelAttempt, ModelCharge, Timestamp } from "../../contracts"
import { ApiError, ApiErrorCode, type Handlers, MAX_USAGE_DAYS, type MODEL_OPERATIONS, type ModelProviderCheck, type ModelSettings as ModelSettingsView, type ModelUsageLine, type Principal } from "../../contracts/http"
import { type EndpointChecker, isAddress, MODEL_ROLES, type ModelSettings, type ModelState } from "../modules/models"
import { count, countTokens } from "../modules/trace"
import { metaOf, secretOf } from "./settings"

// One request to a model, as it was recorded when it started and when it ended.
export type RecordedModelCall = {
  startedAt: Timestamp
  role: ActorKind | null
  asked: Pick<ModelAttempt, "model" | "profile" | "purpose">
  // Null if no end was recorded.
  end: { charge: ModelCharge; hasFailed: boolean } | null
}
export interface ModelCallRecords {
  // Every call that started in this time, apart from those of private reviews. The end is not included.
  startedBetween(from: Date, end: Date): Promise<RecordedModelCall[]>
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
      embedding: {
        profile: embedding.name,
        provider: "provider" in embedding ? embedding.provider : null,
        model: embedding.model,
        problem: state.embeddingProblem()?.code ?? null,
      },
      concurrentCalls: { value: selection.concurrentCalls, builtIn: config.concurrentCalls },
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
      if (body.baseUrl !== undefined && !isAddress(body.baseUrl)) throw invalid("The address must be an https URL without credentials, a query or a fragment. Only localhost may use http")
      const state = await models.current()
      const profiles = [...state.selection.profiles.values()].map(({ profile }) => profile).filter(profile => profile.provider === provider)
      const baseUrl = body.baseUrl ?? state.selection.providers.get(provider)!.baseUrl
      const stored = state.credentialOf(provider)
      const apiKey = body.key ?? stored
      const key = body.key !== undefined ? "proposed" : stored === null ? "none" : "stored"
      const { outcome, httpStatus, lists } = apiKey === null ? { outcome: "key_missing" as const, httpStatus: null, lists: () => null } : await checker.check({ baseUrl, apiKey })
      return { provider, baseUrl, key, outcome, httpStatus, profiles: profiles.map(({ name, model }) => ({ name, model, isListed: lists(model) })) }
    },

    async getModelUsage({ query }) {
      const to = query.to ?? dayOf(now())
      const from = query.from ?? dayOf(new Date(Date.parse(to) - (DEFAULT_USAGE_DAYS - 1) * DAY_MS))
      const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1
      if (days < 1) throw invalid("`from` is after `to`")
      if (days > MAX_USAGE_DAYS) throw invalid(`Ask for at most ${MAX_USAGE_DAYS} days`)
      const lines: ModelUsageLine[] = []
      // One day at a time, so that a long period does not hold everything in memory.
      for (let start = Date.parse(to); start >= Date.parse(from); start -= DAY_MS) {
        lines.push(...linesOf(await records.startedBetween(new Date(start), new Date(start + DAY_MS)), isCharged))
      }
      return { from, to, lines, excludes: ["private_reviews", "index_maintenance"] }
    },
  }
}

const dayOf = (at: Date) => at.toISOString().slice(0, 10)

function linesOf(calls: RecordedModelCall[], isCharged: (model: string) => boolean): ModelUsageLine[] {
  const groups = Map.groupBy(calls, ({ role, asked, end }) => JSON.stringify([role, asked.profile, end?.charge.model ?? asked.model, asked.purpose]))
  return [...groups].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, group]) => {
    const [{ startedAt, role, asked, end }] = group as [RecordedModelCall]
    const model = end?.charge.model ?? asked.model
    const estimated = count(group.map(({ end }) => end?.charge.estimatedCost))
    return {
      day: startedAt.slice(0, 10),
      role,
      profile: asked.profile,
      model,
      purpose: asked.purpose,
      calls: group.length,
      failed: group.filter(({ end }) => end?.hasFailed).length,
      unfinished: group.filter(({ end }) => !end).length,
      isPaid: isCharged(model),
      ...countTokens(group.map(({ end }) => end?.charge.usage)),
      estimatedCostUsd: estimated.unknownCalls === group.length ? null : estimated,
    }
  })
}

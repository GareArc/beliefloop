import type { Examples, NamedExamples } from "./examples"
import type { ListedModel, MODEL_OPERATIONS, ModelLimits, ModelPrices, ModelProviderKind, ModelSettings, ModelUsageLine } from "./models"

const at = (minute: number) => `2026-12-20T09:${String(minute).padStart(2, "0")}:00.000Z`
const DEEPSEEK = "https://api.deepseek.com"
const ACME = "https://models.example.com/v1"
const [SERVER, E5] = ["transformers.js", "Xenova/multilingual-e5-small"]
const isSet = { isSet: true, isReadable: true }
const MIB = 1024 * 1024
const FLASH: ModelLimits = { contextLength: 1_000_000, maxOutputTokens: 393_216, tools: true, structuredOutput: "json" }
const UNKNOWN: ModelLimits = { contextLength: null, maxOutputTokens: null, tools: null, structuredOutput: null }
const OPENROUTER = "https://openrouter.ai/api/v1"
const KINDS: ModelProviderKind[] = [
  { adapter: "deepseek", label: "DeepSeek", defaultName: "deepseek", defaultBaseUrl: DEEPSEEK, baseUrls: [DEEPSEEK], needsKey: true, listsModels: true, modelTypes: ["generation"], suggestedModels: ["deepseek-flash"] },
  { adapter: "openrouter", label: "OpenRouter", defaultName: "openrouter", defaultBaseUrl: OPENROUTER, baseUrls: [OPENROUTER], needsKey: true, listsModels: true, modelTypes: ["generation", "embedding"], suggestedModels: [] },
  { adapter: "openai-compatible", label: "Other (OpenAI-compatible)", defaultName: null, defaultBaseUrl: null, baseUrls: [], needsKey: true, listsModels: true, modelTypes: ["generation", "embedding"], suggestedModels: [] },
]

// An installation with a second, invented provider. Its key was replaced by an Admin, and the Skeptic uses a profile of the
// other provider, so that two different models look at the same evidence.
const settings: ModelSettings = {
  version: 2,
  origin: "stored",
  updatedAt: at(20),
  updatedBy: "alex",
  canChange: true,
  generation: { profile: "standard", builtIn: "standard" },
  roles: [
    { role: "provider", profile: "extraction", source: "built_in", provider: "deepseek", model: "deepseek-flash", problem: null, notices: [] },
    { role: "investigator", profile: "standard", source: "default", provider: "deepseek", model: "deepseek-flash", problem: null, notices: [] },
    { role: "skeptic", profile: "second-opinion", source: "assigned", provider: "acme", model: "acme-large", problem: null, notices: ["output_unknown", "price_unknown"] },
    { role: "dream", profile: "standard", source: "default", provider: "deepseek", model: "deepseek-flash", problem: null, notices: [] },
    { role: "assistant", profile: "standard", source: "default", provider: "deepseek", model: "deepseek-flash", problem: null, notices: [] },
  ],
  profiles: [
    { name: "standard", origin: "built_in", provider: "deepseek", model: "deepseek-flash", maxRequestBytes: MIB / 4, limits: FLASH, enteredLimits: null, listedAt: null, builtIn: { model: "deepseek-flash", maxRequestBytes: MIB / 4 }, usedBy: ["investigator", "dream", "assistant"] },
    { name: "extraction", origin: "built_in", provider: "deepseek", model: "deepseek-flash", maxRequestBytes: MIB, limits: FLASH, enteredLimits: null, listedAt: null, builtIn: { model: "deepseek-flash", maxRequestBytes: MIB }, usedBy: ["provider"] },
    { name: "expert", origin: "built_in", provider: "acme", model: "acme-medium", maxRequestBytes: MIB / 4, limits: UNKNOWN, enteredLimits: null, listedAt: null, builtIn: { model: "acme-medium", maxRequestBytes: MIB / 4 }, usedBy: [] },
    { name: "second-opinion", origin: "added", provider: "acme", model: "acme-large", maxRequestBytes: MIB / 4, limits: UNKNOWN, enteredLimits: null, listedAt: null, builtIn: null, usedBy: ["skeptic"] },
  ],
  unusableProfiles: [],
  providers: [
    { name: "deepseek", label: "DeepSeek", origin: "built_in", needsKey: true, adapter: "deepseek", baseUrl: DEEPSEEK, builtInBaseUrl: DEEPSEEK, canChangeBaseUrl: true, modelTypes: ["generation"], embeddingModels: [], credential: isSet },
    { name: "acme", label: "acme", origin: "built_in", needsKey: true, adapter: "openai-compatible", baseUrl: ACME, builtInBaseUrl: ACME, canChangeBaseUrl: true, modelTypes: ["generation", "embedding"], embeddingModels: [{ model: "acme-embed", dimensions: 1024 }], credential: isSet },
    { name: SERVER, label: "On this server", origin: "built_in", needsKey: false, adapter: "transformers", baseUrl: null, builtInBaseUrl: null, canChangeBaseUrl: false, modelTypes: ["embedding"], embeddingModels: [{ model: E5, dimensions: 384 }], credential: { isSet: false, isReadable: true } },
  ],
  providerKinds: KINDS,
  approvedBaseUrls: [DEEPSEEK, ACME],
  embedding: { provider: SERVER, model: E5, dimensions: 384, source: "built_in", builtIn: { provider: SERVER, model: E5 }, problem: null, isIndexed: true },
  concurrentCalls: { value: 4, builtIn: 4 },
}
const withoutKey: ModelSettings = {
  ...settings,
  version: 3,
  updatedAt: at(40),
  roles: settings.roles.map(role => (role.provider === "acme" ? { ...role, problem: "key_missing" } : role)),
  providers: settings.providers.map(provider => (provider.name === "acme" ? { ...provider, credential: { isSet: false, isReadable: true } } : provider)),
}
const changed: ModelSettings = {
  ...settings,
  version: 3,
  updatedAt: at(40),
  roles: settings.roles.map(role => (role.role === "investigator" ? { ...role, profile: "expert", source: "assigned", provider: "acme", model: "acme-medium" } : role)),
  profiles: settings.profiles.map(profile => ({ ...profile, usedBy: profile.name === "expert" ? ["investigator"] : profile.usedBy.filter(role => role !== "investigator") })),
}
const restored: ModelSettings = {
  ...settings,
  version: 3,
  updatedAt: at(40),
  roles: settings.roles.map(role => (role.role === "skeptic" ? { ...role, profile: "standard", source: "default", provider: "deepseek", model: "deepseek-flash" } : role)),
  profiles: settings.profiles.filter(({ origin }) => origin !== "added").map(profile => (profile.name === "standard" ? { ...profile, usedBy: ["investigator", "skeptic", "dream"] } : profile)),
}

const tokens = (known: number, unknownCalls = 0) => ({ known, unknownCalls })
const line = (fields: Pick<ModelUsageLine, "role" | "profile" | "model" | "calls"> & Partial<ModelUsageLine>): ModelUsageLine => ({
  day: "2026-12-20",
  purpose: "judgment",
  failed: 0,
  unfinished: 0,
  isPaid: true,
  inputTokens: tokens(0),
  cachedInputTokens: tokens(0),
  outputTokens: tokens(0),
  reasoningTokens: tokens(0, fields.calls),
  totalTokens: tokens(0),
  estimatedCostUsd: null,
  reportedCostUsd: null,
  ...fields,
})
const LINES: ModelUsageLine[] = [
  line({ role: "investigator", profile: "standard", model: "deepseek/deepseek-flash", calls: 2, inputTokens: tokens(9120), cachedInputTokens: tokens(4096), outputTokens: tokens(830, 1), totalTokens: tokens(9950, 1) }),
  line({ role: "provider", profile: "extraction", model: "deepseek/deepseek-flash", calls: 3, failed: 1, inputTokens: tokens(6400, 1), cachedInputTokens: tokens(0, 1), outputTokens: tokens(1210, 1), totalTokens: tokens(7610, 1) }),
  line({ role: "skeptic", profile: "second-opinion", model: "acme/acme-large", calls: 1, inputTokens: tokens(5230), cachedInputTokens: tokens(0, 1), outputTokens: tokens(410), totalTokens: tokens(5640) }),
]

const TEXT = { inputModalities: ["text"], outputModalities: ["text"], hasOtherPrices: false, endsOn: null }
// Invented models that differ in what a client has to show: a price, a free one, one that ends, and one that lacks something.
const LISTED: ListedModel[] = [
  { ...TEXT, id: "acme-large", name: "Acme Large", contextLength: 1_000_000, maxOutputTokens: 128_000, tools: true, structuredOutput: "schema", price: { inputUsdPerMillion: 2, cachedInputUsdPerMillion: 0.2, outputUsdPerMillion: 8 }, hasOtherPrices: true, unsuitableFor: [] },
  { ...TEXT, id: "acme-medium", name: "Acme Medium", contextLength: 128_000, maxOutputTokens: 32_000, tools: true, structuredOutput: "json", price: { inputUsdPerMillion: 0.1, cachedInputUsdPerMillion: null, outputUsdPerMillion: 0.4 }, unsuitableFor: [] },
  { ...TEXT, id: "acme-open:free", name: "Acme Open (free)", contextLength: 64_000, maxOutputTokens: null, tools: false, structuredOutput: "json", price: { inputUsdPerMillion: 0, cachedInputUsdPerMillion: null, outputUsdPerMillion: 0 }, endsOn: "2027-02-01", unsuitableFor: ["investigator", "skeptic", "assistant"] },
  { ...TEXT, id: "acme-preview", name: null, contextLength: null, maxOutputTokens: null, inputModalities: null, outputModalities: null, tools: null, structuredOutput: null, price: null, unsuitableFor: [] },
]

const { version, origin, updatedAt, updatedBy } = settings
const FLASH_PRICE = { model: "deepseek/deepseek-flash", inputUsdPerMillion: 0.3, cachedInputUsdPerMillion: 0.03, outputUsdPerMillion: 0.5 }
const LARGE_PRICE = { inputUsdPerMillion: 2, cachedInputUsdPerMillion: null, outputUsdPerMillion: 8 }
// Invented prices, as everything else here.
const prices: ModelPrices = { version, origin, updatedAt, updatedBy, canChange: true, prices: [FLASH_PRICE], reported: [], unpriced: ["acme/acme-large", "acme/acme-medium"] }

export const MODEL_EXAMPLES: Pick<Examples, keyof typeof MODEL_OPERATIONS> = {
  getModelSettings: { response: settings },
  updateModelSettings: { body: { expectedVersion: 2, roles: { investigator: "expert" } }, response: changed },
  setModelCredential: { params: { provider: "acme" }, body: { expectedVersion: 2, credential: { action: "clear" } }, response: withoutKey },
  testModelProvider: {
    params: { provider: "acme" },
    body: {},
    response: {
      provider: "acme",
      baseUrl: ACME,
      key: "stored",
      outcome: "listed",
      isKeyValid: null,
      httpStatus: 200,
      profiles: [
        { name: "expert", model: "acme-medium", isListed: true },
        { name: "second-opinion", model: "acme-large", isListed: false },
      ],
    },
  },
  listProviderModels: { params: { provider: "acme" }, query: {}, response: { provider: "acme", outcome: "listed", isKeyValid: true, readAt: at(30), isForAccount: true, models: LISTED } },
  resetModelSettings: { body: { expectedVersion: 2 }, response: restored },
  getModelPrices: { response: prices },
  updateModelPrices: {
    body: { expectedVersion: 2, prices: { "acme/acme-large": LARGE_PRICE } },
    response: { ...prices, version: 3, updatedAt: at(40), prices: [{ model: "acme/acme-large", ...LARGE_PRICE }, FLASH_PRICE], unpriced: ["acme/acme-medium"] },
  },
  getModelUsage: { query: {}, response: { from: "2026-12-14", to: "2026-12-20", lines: LINES, excludes: ["private_reviews", "index_maintenance"] } },
}

const profiles = MODEL_EXAMPLES.testModelProvider.response.profiles.map(profile => ({ ...profile, isListed: null }))
export const MODEL_NAMED_EXAMPLES: NamedExamples = {
  getModelSettings: {
    responses: {
      missing_credential: { summary: "One provider has no key. The role that uses it cannot work, and the others go on", value: withoutKey },
      environment_only: {
        summary: "A server without SETTINGS_ENCRYPTION_KEY. The environment gives the keys, and nothing can be changed",
        value: { ...restored, version: 0, origin: "environment", updatedAt: null, updatedBy: null, canChange: false },
      },
    },
  },
  updateModelSettings: {
    failures: {
      invalid_input: {
        unknown_profile: 'There is no profile "large" for the role skeptic',
        unsuitable_model: 'The model "acme-open:free" of the profile "open" cannot use tools, and the role investigator needs that. Choose another model for it',
        provider_in_use: 'The profile "second-opinion" still uses the provider "openrouter". Remove the profile with it, or first',
        address_not_approved:
          'The address of "acme" is not approved for this deployment. Use an approved one, or ask the operator to add it to MODEL_ENDPOINT_ALLOWLIST',
        key_and_address: 'The address of "acme" changes. Send its key with the same change, or confirm that the stored key goes there',
      },
      conflict: { stale: "Somebody changed the model settings meanwhile. Read them again" },
      unavailable: { no_encryption_key: "SETTINGS_ENCRYPTION_KEY is required to change the models" },
    },
  },
  getModelPrices: {
    responses: {
      none: { summary: "Nobody entered a price, so the cost of every call is unknown", value: { ...prices, prices: [], unpriced: ["acme/acme-large", "acme/acme-medium", "deepseek/deepseek-flash"] } },
    },
  },
  updateModelPrices: {
    failures: {
      invalid_input: { unknown_provider: 'There is no provider "nobody"', no_model: '"deepseek" does not name a model. Write <provider>/<model>' },
      conflict: { stale: "Somebody changed the model settings meanwhile. Read them again" },
      unavailable: { no_encryption_key: "SETTINGS_ENCRYPTION_KEY is required to change the models" },
    },
  },
  testModelProvider: {
    responses: {
      refused: { summary: "The provider refused the key", value: { provider: "acme", baseUrl: ACME, key: "proposed", outcome: "refused", isKeyValid: false, httpStatus: 401, profiles } },
      key_missing: { summary: "There is no key to try", value: { provider: "acme", baseUrl: ACME, key: "none", outcome: "key_missing", isKeyValid: null, httpStatus: null, profiles } },
    },
  },
  listProviderModels: {
    responses: {
      refused: { summary: "The provider refused the key. What this version knows about its models is shown in place of its list", value: { provider: "acme", outcome: "refused", isKeyValid: false, readAt: at(30), isForAccount: false, models: [] } },
      unavailable: { summary: "The provider does not answer. What is configured stays as it is", value: { provider: "acme", outcome: "unavailable", isKeyValid: null, readAt: at(30), isForAccount: false, models: [] } },
    },
  },
  getModelUsage: {
    responses: {
      unknown: {
        summary: "Calls whose tokens nobody knows. The numbers under `known` are no totals",
        value: {
          from: "2026-12-20",
          to: "2026-12-20",
          lines: [line({ role: "dream", profile: "standard", model: "deepseek/deepseek-flash", purpose: null, calls: 2, unfinished: 1, inputTokens: tokens(0, 2), cachedInputTokens: tokens(0, 2), outputTokens: tokens(0, 2), totalTokens: tokens(0, 2) })],
          excludes: ["private_reviews", "index_maintenance"],
        },
      },
    },
  },
}

import { z } from "zod"
import { ActorKind, RunKind } from "../actor"
import { ModelPurpose } from "../model"
import { Text, type ValueOf } from "../primitives"
import { Access } from "./access"
import { ApiErrorCode, HttpMethod, operation, queryFlag } from "./operation"
import { changeOf, SecretChange, SecretState, settingsMeta } from "./settings"

// Providers, profiles, roles and credentials of the models, and what they used. Owner: the models module. The texts of
// `describe` are part of the OpenAPI document.
//
// - Kind of provider: what this version can talk to, such as `openrouter`. `providerKinds` lists them, and `adapter` names one.
// - Provider: one endpoint with one credential. Some are built in, and an Admin can add others of these kinds. One of them is this
//   server itself, for the models that run on it.
// - Profile: a model of a provider with its limits. Some are built in, and an Admin can change or add others.
// - Role: a part of the system that calls a model. It uses the profile that was assigned to it, or else the default one.
//
// The next call of every process uses a change, also the next call of a run that goes on. A call that was sent already ends
// as it began. The limits of a task count all its calls, whichever model answers, so a change gives it no new calls.
//
// - Embedding: the model behind the search. The index holds vectors that only this one model can compare. So another choice
//   builds a second index in the background, and the earlier one answers with its own model until that is ready.

export const ModelRole = { Provider: ActorKind.Provider, Investigator: ActorKind.Investigator, Skeptic: ActorKind.Skeptic, Dream: ActorKind.Dream, Assistant: RunKind.Assistant } as const
export type ModelRole = ValueOf<typeof ModelRole>
const Role = z.enum(ModelRole)
const Count = z.int().nonnegative()
const Name = z.string().trim().min(1).max(200)
const Bytes = z.int().min(1_024).max(16 * 1024 * 1024)

export const ModelProblem = {
  // The provider has no key. Every call of the role is refused before it is sent.
  KeyMissing: "key_missing",
  // A later version has no such built-in profile any more. No other one takes its place.
  ProfileMissing: "profile_missing",
  // The operator does not approve the stored address of the provider any more. Nothing is sent there.
  AddressNotApproved: "address_not_approved",
} as const
export type ModelProblem = ValueOf<typeof ModelProblem>
const Problem = z.enum(ModelProblem).nullable().describe("Why no call can be made. `key_missing`: the provider has no key. `profile_missing`: the assigned profile does not exist any more. `address_not_approved`: the operator does not approve the address of the provider any more. Null does not say that the key works")

// What a model can do and what a call costs. A client shows null as unknown and never as no, or as free.
const Limit = z.int().positive().nullable()
const Tools = z.boolean().nullable()
const Output = z.enum(["schema", "json", "none"]).nullable()
export const ModelLimits = z.strictObject({
  contextLength: Limit.describe("In tokens. Null if nobody says it"),
  maxOutputTokens: Limit.describe("In tokens. Null if nobody says it"),
  tools: Tools.describe("Whether it can call tools. Null if nobody says it"),
  structuredOutput: Output.describe("`schema`: it can be held to a JSON schema. `json`: it only promises JSON, and gets the schema in its instructions. `none`: neither, so no role can use it. Null if nobody says it"),
})
export type ModelLimits = z.infer<typeof ModelLimits>

const Usd = z.number().nonnegative().max(1_000_000)
export const ModelPrice = z
  .strictObject({
    inputUsdPerMillion: Usd,
    cachedInputUsdPerMillion: Usd.nullable().describe("For the part of the input that the provider took from its cache. Null if it asks no other price for it. With a price of its own, a call whose cached tokens the provider did not report has an unknown cost"),
    outputUsdPerMillion: Usd.describe("Also for reasoning, which the output includes"),
  })
  .describe("US dollars for a million tokens")
export type ModelPrice = z.infer<typeof ModelPrice>

export const ListedModel = z.strictObject({
  id: Text.describe("What `model` of a profile names"),
  name: Text.nullable(),
  ...ModelLimits.shape,
  inputModalities: z.array(Text).nullable(),
  outputModalities: z.array(Text).nullable(),
  price: ModelPrice.nullable().describe("What the provider says that an ordinary call costs. Null if it does not say so, which does not mean free. Free is a price of 0"),
  hasOtherPrices: z.boolean().describe("Whether a call can cost more than `price` says, such as a fee for each request or a higher price for a long input. Then no cost is estimated from it"),
  endsOn: z.iso.date().nullable().describe("The day from which the provider does not serve it any more"),
  unsuitableFor: z.array(Role).describe("The roles that cannot use it, as far as is known. Assigning it to one of them answers `invalid_input`"),
})
export type ListedModel = z.infer<typeof ListedModel>

// Another type of model gets its own value here and its own setting. A client leaves out what it does not know.
export const ModelType = { Generation: "generation", Embedding: "embedding" } as const
export type ModelType = ValueOf<typeof ModelType>
const Types = z.array(z.enum(ModelType)).describe("What its models do. `generation`: they write text, for the roles. `embedding`: they make vectors, for the search")
const Dimensions = z.int().min(1).max(16_000)

export const ModelProviderKind = z.strictObject({
  adapter: Text.describe("Names the kind when a provider is added"),
  label: Text,
  defaultName: Text.nullable().describe("A name for the provider that is added. Null if an Admin has to choose one"),
  defaultBaseUrl: Text.nullable().describe("Null if an Admin has to enter the address"),
  baseUrls: z.array(Text).describe("The addresses of the vendor itself, such as one for each region. They work without an approval by the operator, for this kind alone"),
  needsKey: z.boolean().describe("False if an endpoint of this kind can work without a key"),
  listsModels: z.boolean().describe("Whether `listProviderModels` can ask it. If not, a name has to be typed"),
  modelTypes: Types,
  suggestedModels: z.array(Text).describe("Models of the type `generation` that this version knows something about. Any other name can be used too"),
})
export type ModelProviderKind = z.infer<typeof ModelProviderKind>

export const ModelProviderView = z.strictObject({
  name: Text,
  label: Text.describe("What to show for it"),
  origin: z.enum(["built_in", "added"]).describe("`built_in`: it came with this version. It cannot be removed, but its key can be cleared. `added`: an Admin added it"),
  adapter: Text.describe("The kind. One of `providerKinds`, or `transformers` for this server itself"),
  baseUrl: Text.nullable().describe("Null for this server itself. It has no address and no key, and its models cost nothing"),
  builtInBaseUrl: Text.nullable().describe("The address that it came with. Of an added provider the one that it has"),
  needsKey: z.boolean().describe("Whether its calls are refused without a key"),
  canChangeBaseUrl: z.boolean().describe("False for this server itself. If the embedding uses the provider, another address builds the index anew"),
  modelTypes: Types,
  embeddingModels: z.array(z.strictObject({ model: Text, dimensions: Count })).describe("The embedding models that this version knows. This server can run no other one. At any other provider an Admin can name another one with its `dimensions`"),
  credential: SecretState,
})
export type ModelProviderView = z.infer<typeof ModelProviderView>

export const ModelProfileOrigin = { BuiltIn: "built_in", Changed: "changed", Added: "added" } as const
export type ModelProfileOrigin = ValueOf<typeof ModelProfileOrigin>
export const ModelProfileView = z.strictObject({
  name: Text,
  origin: z.enum(ModelProfileOrigin).describe("`built_in`: as it came. `changed`: it came with this version, and an Admin changed a value. `added`: an Admin added it"),
  provider: Text,
  model: Text,
  maxRequestBytes: Count.describe("A larger request is refused before it is sent"),
  limits: ModelLimits.describe("As they apply: what an Admin entered, or else what the provider said, or else what this version knows"),
  enteredLimits: ModelLimits.nullable().describe("What an Admin entered. Null if nothing"),
  listedAt: z.iso.datetime().nullable().describe("When the provider was asked about the model, which happens when it is chosen. Null if it was not, or did not know it"),
  builtIn: z.strictObject({ model: Text, maxRequestBytes: Count }).nullable().describe("The values that it came with. Null for an added profile"),
  usedBy: z.array(Role).describe("The roles that use it now"),
})
export type ModelProfileView = z.infer<typeof ModelProfileView>

// Why a role may not work well, although nothing refuses its calls.
export const ModelNotice = { ToolsUnknown: "tools_unknown", OutputUnknown: "output_unknown", SmallContext: "small_context", PriceUnknown: "price_unknown" } as const
export type ModelNotice = ValueOf<typeof ModelNotice>

export const ModelRoleSource = { Assigned: "assigned", BuiltIn: "built_in", Default: "default" } as const
export type ModelRoleSource = ValueOf<typeof ModelRoleSource>
export const ModelRoleView = z.strictObject({
  role: Role,
  profile: Text.describe("The name of the profile that its next call uses"),
  source: z.enum(ModelRoleSource).describe("Why this one. `assigned`: an Admin assigned it. `built_in`: this version assigns it. `default`: nobody did, so it follows the default profile"),
  provider: Text.nullable().describe("Null if the profile does not exist"),
  model: Text.nullable().describe("Null if the profile does not exist"),
  problem: Problem,
  notices: z
    .array(z.enum(ModelNotice))
    .describe("What nobody has confirmed about this model. `tools_unknown`: whether it can call tools, which this role needs. `output_unknown`: whether it can answer in JSON. `small_context`: a request of the usual largest size, or of the size that the profile allows, may not fit. `price_unknown`: its calls have no estimated cost"),
})
export type ModelRoleView = z.infer<typeof ModelRoleView>

export const ModelSettings = z.strictObject({
  ...settingsMeta,
  canChange: z.boolean().describe("False if the server has no SETTINGS_ENCRYPTION_KEY. Then the environment gives the keys, and every change answers `unavailable`"),
  generation: z.strictObject({ profile: Text, builtIn: Text.describe("The default of this version") }).describe("The default profile, for every role that has no other one"),
  roles: z.array(ModelRoleView),
  profiles: z.array(ModelProfileView),
  unusableProfiles: z.array(z.strictObject({ name: Text, problem: Text })).describe("Profiles that cannot be assigned, with the rule that they break"),
  providers: z.array(ModelProviderView),
  providerKinds: z.array(ModelProviderKind).describe("What can be added. Offer these and keep no list of your own"),
  approvedBaseUrls: z.array(Text).describe("The addresses that any provider can have: the built-in ones and those in MODEL_ENDPOINT_ALLOWLIST, which only the operator sets. A provider can also have one of the `baseUrls` of its own kind"),
  embedding: z
    .strictObject({
      provider: Text.describe("One of `providers` with the type `embedding`"),
      model: Text,
      dimensions: Count.describe("The length of its vectors"),
      source: z.enum([ModelRoleSource.Assigned, ModelRoleSource.BuiltIn]).describe("`assigned`: an Admin chose it. `built_in`: nobody did"),
      builtIn: z.strictObject({ provider: Text, model: Text }),
      problem: Problem,
      isIndexed: z.boolean().nullable().describe("Whether the search index was built with this model. False while that is under way or cannot go on, and then the earlier index answers. Null if the index cannot be read now"),
    })
    .describe("The model behind the search"),
  concurrentCalls: z.strictObject({ value: Count, builtIn: Count }).describe("How many calls one process sends at the same time, of all roles together"),
})
export type ModelSettings = z.infer<typeof ModelSettings>

const KEEP_KEY = "Confirms that the stored key may be sent to the new address. Without it and without a new key in the same change, a change of the address answers `invalid_input`"
const RESTORE = "Null brings the built-in value back"
const APPROVED = "One of `approvedBaseUrls`, or of the `baseUrls` of its kind. Any other one answers `invalid_input`, also localhost"

export const UpdateModelSettings = changeOf({
  generation: Name.nullable().optional().describe(`The default profile. ${RESTORE}`),
  roles: z.partialRecord(Role, Name.nullable()).optional().describe("The profile of each named role. Null ends the assignment. A role that is left out stays as it is"),
  profiles: z
    .record(
      Name,
      z
        .strictObject({
          provider: Name.optional().describe("Only for a profile that is added. One of `providers`, also one that the same change adds"),
          model: Name.nullable().optional().describe(`As the provider names it. ${RESTORE}`),
          maxRequestBytes: Bytes.nullable().optional().describe(`${RESTORE}. The role \`provider\` sends whole documents and needs 1 MiB for the largest ones. Left out for an added profile, it follows from the context of the model, up to 1 MiB, or is 256 KiB if that is unknown`),
          limits: ModelLimits.nullable().optional().describe("What an Admin knows about the model. It comes before what the provider says. Null in a field leaves it to the provider, and null as a whole removes all of it. Another model begins without"),
        })
        .nullable(),
    )
    .optional()
    .describe("By name. A new name adds a profile and needs `provider` and `model`. Null removes an added profile, or brings a built-in one back as it was"),
  providers: z
    .record(
      Name,
      z
        .strictObject({
          adapter: Name.optional().describe("Adds a provider of this kind, under a name that is not taken. One of `providerKinds`"),
          label: Name.optional().describe("What to show for an added provider. The name of its kind if it is left out"),
          baseUrl: z.string().trim().min(1).max(2_048).nullable().optional().describe(`${APPROVED}. ${RESTORE}, or the default of the kind for an added provider`),
          keepKey: z.boolean().optional().describe(KEEP_KEY),
        })
        .nullable(),
    )
    .optional()
    .describe("By name. Null removes an added provider with its key and its prices. While a profile uses it, that answers `invalid_input`"),
  embedding: z
    .strictObject({
      provider: Name.describe("One of `providers` with the type `embedding`, also one that the same change adds"),
      model: Name.describe("As the provider names it"),
      dimensions: Dimensions.optional().describe("The length of its vectors. Only needed for a model that `embeddingModels` does not name. With a wrong number the index is not built, and the earlier one stays"),
    })
    .nullable()
    .optional()
    .describe(`The model behind the search. ${RESTORE}. Another one gets a new index in the background, and the earlier index answers until it is ready. At a provider that charges, this pays for the text of every Belief once, and later for each new Belief and each search`),
  credentials: z.record(Name, SecretChange).optional().describe("By the name of the provider. `setModelCredential` does the same for one"),
  concurrentCalls: z.int().min(1).max(64).nullable().optional().describe(RESTORE),
}).describe("What is left out stays. All of it applies together, or nothing does")

// - key_missing: there is no key to try, so nothing was sent.
// - listed: the endpoint answered with its list of models. That proves that it is there and that it did not refuse the key. It
//   does not prove that the account can pay or that a model answers, and a provider that shows the list to everybody has not
//   looked at the key.
// - refused: the endpoint refused the key.
// - no_list: something answered without a readable list. It proves nothing about the key.
// - moved: it answered with a redirect, which is not followed, because the key would go to another host.
// - no_credit: the provider took the key and says that it has nothing left to spend.
// - rate_limited: the provider asks to wait. It proves nothing.
// - unavailable: nothing answered within ten seconds, or the endpoint said that it is busy or broken. It proves nothing.
export const ModelCheckOutcome = { KeyMissing: "key_missing", Listed: "listed", Refused: "refused", NoList: "no_list", Moved: "moved", NoCredit: "no_credit", RateLimited: "rate_limited", Unavailable: "unavailable" } as const
export type ModelCheckOutcome = ValueOf<typeof ModelCheckOutcome>

const OUTCOME = [
  "`listed`: the endpoint answered with its list of models. It does not prove that a model answers. `isKeyValid` says whether the key was looked at.",
  "`refused`: it refused the key.",
  "`no_credit`: the account or the key has nothing left to spend.",
  "`rate_limited`: it asks to wait, which proves nothing about the key.",
  "`no_list`: there is no readable list, which proves nothing about the key.",
  "`moved`: it answered with a redirect, which is never followed.",
  "`unavailable`: nothing answered within ten seconds, or the endpoint is broken.",
  "`key_missing`: there is no key, and nothing was sent.",
].join(" ")
const IsKeyValid = z.boolean().nullable().describe("Whether the provider looked at the key and took it. Null if nobody can tell. True does not say that the account can pay or that a model answers")

export const ModelProviderCheck = z.strictObject({
  provider: Text,
  baseUrl: Text.describe("The address that was asked"),
  key: z.enum(["stored", "proposed", "none"]).describe("Which key was sent"),
  outcome: z.enum(ModelCheckOutcome).describe(OUTCOME),
  isKeyValid: IsKeyValid,
  httpStatus: z.int().nullable().describe("Null if nothing answered. The words of the provider are never passed on"),
  profiles: z.array(z.strictObject({ name: Text, model: Text, isListed: z.boolean().nullable().describe("Whether the list names this model. If not, the provider may have ended it or does not allow it to this account. Null without a list") })).describe("The generation profiles of this provider"),
})
export type ModelProviderCheck = z.infer<typeof ModelProviderCheck>

export const ProviderModels = z.strictObject({
  provider: Text,
  outcome: z.enum(ModelCheckOutcome).describe(OUTCOME),
  isKeyValid: IsKeyValid,
  readAt: z.iso.datetime().nullable().describe("When the provider was asked. A list is used again for five minutes. Null if nothing was asked"),
  isForAccount: z.boolean().describe("Whether the list holds what this account may use, by its settings at the provider. If not, a listed model can still be refused"),
  models: z.array(ListedModel).describe("Models that read and write text, as far as the provider tells. Without a list these are the ones that this version knows. A name that is not here can still be used"),
})
export type ProviderModels = z.infer<typeof ProviderModels>

const Tokens = z.strictObject({ known: Count, unknownCalls: Count }).describe("`known` adds up what the provider reported. `unknownCalls` counts the calls that reported nothing, so `known` alone is no total while it is not 0")
export const ModelUsageLine = z.strictObject({
  day: z.iso.date().describe("In UTC, by the start of the call"),
  role: z.enum(RunKind).nullable().describe("Null if the record does not say it"),
  profile: Text.nullable().describe("The profile at the time of the call, also if it was changed or removed since. Null if the record does not say it"),
  model: Text.describe("`<provider>/<model>`: the one that answered, or the one that was asked if none did"),
  purpose: z.enum(ModelPurpose).nullable().describe("Null if the role did not state one"),
  calls: Count.describe("Requests, with every repetition and every failure"),
  failed: Count,
  unfinished: Count.describe("Started, and the end was not recorded. They may have cost something"),
  isPaid: z.boolean().describe("False for a model that runs on the server itself"),
  inputTokens: Tokens,
  cachedInputTokens: Tokens,
  outputTokens: Tokens,
  reasoningTokens: Tokens,
  totalTokens: Tokens,
  estimatedCostUsd: z
    .strictObject({ known: z.number().nonnegative(), unknownCalls: Count })
    .nullable()
    .describe("Each call by the price that `getModelPrices` had when it was made, so a later price changes nothing here. It is no bill. Null: nobody knows, because the model had no price then or the provider reported no tokens. 0 if `isPaid` is false"),
  reportedCostUsd: z
    .strictObject({ known: z.number().nonnegative(), unknownCalls: Count })
    .nullable()
    .describe("What the provider itself said that it charged, for the same calls. Never add it to the estimate. Null if it said nothing. 0 if `isPaid` is false"),
})
export type ModelUsageLine = z.infer<typeof ModelUsageLine>

export const USAGE_EXCLUDES = ["private_reviews", "index_maintenance"] as const
export const UsageExcludes = z
  .array(z.enum(USAGE_EXCLUDES))
  .describe("What is never counted here, always both, whether there was any or not. `private_reviews`: the last check of a question before it is published. `index_maintenance`: a remote embedding of the search index, which no run records. So the bill of the provider can be higher")

export const MAX_USAGE_DAYS = 31
export const ModelUsageReport = z.strictObject({
  from: z.iso.date(),
  to: z.iso.date().describe("Included"),
  lines: z.array(ModelUsageLine).describe("By day, role, profile, model and purpose. The last day first. A day without a call has no line"),
  excludes: UsageExcludes,
})
export type ModelUsageReport = z.infer<typeof ModelUsageReport>

const PricedModel = Text.describe("`<provider>/<model>`, exactly as the usage names the model that answered. It can differ from the name that was asked for")

export const ModelPrices = z.strictObject({
  ...settingsMeta,
  canChange: z.boolean().describe("As in `getModelSettings`"),
  prices: z.array(z.strictObject({ model: PricedModel, ...ModelPrice.shape })).describe("What an Admin entered, by name. It comes before what a provider says. Each call is estimated once, by the price of the moment in which it is made"),
  reported: z.array(z.strictObject({ model: PricedModel, ...ModelPrice.shape, readAt: z.iso.datetime() })).describe("What providers said when an Admin chose the models of the present profiles. Such a price counts for the calls of its profile until an Admin enters one for the model. Choosing the model again reads it anew"),
  unpriced: z.array(Text).describe("The models of the present profiles that have no price of either kind. What they cost is unknown, and not 0"),
})
export type ModelPrices = z.infer<typeof ModelPrices>

const ProviderPath = { provider: Name.describe("The name of a provider in `getModelSettings`") }

export const MODEL_OPERATIONS = {
  getModelSettings: operation({
    method: HttpMethod.Get,
    path: "/api/settings/models",
    summary: "Providers, profiles, the default and the model of each role, with what is missing. Never a key",
    access: Access.Admin,
    response: ModelSettings,
  }),
  updateModelSettings: operation({
    method: HttpMethod.Patch,
    path: "/api/settings/models",
    summary: "Changes the default, the roles, profiles, providers, addresses, keys, the embedding and the number of concurrent calls. The next call uses it. It runs no model. If it gives a role its first usable model, or the search a paid one before that, paid calls are paused, and `resumePaidCalls` starts them",
    access: Access.Admin,
    body: UpdateModelSettings,
    errors: [ApiErrorCode.Conflict],
    response: ModelSettings,
  }),
  setModelCredential: operation({
    method: HttpMethod.Put,
    path: "/api/settings/models/providers/:provider/credential",
    summary: "Replaces or clears the key of one provider. The next call uses it. It runs no model. If it makes the first role usable, paid calls are paused, and `resumePaidCalls` starts them",
    access: Access.Admin,
    params: ProviderPath,
    body: changeOf({ credential: SecretChange }),
    errors: [ApiErrorCode.Conflict],
    response: ModelSettings,
  }),
  testModelProvider: operation({
    method: HttpMethod.Post,
    path: "/api/settings/models/providers/:provider/test",
    summary: "Looks at the key and asks the provider for its list of models, which costs nothing. It runs no model, so it does not prove that one answers. Stores nothing and also works during a pause",
    access: Access.Admin,
    params: ProviderPath,
    body: z
      .strictObject({
        key: z.string().trim().min(1).max(4_096).optional().describe("A key to try. The stored one if it is left out"),
        baseUrl: z.string().trim().min(1).max(2_048).optional().describe(`An address to try, only together with \`key\`, so that the stored key goes nowhere new. ${APPROVED}`),
      })
      .refine(({ key, baseUrl }) => key !== undefined || baseUrl === undefined, { path: ["key"], error: "is required to try another address" }),
    response: ModelProviderCheck,
  }),
  listProviderModels: operation({
    method: HttpMethod.Get,
    path: "/api/settings/models/providers/:provider/models",
    summary: "The models of one provider, with what it says about them. It costs nothing and runs no model. If the provider cannot be asked, `outcome` says why, and nothing that is configured changes",
    access: Access.Admin,
    params: ProviderPath,
    query: { refresh: queryFlag.optional().describe("Asks again, also if a list was read a short while ago") },
    response: ProviderModels,
  }),
  resetModelSettings: operation({
    method: HttpMethod.Post,
    path: "/api/settings/models/reset",
    summary: "Brings back what came with this version, for everything but the keys and the prices. Added profiles are removed, and added providers with their keys and prices. If another embedding was chosen, the index is built anew",
    access: Access.Admin,
    body: changeOf({ keepKeys: z.boolean().default(false).describe("Confirms that a stored key may be sent to the built-in address. Only needed if the address of a provider changes with it") }),
    errors: [ApiErrorCode.Conflict],
    response: ModelSettings,
  }),
  getModelPrices: operation({
    method: HttpMethod.Get,
    path: "/api/settings/models/prices",
    summary: "The prices that the cost of a call is estimated by: those that an Admin entered, and those that a provider reported",
    access: Access.Admin,
    response: ModelPrices,
  }),
  updateModelPrices: operation({
    method: HttpMethod.Patch,
    path: "/api/settings/models/prices",
    summary: "Sets or removes the prices of single models. The next call uses them, and the estimates of earlier calls stay",
    access: Access.Admin,
    body: changeOf({ prices: z.record(Name, ModelPrice.nullable()).describe("By `<provider>/<model>`. Null removes a price. A model that is left out keeps its own") }),
    errors: [ApiErrorCode.Conflict],
    response: ModelPrices,
  }),
  getModelUsage: operation({
    method: HttpMethod.Get,
    path: "/api/settings/models/usage",
    summary: `Calls and tokens by day, role, profile and model, from the recorded calls. At most ${MAX_USAGE_DAYS} days`,
    access: Access.Admin,
    query: {
      from: z.iso.date().optional().describe("The first day in UTC. Six days before `to` if it is left out"),
      to: z.iso.date().optional().describe("The last day in UTC, included. Today if it is left out"),
    },
    response: ModelUsageReport,
  }),
}

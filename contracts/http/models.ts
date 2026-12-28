import { z } from "zod"
import { ActorKind, RunKind } from "../actor"
import { ModelPurpose } from "../model"
import { Text, type ValueOf } from "../primitives"
import { Access } from "./access"
import { ApiErrorCode, HttpMethod, operation } from "./operation"
import { changeOf, SecretChange, SecretState, settingsMeta } from "./settings"

// Providers, profiles, roles and credentials of the models, and what they used. Owner: the models module. The texts of
// `describe` are part of the OpenAPI document.
//
// - Provider: one endpoint with one credential, such as `deepseek`. The server supports a fixed set of them, and models.yaml
//   lists those of this installation. No operation adds one.
// - Profile: a model of a provider with its limits. models.yaml brings some, and an Admin can change or add others.
// - Role: a part of the system that calls a model. It uses the profile that was assigned to it, or else the default one.
//
// The next call of every process uses a change, also the next call of a run that goes on. A call that was sent already ends
// as it began. The limits of a task count all its calls, whichever model answers, so a change gives it no new calls.
//
// The model for the embedding is shown and cannot be changed here. The search index holds vectors that only this one model
// can compare, so another one needs a change of models.yaml, a restart and a rebuild of the index.

export const ModelRole = { Provider: ActorKind.Provider, Investigator: ActorKind.Investigator, Skeptic: ActorKind.Skeptic, Dream: ActorKind.Dream, Assistant: RunKind.Assistant } as const
export type ModelRole = ValueOf<typeof ModelRole>
const Role = z.enum(ModelRole)
const Count = z.int().nonnegative()
const Name = z.string().trim().min(1).max(200)
const Bytes = z.int().min(1_024).max(16 * 1024 * 1024)

export const ModelProblem = {
  // The provider has no key. Every call of the role is refused before it is sent.
  KeyMissing: "key_missing",
  // A later version of models.yaml has no such profile any more. No other one takes its place.
  ProfileMissing: "profile_missing",
  // The operator does not approve the stored address of the provider any more. Nothing is sent there.
  AddressNotApproved: "address_not_approved",
  // The profile runs a command-line tool on the server, and that tool cannot answer now.
  InstallationUnavailable: "installation_unavailable",
} as const
export type ModelProblem = ValueOf<typeof ModelProblem>
const Problem = z.enum(ModelProblem).nullable().describe("Why no call can be made. `key_missing`: the provider has no key. `profile_missing`: the assigned profile does not exist any more. `address_not_approved`: the operator does not approve the address of the provider any more. `installation_unavailable`: the profile runs a command-line tool on the server that is missing, not signed in, or not allowed here. Only the operator can correct that. Null does not say that the key works")

export const ModelProviderView = z.strictObject({
  name: Text,
  adapter: Text.describe("How the server talks to it"),
  baseUrl: Text,
  builtInBaseUrl: Text.describe("The address in models.yaml"),
  canChangeBaseUrl: z.boolean().describe("False for the provider of the embedding"),
  credential: SecretState,
})
export type ModelProviderView = z.infer<typeof ModelProviderView>

export const ModelProfileOrigin = { BuiltIn: "built_in", Changed: "changed", Added: "added" } as const
export type ModelProfileOrigin = ValueOf<typeof ModelProfileOrigin>
export const ModelProfileView = z.strictObject({
  name: Text,
  origin: z.enum(ModelProfileOrigin).describe("`built_in`: as in models.yaml. `changed`: from models.yaml, and an Admin changed a value. `added`: an Admin added it"),
  provider: Text.describe("One of `providers`. If it is none of them, it names a command-line tool on the server. An Admin can assign such a profile and not change it"),
  model: Text,
  maxRequestBytes: Count.describe("A larger request is refused before it is sent"),
  builtIn: z.strictObject({ model: Text, maxRequestBytes: Count }).nullable().describe("The values in models.yaml. Null for an added profile"),
  usedBy: z.array(Role).describe("The roles that use it now"),
})
export type ModelProfileView = z.infer<typeof ModelProfileView>

export const ModelRoleSource = { Assigned: "assigned", BuiltIn: "built_in", Default: "default" } as const
export type ModelRoleSource = ValueOf<typeof ModelRoleSource>
export const ModelRoleView = z.strictObject({
  role: Role,
  profile: Text.describe("The name of the profile that its next call uses"),
  source: z.enum(ModelRoleSource).describe("Why this one. `assigned`: an Admin assigned it. `built_in`: models.yaml assigns it. `default`: nobody did, so it follows the default profile"),
  provider: Text.nullable().describe("Null if the profile does not exist"),
  model: Text.nullable().describe("Null if the profile does not exist"),
  problem: Problem,
})
export type ModelRoleView = z.infer<typeof ModelRoleView>

export const ModelSettings = z.strictObject({
  ...settingsMeta,
  canChange: z.boolean().describe("False if the server has no SETTINGS_ENCRYPTION_KEY. Then the environment gives the keys, and every change answers `unavailable`"),
  generation: z.strictObject({ profile: Text, builtIn: Text.describe("The default in models.yaml") }).describe("The default profile, for every role that has no other one"),
  roles: z.array(ModelRoleView),
  profiles: z.array(ModelProfileView),
  unusableProfiles: z.array(z.strictObject({ name: Text, problem: Text })).describe("Profiles that cannot be assigned, with the rule that they break"),
  providers: z.array(ModelProviderView),
  embedding: z
    .strictObject({
      profile: Text,
      provider: Text.nullable().describe("Null if the model runs on the server itself. Then it needs no key and costs nothing"),
      model: Text,
      problem: Problem,
    })
    .describe("The model behind the search. It cannot be changed while the server runs, because the index would hold vectors that nothing can compare"),
  concurrentCalls: z.strictObject({ value: Count, builtIn: Count }).describe("How many calls one process sends at the same time, of all roles together"),
})
export type ModelSettings = z.infer<typeof ModelSettings>

const KEEP_KEY = "Confirms that the stored key may be sent to the new address. Without it and without a new key in the same change, a change of the address answers `invalid_input`"
const RESTORE = "Null brings the value of models.yaml back"
const APPROVED = "One of the addresses in models.yaml or in MODEL_ENDPOINT_ALLOWLIST, which only the operator sets. Any other one answers `invalid_input`, also localhost"

export const UpdateModelSettings = changeOf({
  generation: Name.nullable().optional().describe(`The default profile. ${RESTORE}`),
  roles: z.partialRecord(Role, Name.nullable()).optional().describe("The profile of each named role. Null ends the assignment. A role that is left out stays as it is"),
  profiles: z
    .record(
      Name,
      z
        .strictObject({
          provider: Name.optional().describe("Only for a profile that is added. One of `providers`"),
          model: Name.nullable().optional().describe(`As the provider names it. ${RESTORE}`),
          maxRequestBytes: Bytes.nullable().optional().describe(`${RESTORE}. The role \`provider\` sends whole documents and needs 1 MiB for the largest ones`),
        })
        .nullable(),
    )
    .optional()
    .describe("By name. A new name adds a profile and needs `provider` and `model`. Null removes an added profile, or brings a built-in one back as it was"),
  providers: z
    .record(Name, z.strictObject({ baseUrl: z.string().trim().min(1).max(2_048).nullable().describe(`${APPROVED}. ${RESTORE}`), keepKey: z.boolean().optional().describe(KEEP_KEY) }))
    .optional(),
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
// - unavailable: nothing answered within ten seconds, or the endpoint said that it is busy or broken. It proves nothing.
export const ModelCheckOutcome = { KeyMissing: "key_missing", Listed: "listed", Refused: "refused", NoList: "no_list", Moved: "moved", Unavailable: "unavailable" } as const
export type ModelCheckOutcome = ValueOf<typeof ModelCheckOutcome>

export const ModelProviderCheck = z.strictObject({
  provider: Text,
  baseUrl: Text.describe("The address that was asked"),
  key: z.enum(["stored", "proposed", "none"]).describe("Which key was sent"),
  outcome: z
    .enum(ModelCheckOutcome)
    .describe(
      [
        "`listed`: the endpoint answered with its list of models and did not refuse the key. It does not prove that the account can pay or that a model answers, and a provider that shows the list to everybody has not looked at the key.",
        "`refused`: it refused the key.",
        "`no_list`: something answered without a readable list, which proves nothing about the key.",
        "`moved`: it answered with a redirect, which is never followed.",
        "`unavailable`: nothing answered within ten seconds, or the endpoint is busy or broken.",
        "`key_missing`: there is no key, and nothing was sent.",
      ].join(" "),
    ),
  httpStatus: z.int().nullable().describe("Null if nothing answered. The words of the provider are never passed on"),
  profiles: z.array(z.strictObject({ name: Text, model: Text, isListed: z.boolean().nullable().describe("Whether the list names this model. Null without a list") })).describe("The generation profiles of this provider"),
})
export type ModelProviderCheck = z.infer<typeof ModelProviderCheck>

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

const Usd = z.number().nonnegative().max(1_000_000)
export const ModelPrice = z
  .strictObject({
    inputUsdPerMillion: Usd,
    cachedInputUsdPerMillion: Usd.nullable().describe("For the part of the input that the provider took from its cache. Null if it asks no other price for it. With a price of its own, a call whose cached tokens the provider did not report has an unknown cost"),
    outputUsdPerMillion: Usd.describe("Also for reasoning, which the output includes"),
  })
  .describe("US dollars for a million tokens, as an Admin entered them. The server knows no price of its own")
export type ModelPrice = z.infer<typeof ModelPrice>
const PricedModel = Text.describe("`<provider>/<model>`, exactly as the usage names the model that answered. It can differ from the name that was asked for")

export const ModelPrices = z.strictObject({
  ...settingsMeta,
  canChange: z.boolean().describe("As in `getModelSettings`"),
  prices: z.array(z.strictObject({ model: PricedModel, ...ModelPrice.shape })).describe("By name. Each call is estimated once, by the price of the moment in which it is made"),
  unpriced: z.array(Text).describe("The models of the present profiles that have no price. What they cost is unknown, and not 0. A model of a command-line tool on the server is not listed, because its account pays no price for each token. What its calls cost stays unknown too"),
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
    summary: "Changes the default, the roles, profiles, addresses, keys and the number of concurrent calls. The next call uses it",
    access: Access.Admin,
    body: UpdateModelSettings,
    errors: [ApiErrorCode.Conflict],
    response: ModelSettings,
  }),
  setModelCredential: operation({
    method: HttpMethod.Put,
    path: "/api/settings/models/providers/:provider/credential",
    summary: "Replaces or clears the key of one provider. The next call uses it",
    access: Access.Admin,
    params: ProviderPath,
    body: changeOf({ credential: SecretChange }),
    errors: [ApiErrorCode.Conflict],
    response: ModelSettings,
  }),
  testModelProvider: operation({
    method: HttpMethod.Post,
    path: "/api/settings/models/providers/:provider/test",
    summary: "Asks a provider for its list of models, which costs nothing and runs no model. Stores nothing and also works during a pause",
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
  resetModelSettings: operation({
    method: HttpMethod.Post,
    path: "/api/settings/models/reset",
    summary: "Brings back what models.yaml says, for everything but the keys and the prices. Added profiles are removed",
    access: Access.Admin,
    body: changeOf({ keepKeys: z.boolean().default(false).describe("Confirms that a stored key may be sent to the address in models.yaml. Only needed if the address of a provider changes with it") }),
    errors: [ApiErrorCode.Conflict],
    response: ModelSettings,
  }),
  getModelPrices: operation({
    method: HttpMethod.Get,
    path: "/api/settings/models/prices",
    summary: "The prices that the cost of a call is estimated by. None until an Admin enters one",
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

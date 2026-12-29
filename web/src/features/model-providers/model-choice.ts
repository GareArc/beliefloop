import {
  type ListedModel,
  type ModelCheckOutcome,
  type ModelNotice,
  type ModelPrice,
  type ModelProviderKind,
  ModelRole,
  type ModelSettings,
  type PaidCalls,
} from "@beliefloop/contracts/http"
import type { ApiInput } from "@/api/client"

export type ModelChange = Omit<NonNullable<ApiInput<"updateModelSettings">["body"]>, "expectedVersion" | "validateOnly">
type RoleProblem = NonNullable<ModelSettings["roles"][number]["problem"]>
export type Tone = "good" | "bad" | "unsure"

export const ROLE_LABELS: Record<ModelRole, { label: string; task: string }> = {
  provider: { label: "Reading sources", task: "Reads documents, pull requests, and conclusions" },
  investigator: { label: "Investigator", task: "Looks for differences and open questions" },
  skeptic: { label: "Skeptic", task: "Reviews each candidate finding" },
  dream: { label: "Dream", task: "Maintains and refines recorded Beliefs" },
  assistant: { label: "Assistant", task: "Answers member questions" },
}

// The server refuses a model without tools for these.
export const TOOL_ROLES: ReadonlySet<ModelRole> = new Set<ModelRole>(["investigator", "skeptic", "assistant"])

export const OUTCOME_LABELS: Record<ModelCheckOutcome, { title: string; detail: string; tone: Tone }> = {
  listed: { title: "Connected", detail: "The provider returned its model list. No model was called yet.", tone: "good" },
  refused: {
    title: "Connection refused",
    detail: "The provider rejected this API key, or the key cannot list models. Check the key or create a new one.",
    tone: "bad",
  },
  no_credit: {
    title: "Insufficient credit",
    detail: "This account or API key has no remaining balance. Add credit or raise the key's spend limit with your provider.",
    tone: "bad",
  },
  rate_limited: {
    title: "Rate limited",
    detail: "The provider asked to slow down. This does not mean the key is invalid. Try again in a minute.",
    tone: "unsure",
  },
  no_list: {
    title: "Model list unavailable",
    detail: "This provider does not expose a model list, so the key could not be verified. You can still enter a model ID manually.",
    tone: "unsure",
  },
  moved: {
    title: "Address redirected",
    detail: "The endpoint returned a redirect, which is never followed with an API key. Check the provider address.",
    tone: "bad",
  },
  unavailable: {
    title: "No response",
    detail: "The provider timed out or returned an error. Your current configuration is unchanged.",
    tone: "unsure",
  },
  key_missing: { title: "No API key", detail: "This provider requires an API key. Nothing was sent.", tone: "bad" },
}

export const PROBLEM_LABELS: Record<RoleProblem, string> = {
  key_missing: "No API key is configured for this provider.",
  profile_missing: "Assigned model is no longer configured. Choose another model.",
  address_not_approved: "This provider's address is no longer approved.",
}

export const NOTICE_LABELS: Record<ModelNotice, string> = {
  tools_unknown: "Tool support is unconfirmed for this model (required by this task).",
  output_unknown: "Structured output support is unconfirmed for this model (required by every task).",
  small_context: "Small context window — long sources or investigations may exceed the limit.",
  price_unknown: "Pricing is unknown, so usage costs cannot be estimated.",
}

const MAX_NAME = 40
function slugOf(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+|-+$/g, "")
  return slug.slice(0, MAX_NAME).replace(/-+$/, "") || "model"
}
function freeName(wanted: string, taken: Iterable<string>): string {
  const names = new Set(taken)
  if (!names.has(wanted)) return wanted
  for (let index = 2; ; index++) {
    const ending = `-${index}`
    const name = wanted.slice(0, MAX_NAME - ending.length) + ending
    if (!names.has(name)) return name
  }
}

export const providerNameFor = (settings: ModelSettings, kind: ModelProviderKind) =>
  freeName(
    kind.defaultName ?? slugOf(kind.label.replace(/\(.*\)/, "")),
    settings.providers.map(({ name }) => name),
  )

// What a model is to be used for: for every task that has no model of its own, or for some tasks alone.
export type ModelUse = { kind: "all" } | { kind: "some"; roles: ModelRole[] }

// Tasks that an Admin gave a model of their own keep it when the default changes.
export const keptRoles = (settings: ModelSettings) => settings.roles.filter(({ source }) => source === "assigned")
export const rolesOf = (settings: ModelSettings, use: ModelUse): ModelRole[] =>
  use.kind === "some" ? use.roles : settings.roles.filter(({ source }) => source !== "assigned").map(({ role }) => role)

export type EnteredLimits = NonNullable<NonNullable<NonNullable<ModelChange["profiles"]>[string]>["limits"]>

// Everything that has to be stored so that the model serves the tasks. A profile that has the same model already is used again.
export function changeFor(settings: ModelSettings, provider: string, model: string, use: ModelUse, limits?: EnteredLimits): ModelChange {
  const same = settings.profiles.filter(profile => profile.provider === provider && profile.model === model)
  const known = same[0]
  const name =
    known?.name ?? freeName(slugOf(model), [...settings.profiles.map(profile => profile.name), ...settings.unusableProfiles.map(profile => profile.name)])
  // Naming the model again reads its price and limits anew. What is built in stays untouched.
  // Reading sources needs large requests. The server derives their size from the context, but not at a built-in provider.
  const reading = settings.profiles.find(each => each.usedBy.includes(ModelRole.Provider))?.maxRequestBytes
  const isDerived = settings.providers.some(each => each.name === provider && each.origin === "added")
  const maxRequestBytes = known || isDerived || !rolesOf(settings, use).includes(ModelRole.Provider) ? undefined : reading
  const profile =
    known?.origin === "built_in" ? undefined : { ...(!known && { provider }), model, ...(maxRequestBytes && { maxRequestBytes }), ...(limits && { limits }) }
  // The default does not reach a task with a built-in model, so this one is named as well.
  // One that has the model already keeps its profile, because that can hold other settings.
  const hasIt = (role: ModelSettings["roles"][number]) => role.provider === provider && role.model === model
  const roles = use.kind === "some" ? use.roles : settings.roles.filter(role => role.source === "built_in" && !hasIt(role)).map(({ role }) => role)
  // Of several profiles with the model, reading sources takes the one for the largest requests.
  const largest = same.toSorted((one, other) => other.maxRequestBytes - one.maxRequestBytes)[0]?.name ?? name
  return {
    ...(profile && { profiles: { [name]: profile } }),
    ...(use.kind === "all" && { generation: name }),
    ...(roles.length > 0 && { roles: Object.fromEntries(roles.map(role => [role, role === ModelRole.Provider ? largest : name])) }),
  }
}

// The tasks that use one of its models.
export function usersOf(settings: ModelSettings, provider: string): ModelRole[] {
  return settings.roles.filter(role => role.provider === provider).map(({ role }) => role)
}
export const isDefaultAt = (settings: ModelSettings, provider: string) =>
  settings.profiles.some(profile => profile.name === settings.generation.profile && profile.provider === provider)

export const isSearchAt = (settings: ModelSettings, provider: string) => settings.embedding.provider === provider

// Those that can serve the search now. One without its key would only leave the index behind.
export const searchProviders = (settings: ModelSettings) =>
  settings.providers.filter(
    ({ modelTypes, needsKey, credential }) => modelTypes.includes("embedding") && (!needsKey || (credential.isSet && credential.isReadable)),
  )

// Null as long as something is missing. The built-in model is stored as no choice, so a later version can bring another one.
export function searchChangeFor({ embedding: { builtIn }, providers }: ModelSettings, provider: string, model: string, dimensions: string): ModelChange | null {
  if (!model) return null
  if (provider === builtIn.provider && model === builtIn.model) return { embedding: null }
  if (providers.find(({ name }) => name === provider)?.embeddingModels.some(known => known.model === model)) return { embedding: { provider, model } }
  return /^[1-9]\d{0,4}$/.test(dimensions) ? { embedding: { provider, model, dimensions: Number(dimensions) } } : null
}

// Removes the provider with the models that nobody uses.
export function removalOf(settings: ModelSettings, provider: string): ModelChange {
  const profiles = settings.profiles.filter(profile => profile.provider === provider && profile.origin === "added")
  return { providers: { [provider]: null }, ...(profiles.length > 0 && { profiles: Object.fromEntries(profiles.map(({ name }) => [name, null])) }) }
}

export type ModelOrder = "name" | "price"
const totalPrice = ({ price }: ListedModel) => (price ? price.inputUsdPerMillion + price.outputUsdPerMillion : Number.POSITIVE_INFINITY)
const nameOf = ({ id, name }: ListedModel) => name ?? id

// Every word has to stand in the name or the ID.
export function findModels(models: ListedModel[], query: string, order: ModelOrder = "name"): ListedModel[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const found = models.filter(({ id, name }) => words.every(word => `${id} ${name ?? ""}`.toLowerCase().includes(word)))
  return found.toSorted((one, other) => (order === "price" ? totalPrice(one) - totalPrice(other) || 0 : 0) || nameOf(one).localeCompare(nameOf(other)))
}

const dollars = (value: number) => `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`
const compactDollars = (value: number) => `$${value.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 4 })}`
// An unknown price is told as such and never as free.
export function priceText(price: ModelPrice | null): string {
  if (!price) return "Price unknown"
  const { inputUsdPerMillion: input, outputUsdPerMillion: output } = price
  return input === 0 && output === 0 ? "Free" : `${dollars(input)} in · ${dollars(output)} out per 1M tokens`
}

export function compactPriceText(price: ModelPrice | null): string {
  if (!price) return "—"
  const { inputUsdPerMillion: input, outputUsdPerMillion: output } = price
  return input === 0 && output === 0 ? "Free" : `${compactDollars(input)} / ${compactDollars(output)}`
}

const text = (value: number) => value.toLocaleString("en-US", { maximumFractionDigits: 1 })
export function tokensText(tokens: number | null): string | null {
  if (tokens === null) return null
  return tokens >= 1_000_000 ? `${text(tokens / 1_000_000)}M` : tokens >= 1_000 ? `${text(tokens / 1_000)}K` : String(tokens)
}

// Whether paid work has something to run on. A paid model for the search is enough, because it fills the index.
export const isPaidSearch = ({ embedding, providers }: ModelSettings) =>
  embedding.problem === null && providers.some(({ name, baseUrl }) => name === embedding.provider && baseUrl !== null)
export const hasTaskModel = ({ roles }: ModelSettings) => roles.some(({ problem }) => problem === null)

export const isWaitingForStart = ({ isPaused, reason }: PaidCalls, waiting: string) => isPaused && reason === waiting

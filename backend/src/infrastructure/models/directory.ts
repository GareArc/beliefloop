import { createHash } from "node:crypto"
import { CheckOutcome, type Endpoint, type EndpointCheck, isTextModel, type ModelDirectory, type ModelMetadata } from "../../modules/models"
import type { ProviderRegistry } from "./providers"

const TIME_LIMIT_MS = 10_000
const MAX_ANSWER_BYTES = 4 * 1024 * 1024
// Long enough to choose a model, short enough that a price or a new model is no surprise.
const KEPT_MS = 5 * 60_000
const MAX_KEPT = 20

type Options = { timeLimitMs?: number; now?: () => number }
type Asked = { outcome: CheckOutcome; httpStatus: number | null; body?: unknown }

// Asks providers what costs nothing: whether a key works, and which models there are. It runs no model, so it does not pass the
// gate of paid calls and also works during a pause. Never ask for anything else here.
//
// Lists are kept in this process only and belong to one address and one key, so no account sees that of another, and a new key
// begins without one. A failure is never kept.
export function createModelDirectory(providers: ProviderRegistry, { timeLimitMs = TIME_LIMIT_MS, now = Date.now }: Options = {}): ModelDirectory {
  const kept = new Map<string, { until: number; check: EndpointCheck }>()
  const keyOf = ({ adapter, baseUrl, apiKey }: Endpoint) => createHash("sha256").update(JSON.stringify([adapter, baseUrl, apiKey])).digest("hex")
  const at = () => new Date(now()).toISOString()

  async function read(endpoint: Endpoint, signal: AbortSignal): Promise<EndpointCheck> {
    const list = providers.get(endpoint.adapter)?.models
    if (!list) return { outcome: CheckOutcome.NoList, httpStatus: null, isKeyValid: null, models: null, at: at() }
    const { outcome, httpStatus, body } = await ask(endpoint, list.path, signal)
    const models = outcome === CheckOutcome.Listed ? (readBy(list.read, body)?.flatMap(sound) ?? null) : null
    if (!models) return { outcome: outcome === CheckOutcome.Listed ? CheckOutcome.NoList : outcome, httpStatus, isKeyValid: outcome === CheckOutcome.Refused ? false : null, models: null, at: at() }
    const check = { outcome, httpStatus, isKeyValid: list.needsKey && endpoint.apiKey !== null ? true : null, models, at: at() }
    const key = keyOf(endpoint)
    kept.delete(key)
    kept.set(key, { until: now() + KEPT_MS, check })
    if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!)
    return check
  }

  // One that cannot answer in text is of no use here. It stays in what is kept, so that it is not taken for an unknown one.
  const usable = (check: EndpointCheck): EndpointCheck => ({ ...check, models: check.models && check.models.filter(isTextModel) })
  async function listed(endpoint: Endpoint, isFresh = false): Promise<EndpointCheck> {
    const known = kept.get(keyOf(endpoint))
    return known && known.until > now() && !isFresh ? known.check : read(endpoint, AbortSignal.timeout(timeLimitMs))
  }

  return {
    list: async (endpoint, isFresh) => usable(await listed(endpoint, isFresh)),

    async check(endpoint) {
      const signal = AbortSignal.timeout(timeLimitMs)
      const verify = providers.get(endpoint.adapter)?.key
      if (!verify) return usable(await read(endpoint, signal))
      const { outcome, httpStatus, body } = await ask(endpoint, verify.path, signal)
      if (outcome !== CheckOutcome.Listed) return { outcome, httpStatus, isKeyValid: outcome === CheckOutcome.Refused ? false : null, models: null, at: at() }
      const key = readBy(verify.read, body)
      if (!key) return { outcome: CheckOutcome.NoList, httpStatus, isKeyValid: null, models: null, at: at() }
      const found = usable(await read(endpoint, signal))
      const isKeyValid = true
      return key.canPay === false && found.outcome === CheckOutcome.Listed ? { ...found, isKeyValid, outcome: CheckOutcome.NoCredit } : { ...found, isKeyValid }
    },

    async describe(endpoint, model) {
      if (endpoint.apiKey === null && providers.get(endpoint.adapter)?.needsKey) return null
      return (await listed(endpoint)).models?.find(({ id }) => id === model) ?? null
    },
  }

  async function ask({ adapter, baseUrl, apiKey }: Endpoint, path: string, signal: AbortSignal): Promise<Asked> {
    try {
      const headersWith = providers.get(adapter)?.headersWith ?? bearer
      const headers = { Accept: "application/json", ...(apiKey !== null && headersWith(apiKey)) }
      // A redirect would carry the key to another host.
      const response = await fetch(`${baseUrl.replace(/\/+$/, "")}${path}`, { headers, redirect: "manual", signal })
      if (response.status === 200) return { outcome: CheckOutcome.Listed, httpStatus: 200, body: await readJson(response) }
      await response.body?.cancel()
      return { outcome: outcomeOf(response.status), httpStatus: response.status }
    } catch {
      // The error can hold the address, a header or the answer, so nothing of it is told.
      return { outcome: CheckOutcome.Unavailable, httpStatus: null }
    }
  }
}

const bearer = (apiKey: string): Record<string, string> => ({ Authorization: `Bearer ${apiKey}` })

function outcomeOf(status: number): CheckOutcome {
  if (status === 401 || status === 403) return CheckOutcome.Refused
  if (status === 402) return CheckOutcome.NoCredit
  if (status === 429) return CheckOutcome.RateLimited
  if (status >= 300 && status < 400) return CheckOutcome.Moved
  return status === 408 || status >= 500 ? CheckOutcome.Unavailable : CheckOutcome.NoList
}

const MAX_ID = 200
const MAX_USD = 1_000_000
const isText = (value: string) => value.trim() !== "" && !value.includes("\0")
const isAmount = (value: number | null) => value === null || (Number.isFinite(value) && value >= 0 && value <= MAX_USD)
// One odd entry must not spoil the list, or the settings that it is stored with. What cannot be true counts as unknown, and a
// model that cannot be named is left out.
function sound(model: ModelMetadata): ModelMetadata[] {
  const { id, name, price, endsOn } = model
  if (!isText(id) || id.trim() !== id || id.length > MAX_ID) return []
  const texts = (values: string[] | null) => values && values.filter(isText)
  return [
    {
      ...model,
      name: name !== null && isText(name) ? name : null,
      inputModalities: texts(model.inputModalities),
      outputModalities: texts(model.outputModalities),
      price: price && [price.input, price.cachedInput, price.output].every(isAmount) ? price : null,
      endsOn: endsOn !== null && /^\d{4}-\d{2}-\d{2}$/.test(endsOn) ? endsOn : null,
    },
  ]
}

// A provider can write anything, so whatever its reader cannot handle is no answer.
function readBy<T>(read: (body: unknown) => T | null, body: unknown): T | null {
  try {
    return read(body)
  } catch {
    return null
  }
}

// Undefined if it is too large or no JSON.
async function readJson(response: Response): Promise<unknown> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength
    if (size > MAX_ANSWER_BYTES) return undefined
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"))
  } catch {
    return undefined
  }
}

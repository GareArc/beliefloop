import { CheckOutcome, type EndpointCheck, type EndpointChecker, type ModelMetadata } from "../../modules/models"
import type { ProviderRegistry } from "./providers"
import type { ModelList } from "./providers/provider"

const TIME_LIMIT_MS = 10_000
const MAX_ANSWER_BYTES = 4 * 1024 * 1024

const without = (outcome: CheckOutcome, httpStatus: number | null = null): EndpointCheck => ({ outcome, httpStatus, models: null })

// Asks for the list of models, which a provider offers for free. It runs no model, so it does not
// pass the gate of paid calls and also works during a pause. Never ask for anything else here.
export function createEndpointChecker(providers: ProviderRegistry, timeLimitMs = TIME_LIMIT_MS): EndpointChecker {
  return {
    async check({ adapter, baseUrl, apiKey }) {
      const list = providers.get(adapter)?.models
      if (!list) return without(CheckOutcome.NoList)
      try {
        const signal = AbortSignal.timeout(timeLimitMs)
        const headers = { Accept: "application/json", Authorization: `Bearer ${apiKey}` }
        // A redirect would carry the key to another host.
        const response = await fetch(`${baseUrl.replace(/\/+$/, "")}${list.path}`, { headers, redirect: "manual", signal })
        return await toCheck(response, list)
      } catch {
        // The error can hold the address, a header or the answer, so nothing of it is told.
        return without(CheckOutcome.Unavailable)
      }
    },
  }
}

async function toCheck(response: Response, list: ModelList): Promise<EndpointCheck> {
  const { status } = response
  if (status !== 200) {
    await response.body?.cancel()
    if (status === 401 || status === 403) return without(CheckOutcome.Refused, status)
    if (status >= 300 && status < 400) return without(CheckOutcome.Moved, status)
    return without(status === 408 || status === 429 || status >= 500 ? CheckOutcome.Unavailable : CheckOutcome.NoList, status)
  }
  const models = await readModels(response, list)
  return models ? { outcome: CheckOutcome.Listed, httpStatus: status, models } : without(CheckOutcome.NoList, status)
}

async function readModels(response: Response, list: ModelList): Promise<ModelMetadata[] | null> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength
    if (size > MAX_ANSWER_BYTES) return null
    chunks.push(chunk)
  }
  try {
    return list.read(JSON.parse(Buffer.concat(chunks).toString("utf8")))
  } catch {
    return null
  }
}

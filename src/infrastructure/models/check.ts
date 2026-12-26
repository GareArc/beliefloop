import { z } from "zod"
import { CheckOutcome, type EndpointCheck, type EndpointChecker } from "../../modules/models"

const TIME_LIMIT_MS = 10_000
const MAX_ANSWER_BYTES = 4 * 1024 * 1024
const ModelList = z.object({ data: z.array(z.object({ id: z.string() })) })

const without = (outcome: CheckOutcome, httpStatus: number | null = null): EndpointCheck => ({ outcome, httpStatus, lists: () => null })

// Asks for the list of models, which every provider that speaks this protocol offers for free. It runs no model, so it does
// not pass the gate of paid calls and also works during a pause. Never ask for anything else here.
export function createEndpointChecker(timeLimitMs = TIME_LIMIT_MS): EndpointChecker {
  return {
    async check({ baseUrl, apiKey }) {
      try {
        const signal = AbortSignal.timeout(timeLimitMs)
        const headers = { Accept: "application/json", Authorization: `Bearer ${apiKey}` }
        // A redirect would carry the key to another host.
        const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/models`, { headers, redirect: "manual", signal })
        return await toCheck(response)
      } catch {
        // The error can hold the address, a header or the answer, so nothing of it is told.
        return without(CheckOutcome.Unavailable)
      }
    },
  }
}

async function toCheck(response: Response): Promise<EndpointCheck> {
  const { status } = response
  if (status !== 200) {
    await response.body?.cancel()
    if (status === 401 || status === 403) return without(CheckOutcome.Refused, status)
    if (status >= 300 && status < 400) return without(CheckOutcome.Moved, status)
    return without(status === 408 || status === 429 || status >= 500 ? CheckOutcome.Unavailable : CheckOutcome.NoList, status)
  }
  const names = await readNames(response)
  return names ? { outcome: CheckOutcome.Listed, httpStatus: status, lists: model => names.has(model) } : without(CheckOutcome.NoList, status)
}

async function readNames(response: Response): Promise<Set<string> | null> {
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength
    if (size > MAX_ANSWER_BYTES) return null
    chunks.push(chunk)
  }
  try {
    return new Set(ModelList.parse(JSON.parse(Buffer.concat(chunks).toString("utf8"))).data.map(({ id }) => id))
  } catch {
    return null
  }
}

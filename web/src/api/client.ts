import { z } from "zod"

const ComponentReadiness = z.object({
  ready: z.boolean(),
  reason: z.string().optional(),
})

export const ReadinessReport = z.object({
  ready: z.boolean(),
  core: ComponentReadiness.optional(),
  memory: ComponentReadiness.optional(),
})
export type ReadinessReport = z.infer<typeof ReadinessReport>

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
    this.name = "HttpError"
  }
}

export async function fetchJson<T>(url: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { Accept: "application/json", ...init?.headers },
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new HttpError(response.status, `Request to ${url} failed with status ${response.status}`)
  }
  return schema.parse(payload)
}

// `/readyz` returns structured JSON for both 200 (ready) and 503 (degraded).
export async function fetchReadiness(signal?: AbortSignal): Promise<{ status: number; report: ReadinessReport }> {
  const response = await fetch("/readyz", { signal, headers: { Accept: "application/json" } })
  const payload: unknown = await response.json()
  return { status: response.status, report: ReadinessReport.parse(payload) }
}

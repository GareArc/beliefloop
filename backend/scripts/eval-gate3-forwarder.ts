// Stands on this machine between the application and the model vendor, for the Gate 3 runner only. It changes no request.
// - Providers get the answer that another state already got for the identical request, so every state of one repetition
//   admits the same drafts and only the feedback can differ. The n-th identical request of a state gets the n-th answer,
//   so a retry inside a state is still asked for real.
// - It counts the calls of each state without the help of Trace.
import { createHash } from "node:crypto"
import { ActorKind } from "@beliefloop/contracts"

type Profile = { adapter: string; baseUrl?: string } & Record<string, unknown>
type ModelsFile = { profiles: Record<string, Profile>; generation: string; roles?: Record<string, string> } & Record<string, unknown>
type Answer = { status: number; body: string; headers: Record<string, string> }

export type ForwardedCall = {
  state: string
  profile: string
  model: string | null
  status: number
  // Another state had asked the same, so the vendor was not asked again.
  reused: boolean
  // Null if the vendor reported none.
  totalTokens: number | null
  ms: number
}
export type Forwarder = {
  // The same models.yaml, with every remote profile pointing here.
  modelConfigFor(state: string): string
  calls: ForwardedCall[]
  // Calls that the vendor has not answered yet. What they use is unknown if the run ends now.
  underWay(): number
  // The first refusal that no retry can mend. From then on nothing reaches the vendor any more.
  refusal(): Refusal | null
  stop(): Promise<void>
}
export type Refusal = { status: number; at: string }

const LOCAL = "transformers"
const DEFAULT_URLS: Record<string, string> = { deepseek: "https://api.deepseek.com" }
const KEPT_HEADERS = ["content-type", "retry-after"]
// The key is not accepted, or the account cannot pay.
const REFUSALS = [401, 402]

export function startForwarder(modelsYaml: string): Forwarder {
  const file = Bun.YAML.parse(modelsYaml) as ModelsFile
  const remote = Object.entries(file.profiles).filter(([, { adapter }]) => adapter !== LOCAL)
  // Providers get a profile of their own, or their answers could reach a role that judges.
  const extraction = `${file.roles?.[ActorKind.Provider] ?? file.generation}-of-providers`
  const extractionProfile = file.profiles[file.roles?.[ActorKind.Provider] ?? file.generation]!
  const profiles = new Map([...remote, [extraction, extractionProfile] as const])
  const upstreamOf = (name: string) => {
    const { adapter, baseUrl } = profiles.get(name)!
    const url = baseUrl ?? DEFAULT_URLS[adapter]
    if (!url) throw new Error(`The profile ${name} names no URL`)
    return url.replace(/\/$/, "")
  }
  const calls: ForwardedCall[] = []
  const answers = new Map<string, Promise<Answer>[]>()
  const asked = new Map<string, number>()
  let refusal: Refusal | null = null
  let underWay = 0

  async function ask(url: string, request: Request, body: string, signal?: AbortSignal): Promise<Answer> {
    const headers = { "content-type": "application/json", authorization: request.headers.get("authorization") ?? "" }
    underWay += 1
    try {
      const response = await fetch(url, { method: request.method, headers, body, signal, redirect: "manual" })
      const kept = KEPT_HEADERS.flatMap(name => (response.headers.has(name) ? [[name, response.headers.get(name)!]] : []))
      return { status: response.status, body: await response.text(), headers: Object.fromEntries(kept) }
    } finally {
      underWay -= 1
    }
  }

  // The failed answers are not kept: a state that comes later would wait for an outage that is over.
  async function share(state: string, key: string, send: () => Promise<Answer>): Promise<{ answer: Answer; reused: boolean }> {
    const known = answers.get(key) ?? []
    answers.set(key, known)
    const own = `${state} ${key}`
    const position = asked.get(own) ?? 0
    asked.set(own, position + 1)
    const reused = position < known.length
    if (!reused) known.push(send())
    const pending = known[position]!
    const failed = () => {
      if (known.includes(pending)) known.splice(known.indexOf(pending), 1)
      asked.set(own, (asked.get(own) ?? 1) - 1)
    }
    try {
      const answer = await pending
      if (answer.status !== 200) failed()
      return { answer, reused }
    } catch (error) {
      failed()
      throw error
    }
  }

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request, self) {
      // One answer can take minutes.
      self.timeout(request, 0)
      const [state = "", profile = "", ...rest] = new URL(request.url).pathname.slice(1).split("/")
      if (!profiles.has(profile)) return new Response(null, { status: 404 })
      if (refusal) return new Response(null, { status: refusal.status })
      const url = `${upstreamOf(profile)}/${rest.join("/")}`
      const body = await request.text()
      const started = performance.now()
      const isShared = profile === extraction
      const note = (status: number, reused: boolean, answer?: Answer) => {
        const { model = null, usage } = answer ? readable(answer.body) : {}
        calls.push({ state, profile, model, status, reused, totalTokens: usage?.total_tokens ?? null, ms: Math.round(performance.now() - started) })
      }
      try {
        const key = createHash("sha256").update(body).digest("hex")
        const { answer, reused } = isShared
          ? await share(state, key, () => ask(url, request, body))
          : { answer: await ask(url, request, body, request.signal), reused: false }
        note(answer.status, reused, answer)
        if (REFUSALS.includes(answer.status)) refusal ??= { status: answer.status, at: new Date().toISOString() }
        return new Response(answer.body, { status: answer.status, headers: answer.headers })
      } catch {
        note(502, false)
        return new Response(null, { status: 502 })
      }
    },
  })

  return {
    modelConfigFor(state) {
      const pointed = Object.fromEntries(
        [...profiles].map(([name, profile]) => [
          name,
          // One provider name stands for one address, and the Providers have an address of their own.
          { ...profile, ...(name === extraction && { provider: `${profile.provider ?? profile.adapter}-of-providers` }), baseUrl: `http://127.0.0.1:${server.port}/${state}/${name}` },
        ]),
      )
      // JSON is YAML.
      return JSON.stringify({ ...file, profiles: { ...file.profiles, ...pointed }, roles: { ...file.roles, [ActorKind.Provider]: extraction } })
    },
    calls,
    underWay: () => underWay,
    refusal: () => refusal,
    stop: () => server.stop(true),
  }
}

function readable(body: string): { model?: string; usage?: { total_tokens?: number } } {
  try {
    return JSON.parse(body) ?? {}
  } catch {
    return {}
  }
}

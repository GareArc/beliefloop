import { createHash } from "node:crypto"
import {
  type CallScope,
  type EmbeddingModel,
  type ModelUsage,
  OperationError,
  OperationErrorCode,
  type RunScope,
  type VectorSpace,
} from "@beliefloop/contracts"
import {
  type CallSlots,
  callWithRetries,
  chargedModel,
  type Failure,
  paidFetch,
  type Reply,
  ReportedName,
  throwIfStopped,
} from "./calls"
import type { PaidCallGate } from "../../shared/paid-calls"
import { addressOf, type EmbeddingProfile, type ModelSettings } from "../../modules/models"
import type { RemoteEmbeddingPart, SdkEmbeddingModel } from "./providers/provider"
import { normalizeUsage } from "./providers/usage"

export const EMBED = "model.embed"
// Of one request. Nobody else limits a request of the index, and one that never ends would stop the index for good.
const REQUEST_LIMIT_MS = 60_000

type RemoteEmbeddingProfile = EmbeddingProfile & { baseUrl: string }
// The address belongs to the space, because a server at another one can answer to the same names with other vectors. Its digest
// is enough to tell them apart.
export function remoteSpace({ provider, baseUrl, model, dimensions }: RemoteEmbeddingProfile): VectorSpace {
  return {
    backend: `${provider}@${createHash("sha256").update(addressOf(baseUrl)).digest("hex").slice(0, 12)}`,
    model,
    modelRevision: null,
    dimensions,
    pooling: "not reported",
    normalized: true,
    preprocessing: "none",
  }
}

export function checkSize(texts: string[], maxRequestBytes: number): void {
  if (Buffer.byteLength(JSON.stringify(texts)) > maxRequestBytes) {
    throw new OperationError(OperationErrorCode.InvalidInput, "Too much text for one embedding request")
  }
}

export function runOf(scope: CallScope): Partial<RunScope> {
  return "outsideRun" in scope ? { signal: scope.signal } : scope
}

const reject = (code: OperationErrorCode, message: string): { failure: Failure } => ({
  failure: { error: new OperationError(code, message), transient: false },
})

// An embedding has no output tokens, and vendors leave that counter out.
const readUsage = (usage: unknown) => ({ usage: normalizeUsage({ completion_tokens: 0, ...(usage as object | undefined) }) })

type Binding = () => Promise<Pick<Awaited<ReturnType<ModelSettings["embeddingBinding"]>>, "apiKey" | "priceOf">>

// A caller who sends no more than `maxTexts` at a time makes one physical call, and keeps what earlier ones brought.
export type RemoteEmbedding = EmbeddingModel & { maxTexts: number }

// `bindingNow` is asked again for every physical call. The rest of the profile is fixed, because vectors of another model or
// endpoint are not comparable.
export function createRemoteEmbedding(profile: RemoteEmbeddingProfile, { connect, maxTexts }: RemoteEmbeddingPart, bindingNow: Binding, slots: CallSlots, gate: PaidCallGate, limitMs = REQUEST_LIMIT_MS): RemoteEmbedding {
  const { provider: name, baseUrl, model, maxRequestBytes } = profile
  const space = remoteSpace(profile)

  const send = async (sdkModel: SdkEmbeddingModel, texts: string[], abortSignal?: AbortSignal): Promise<Reply<number[][]>> => {
    // The SDK's `embedMany` throws the usage away when the vendor returns the wrong number of vectors.
    const { embeddings, response } = await sdkModel.doEmbed({ values: texts, abortSignal })
    const body = response?.body as { usage?: unknown; model?: unknown; data: { index?: unknown }[] }
    const inOrder = body.data.every(({ index }, position) => (index ?? position) === position)
    return {
      charge: { model: chargedModel(profile, body.model), ...readUsage(body.usage) },
      ...checkVectors(inOrder ? embeddings.map(normalize) : [], texts.length, space),
      ...checkModel(body.model, model),
    }
  }

  function embedPart(texts: string[], { signal: stop, trace, allowance }: Partial<RunScope>) {
    const call = { operation: EMBED, provider: name, model, profile: profile.name, purpose: null, input: { texts } }
    return callWithRetries(slots, stop, async () => {
      const { apiKey, priceOf } = await bindingNow()
      const sdkModel = connect({ provider: name, baseUrl, apiKey, model, fetch: paidFetch(gate) })
      const signal = AbortSignal.any([AbortSignal.timeout(limitMs), ...(stop ? [stop] : [])])
      return { ...call, priceOf, send: () => send(sdkModel, texts, signal), readUsage, signal, trace, allowance, gate }
    })
  }

  return {
    space,
    maxTexts,
    async embed(texts, scope) {
      const run = runOf(scope)
      throwIfStopped(run.signal)
      const parts = Array.from({ length: Math.ceil(texts.length / maxTexts) }, (_, part) => texts.slice(part * maxTexts, (part + 1) * maxTexts))
      for (const part of parts) checkSize(part, maxRequestBytes)
      const vectors: number[][] = []
      const usages: (ModelUsage | null)[] = []
      for (const part of parts) {
        const { value, charge } = await embedPart(part, run)
        vectors.push(...value)
        usages.push(charge.usage)
      }
      return { vectors, usage: sumOf(usages) }
    },
  }
}

// Unknown as soon as one call did not say what it used.
function sumOf([first = null, ...others]: (ModelUsage | null)[]): ModelUsage | null {
  return others.reduce((sum, usage) => {
    if (!sum || !usage) return null
    const add = (field: "cachedInputTokens" | "reasoningTokens") => (sum[field] === null || usage[field] === null ? null : sum[field] + usage[field])
    return { inputTokens: sum.inputTokens + usage.inputTokens, cachedInputTokens: add("cachedInputTokens"), outputTokens: sum.outputTokens + usage.outputTokens, reasoningTokens: add("reasoningTokens"), totalTokens: sum.totalTokens + usage.totalTokens }
  }, first)
}

function normalize(vector: number[]): number[] {
  const length = Math.hypot(...vector)
  return vector.map(value => value / length)
}

// Vectors of another model are not comparable, so no alias is accepted. A missing name is not a contradiction.
function checkModel(reported: unknown, configured: string): { failure?: Failure } {
  if (reported === undefined || reported === configured) return {}
  return ReportedName.safeParse(reported).success
    ? reject(OperationErrorCode.Misconfigured, "The provider answered with another embedding model than the configured one")
    : reject(OperationErrorCode.MalformedOutput, "The provider gave an unreadable model name")
}

const UNIT_LENGTH_TOLERANCE = 1e-3

// A vector that is zero, not finite or too large to normalize does not have length one.
export function checkVectors(vectors: number[][], count: number, { dimensions }: VectorSpace) {
  const output = { count: vectors.length, dimensions: vectors[0]?.length ?? 0 }
  const isUnit = (vector: number[]) => Math.abs(Math.hypot(...vector) - 1) < UNIT_LENGTH_TOLERANCE
  if (vectors.length === count && vectors.every(vector => vector.length === dimensions && isUnit(vector))) {
    return { output, value: vectors }
  }
  const message = `The model did not return ${count} usable vectors of ${dimensions} dimensions in order`
  return { output, ...reject(OperationErrorCode.MalformedOutput, message) }
}

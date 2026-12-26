import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import type { FeatureExtractionPipeline } from "@huggingface/transformers"
import {
  type CallScope,
  type EmbeddingModel,
  OperationError,
  OperationErrorCode,
  type RunScope,
  type VectorSpace,
} from "../../../contracts"
import {
  callOnce,
  type CallSlots,
  callWithRetries,
  chargedModel,
  type Failure,
  paidFetch,
  type Reply,
  ReportedName,
  throwIfStopped,
  untilStopped,
} from "./calls"
import { OPEN_GATE, type PaidCallGate } from "../../shared/paid-calls"
import { LOCAL_MODELS, type LocalEmbeddingProfile, type RemoteEmbeddingProfile } from "../../modules/models"
import { normalizeUsage } from "./usage"

const OPERATION = "model.embed"
const LOCAL_PROVIDER = "transformers.js"

// Says from the model that a call recorded whether this machine did the work. No configured provider has a dot in its
// name, so a profile cannot pass for one.
export const runsLocally = (model: string) => model.startsWith(`${LOCAL_PROVIDER}/`)

export function remoteSpace({ provider, model, dimensions }: RemoteEmbeddingProfile): VectorSpace {
  return {
    backend: provider,
    model,
    modelRevision: null,
    dimensions,
    pooling: "not reported",
    normalized: true,
    preprocessing: "none",
  }
}

function checkSize(texts: string[], maxRequestBytes: number, maxTexts = Infinity): void {
  if (texts.length > maxTexts || Buffer.byteLength(JSON.stringify(texts)) > maxRequestBytes) {
    throw new OperationError(OperationErrorCode.InvalidInput, "Too much text for one embedding request")
  }
}

function runOf(scope: CallScope): Partial<RunScope> {
  return "outsideRun" in scope ? { signal: scope.signal } : scope
}

const reject = (code: OperationErrorCode, message: string): { failure: Failure } => ({
  failure: { error: new OperationError(code, message), transient: false },
})

// An embedding has no output tokens, and vendors leave that counter out.
const readUsage = (usage: unknown) => normalizeUsage({ completion_tokens: 0, ...(usage as object | undefined) })

// One request per `embed`, so the caller chooses the batch size. `keyNow` is asked again for every physical call. The rest of
// the profile is fixed, because vectors of another model or endpoint are not comparable.
export function createRemoteEmbedding(profile: RemoteEmbeddingProfile, keyNow: () => Promise<string>, slots: CallSlots, gate: PaidCallGate): EmbeddingModel {
  const { provider: name, baseUrl: baseURL, model, maxRequestBytes } = profile
  const space = remoteSpace(profile)
  const modelWith = (apiKey: string) => createOpenAICompatible({ name, apiKey, baseURL, fetch: paidFetch(gate) }).embeddingModel(model)

  const send = async (sdkModel: ReturnType<typeof modelWith>, texts: string[], abortSignal?: AbortSignal): Promise<Reply<number[][]>> => {
    // The SDK's `embedMany` throws the usage away when the vendor returns the wrong number of vectors.
    const { embeddings, response } = await sdkModel.doEmbed({ values: texts, abortSignal })
    const body = response?.body as { usage?: unknown; model?: unknown; data: { index?: unknown }[] }
    const inOrder = body.data.every(({ index }, position) => (index ?? position) === position)
    return {
      charge: { model: chargedModel(profile, body.model), usage: readUsage(body.usage) },
      ...checkVectors(inOrder ? embeddings.map(normalize) : [], texts.length, space),
      ...checkModel(body.model, model),
    }
  }

  return {
    space,
    async embed(texts, scope) {
      const { signal, trace, allowance } = runOf(scope)
      throwIfStopped(signal)
      if (texts.length === 0) return { vectors: [], usage: null }
      checkSize(texts, maxRequestBytes, await modelWith("").maxEmbeddingsPerCall)
      const call = { operation: OPERATION, provider: name, model, profile: profile.name, purpose: null, input: { texts } }
      const { value, charge } = await callWithRetries(slots, signal, async () => {
        const sdkModel = modelWith(await keyNow())
        return { ...call, send: () => send(sdkModel, texts, signal), readUsage, signal, trace, allowance, gate }
      })
      return { vectors: value, usage: charge.usage }
    },
  }
}

export type LocalEmbedding = EmbeddingModel & { close(): Promise<void> }

// Runs on this machine's CPU and takes no call slot, so slow vendor calls cannot hold up a local search.
export function createLocalEmbedding({ name, model, maxRequestBytes }: LocalEmbeddingProfile): LocalEmbedding {
  const { revision, weights, dimensions, pooling, prefix, maxTokens } = LOCAL_MODELS[model]
  const space: VectorSpace = {
    backend: `${LOCAL_PROVIDER}/${weights}`,
    model,
    modelRevision: revision,
    dimensions,
    pooling,
    normalized: true,
    preprocessing: `prefix "${prefix}", cut at ${maxTokens} tokens`,
  }

  let loading: Promise<FeatureExtractionPipeline> | undefined
  const load = () => {
    loading ??= import("@huggingface/transformers")
      .then(({ env, LogLevel, pipeline }) => {
        // When a run fails, the library prints the input it was given.
        env.logLevel = LogLevel.NONE
        return pipeline("feature-extraction", model, { dtype: weights, device: "cpu", revision })
      })
      .catch(() => {
        loading = undefined
        throw new OperationError(OperationErrorCode.Unavailable, "The local model could not be downloaded or loaded")
      })
    return loading
  }

  const send = async (texts: string[], signal?: AbortSignal): Promise<Reply<number[][]>> => {
    const extract = await untilStopped(load(), signal)
    const vectors: number[][] = []
    // One text at a time: quantized weights give a text a slightly different vector depending on its batch.
    for (const text of texts) {
      const output = await extract(prefix + text, { pooling, normalize: true })
      // A running extraction cannot be interrupted, so the signal may have aborted during it.
      throwIfStopped(signal)
      vectors.push(...(output.tolist() as number[][]))
    }
    return { charge: { model: `${LOCAL_PROVIDER}/${model}`, usage: null }, ...checkVectors(vectors, texts.length, space) }
  }

  const running = new Set<Promise<unknown>>()
  let closing: Promise<void> | undefined
  const dispose = async () => {
    await Promise.allSettled(running)
    const extract = await loading?.catch(() => undefined)
    await extract?.dispose()
  }

  return {
    space,
    async embed(texts, scope) {
      const { signal, trace } = runOf(scope)
      throwIfStopped(signal)
      if (closing) throw new OperationError(OperationErrorCode.Cancelled, "The local model is closed")
      if (texts.length === 0) return { vectors: [], usage: null }
      checkSize(texts, maxRequestBytes)
      // No allowance: this machine does the work, and nobody charges for it.
      const call = { operation: OPERATION, provider: LOCAL_PROVIDER, model, profile: name, purpose: null, input: { texts } }
      const run = callOnce({ ...call, send: () => send(texts, signal), readUsage: () => null, signal, trace, gate: OPEN_GATE }, 1)
      running.add(run)
      try {
        const outcome = await run
        if ("failure" in outcome) throw outcome.failure.error
        return { vectors: outcome.value, usage: null }
      } finally {
        running.delete(run)
      }
    },
    close: () => (closing ??= dispose()),
  }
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
function checkVectors(vectors: number[][], count: number, { dimensions }: VectorSpace) {
  const output = { count: vectors.length, dimensions: vectors[0]?.length ?? 0 }
  const isUnit = (vector: number[]) => Math.abs(Math.hypot(...vector) - 1) < UNIT_LENGTH_TOLERANCE
  if (vectors.length === count && vectors.every(vector => vector.length === dimensions && isUnit(vector))) {
    return { output, value: vectors }
  }
  const message = `The model did not return ${count} usable vectors of ${dimensions} dimensions in order`
  return { output, ...reject(OperationErrorCode.MalformedOutput, message) }
}

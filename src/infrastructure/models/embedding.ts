import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import type { FeatureExtractionPipeline } from "@huggingface/transformers"
import { z } from "zod"
import {
  type EmbeddingModel,
  OperationError,
  OperationErrorCode,
  Text,
  type VectorSpace,
} from "../../../contracts"
import {
  callOnce,
  type CallSlots,
  callWithRetries,
  fetchWithoutRedirects as fetch,
  type Reply,
  throwIfStopped,
  untilStopped,
} from "./calls"
import type { LocalEmbeddingProfile, RemoteEmbeddingProfile } from "./config"
import { LOCAL_MODELS } from "./local-models"
import { normalizeUsage } from "./usage"

const OPERATION = "model.embed"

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

const NamedModel = z.object({ model: Text })
// An embedding has no output tokens, and vendors leave that counter out.
const readUsage = (usage: unknown) => normalizeUsage({ completion_tokens: 0, ...(usage as object | undefined) })

// One request per `embed`, so the caller chooses the batch size.
export function createRemoteEmbedding(profile: RemoteEmbeddingProfile, apiKey: string, slots: CallSlots): EmbeddingModel {
  const { provider: name, baseUrl: baseURL, model, maxRequestBytes } = profile
  const space = remoteSpace(profile)
  const sdkModel = createOpenAICompatible({ name, apiKey, baseURL, fetch }).embeddingModel(model)

  const send = async (texts: string[], abortSignal?: AbortSignal): Promise<Reply<number[][]>> => {
    // The SDK's `embedMany` throws the usage away when the vendor returns the wrong number of vectors.
    const { embeddings, response } = await sdkModel.doEmbed({ values: texts, abortSignal })
    const body = response?.body as { usage?: unknown; data: { index?: unknown }[] }
    const named = NamedModel.safeParse(body).data
    const charge = { model: `${name}/${named?.model ?? model}`, usage: readUsage(body.usage) }
    const inOrder = body.data.every(({ index }, position) => (index ?? position) === position)
    return { charge, ...checkVectors(inOrder ? embeddings.map(normalize) : [], texts.length, space) }
  }

  return {
    space,
    async embed(texts, { signal, trace } = {}) {
      throwIfStopped(signal)
      if (texts.length === 0) return { vectors: [], usage: null }
      checkSize(texts, maxRequestBytes, await sdkModel.maxEmbeddingsPerCall)
      const call = { operation: OPERATION, model: `${name}/${model}`, input: { profile: profile.name, texts } }
      const { value, charge } = await callWithRetries(slots, { ...call, send: () => send(texts, signal), readUsage, signal, trace })
      return { vectors: value, usage: charge.usage }
    },
  }
}

export type LocalEmbedding = EmbeddingModel & { close(): Promise<void> }

// Runs on this machine's CPU and takes no call slot, so slow vendor calls cannot hold up a local search.
export function createLocalEmbedding({ name, model, maxRequestBytes }: LocalEmbeddingProfile): LocalEmbedding {
  const { revision, weights, dimensions, pooling, prefix, maxTokens } = LOCAL_MODELS[model]
  const space: VectorSpace = {
    backend: `transformers.js/${weights}`,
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
      throwIfStopped(signal)
      const output = await extract(prefix + text, { pooling, normalize: true })
      vectors.push(...(output.tolist() as number[][]))
    }
    return { charge: { model: `transformers.js/${model}`, usage: null }, ...checkVectors(vectors, texts.length, space) }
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
    async embed(texts, { signal, trace } = {}) {
      throwIfStopped(signal)
      if (closing) throw new OperationError(OperationErrorCode.Cancelled, "The local model is closed")
      if (texts.length === 0) return { vectors: [], usage: null }
      checkSize(texts, maxRequestBytes)
      const call = { operation: OPERATION, model: `transformers.js/${model}`, input: { profile: name, texts } }
      const run = callOnce({ ...call, send: () => send(texts, signal), readUsage: () => null, signal, trace }, 1)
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

const UNIT_LENGTH_TOLERANCE = 1e-3

// A vector that is zero, not finite or too large to normalize does not have length one.
function checkVectors(vectors: number[][], count: number, { dimensions }: VectorSpace) {
  const output = { count: vectors.length, dimensions: vectors[0]?.length ?? 0 }
  const isUnit = (vector: number[]) => Math.abs(Math.hypot(...vector) - 1) < UNIT_LENGTH_TOLERANCE
  if (vectors.length === count && vectors.every(vector => vector.length === dimensions && isUnit(vector))) {
    return { output, value: vectors }
  }
  const message = `The model did not return ${count} usable vectors of ${dimensions} dimensions in order`
  return { output, failure: { error: new OperationError(OperationErrorCode.MalformedOutput, message), transient: false } }
}

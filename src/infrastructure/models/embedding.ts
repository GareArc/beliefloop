import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import type { FeatureExtractionPipeline } from "@huggingface/transformers"
import { embedMany } from "ai"
import { z } from "zod"
import {
  type EmbeddingModel,
  ModelUsage,
  OperationError,
  OperationErrorCode,
  Text,
  type VectorSpace,
} from "../../../contracts"
import { callOnce, type CallSlots, callWithRetries, type Reply, throwIfStopped, untilStopped } from "./calls"
import type { LocalEmbeddingProfile, RemoteEmbeddingProfile } from "./config"
import { LOCAL_MODELS } from "./local-models"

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

const VendorBody = z.object({ model: Text.optional(), data: z.array(z.object({ index: z.int().optional() })) })

// One request per `embed`, so the caller chooses the batch size.
export function createRemoteEmbedding(profile: RemoteEmbeddingProfile, apiKey: string, slots: CallSlots): EmbeddingModel {
  const { provider: name, baseUrl: baseURL, model, maxRequestBytes } = profile
  const space = remoteSpace(profile)
  const sdkModel = createOpenAICompatible({ name, apiKey, baseURL }).embeddingModel(model)

  const send = async (texts: string[], abortSignal?: AbortSignal): Promise<Reply<number[][]>> => {
    const answer = await embedMany({
      model: sdkModel,
      values: texts,
      maxRetries: 0,
      abortSignal,
      telemetry: { isEnabled: false },
    })
    const body = VendorBody.safeParse(answer.responses?.[0]?.body).data
    const tokens = answer.usage.tokens
    const usage = ModelUsage.safeParse({
      inputTokens: tokens,
      cachedInputTokens: null,
      outputTokens: 0,
      reasoningTokens: null,
      totalTokens: tokens,
    })
    const charge = { model: `${name}/${body?.model ?? model}`, usage: usage.success ? usage.data : null }
    const inOrder = body?.data.every(({ index }, position) => index === undefined || index === position) ?? true
    return { charge, ...checkVectors(inOrder ? answer.embeddings.map(normalize) : [], texts.length, space) }
  }

  return {
    space,
    async embed(texts, { signal, trace } = {}) {
      throwIfStopped(signal)
      if (texts.length === 0) return { vectors: [], usage: null }
      checkSize(texts, maxRequestBytes, await sdkModel.maxEmbeddingsPerCall)
      const call = { operation: OPERATION, model: `${name}/${model}`, input: { profile: profile.name, texts } }
      const { value, charge } = await callWithRetries(slots, { ...call, send: () => send(texts, signal), signal, trace })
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
      .then(({ pipeline }) => pipeline("feature-extraction", model, { dtype: weights, device: "cpu", revision }))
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

  return {
    space,
    async embed(texts, { signal, trace } = {}) {
      throwIfStopped(signal)
      if (texts.length === 0) return { vectors: [], usage: null }
      checkSize(texts, maxRequestBytes)
      const call = { operation: OPERATION, model: `transformers.js/${model}`, input: { profile: name, texts } }
      const outcome = await callOnce({ ...call, send: () => send(texts, signal), signal, trace }, 1)
      if ("failure" in outcome) throw outcome.failure.error
      return { vectors: outcome.value, usage: null }
    },
    async close() {
      await (await loading)?.dispose()
    },
  }
}

function normalize(vector: number[]): number[] {
  const length = Math.hypot(...vector)
  return vector.map(value => value / length)
}

// A zero vector has no direction. Normalizing it gives NaN, so it is rejected here too.
function checkVectors(vectors: number[][], count: number, { dimensions }: VectorSpace) {
  const output = { count: vectors.length, dimensions: vectors[0]?.length ?? 0 }
  if (
    vectors.length === count &&
    vectors.every(vector => vector.length === dimensions && vector.every(Number.isFinite))
  ) {
    return { output, value: vectors }
  }
  const message = `The model did not return ${count} finite vectors of ${dimensions} dimensions in order`
  return { output, failure: { error: new OperationError(OperationErrorCode.MalformedOutput, message), transient: false } }
}

import type { FeatureExtractionPipeline } from "@huggingface/transformers"
import { type EmbeddingModel, OperationError, OperationErrorCode, type VectorSpace } from "@beliefloop/contracts"
import { type EmbeddingProfile, LOCAL_MODELS, LOCAL_PROVIDER, type LocalModelName } from "../../modules/models"
import { OPEN_GATE } from "../../shared/paid-calls"
import { callOnce, type Reply, throwIfStopped, untilStopped } from "./calls"
import { checkSize, checkVectors, EMBED, runOf } from "./embedding"

export type LocalEmbedding = EmbeddingModel & { close(): Promise<void> }
// Runs on this machine's CPU and takes no call slot, so slow vendor calls cannot hold up a local search.
export function createLocalEmbedding({ name, model, maxRequestBytes }: EmbeddingProfile): LocalEmbedding {
  const { revision, weights, dimensions, pooling, prefix, maxTokens } = LOCAL_MODELS[model as LocalModelName]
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
      const call = { operation: EMBED, provider: LOCAL_PROVIDER, model, profile: name, purpose: null, input: { texts } }
      const run = callOnce({ ...call, send: () => send(texts, signal), readUsage: () => ({ usage: null }), signal, trace, gate: OPEN_GATE }, 1)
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

import {
  type AdmissionResult,
  AdmissionStatus,
  type CanonicalReader,
  type ExecutionContext,
  type LifecycleManager,
  type MutationBatch,
  type MutationResult,
  MutationStatus,
  MutationType,
  OperationError,
  OperationErrorCode,
  type PreparedIngestion,
  type PreparedSource,
  ReadStatus,
} from "@beliefloop/contracts"
import { tracedCall } from "../trace"

export type AdmissionPorts = {
  lifecycle: LifecycleManager & Pick<CanonicalReader, "readSource">
  // Total commit attempts of one prepared payload, the first included.
  attempts: number
  retryDelayMs: number
}

const UNCERTAIN: ReadonlySet<OperationErrorCode> = new Set([OperationErrorCode.Unavailable, OperationErrorCode.Timeout])

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, index) => byte === b[index])

function pause(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop)
      resolve()
    }, ms)
    const stop = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener("abort", stop, { once: true })
  })
}

// Settles one delivery by its operation ID, without a model call. A commit made earlier is the result if it holds the
// same capture. The same operation ID with other bytes is a changed replay, and it is rejected.
export async function recover(
  { lifecycle }: Pick<AdmissionPorts, "lifecycle">,
  capture: PreparedSource,
  context: ExecutionContext,
): Promise<AdmissionResult | null> {
  const operationId = context.taskId
  const found = await tracedCall(context.trace, "lifecycle.find_commit", { operationId }, () =>
    lifecycle.findCommit(operationId),
  )
  if (found.result.status === ReadStatus.NotFound) return null
  const ref = { source_id: capture.source.id }
  const stored = await tracedCall(context.trace, "lifecycle.read_source", { ref }, () => lifecycle.readSource(ref))
  if (stored.result.status === ReadStatus.Ok && sameBytes(stored.result.value.bytes, capture.bytes)) {
    return { status: AdmissionStatus.Admitted, commit: found.result.value, sources: [ref] }
  }
  return { status: AdmissionStatus.Rejected, rejection: { status: MutationStatus.IdempotencyMismatch, operation_id: operationId } }
}

// One atomic create-only batch under the operation ID of the run's task. An uncertain write is retried with the same
// operation ID and the same payload, then looked up. Nothing is written for an empty result.
export async function admit(
  ports: AdmissionPorts,
  prepared: PreparedIngestion,
  context: ExecutionContext,
): Promise<AdmissionResult> {
  const { lifecycle, attempts, retryDelayMs } = ports
  if (prepared.drafts.length === 0) return { status: AdmissionStatus.Empty }
  const batch: MutationBatch = {
    operation_id: context.taskId,
    actor: context.actor,
    causes: context.causes,
    sources: prepared.sources,
    mutations: prepared.drafts.map(draft => ({ type: MutationType.Create, draft })),
  }
  const admitted = (result: Extract<MutationResult, { status: "committed" }>): AdmissionResult => ({
    status: AdmissionStatus.Admitted,
    commit: result.commit,
    sources: prepared.sources.map(({ source }) => ({ source_id: source.id })),
  })

  let uncertain: OperationError | null = null
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (attempt > 1) await pause(retryDelayMs * 2 ** (attempt - 2), context.signal)
    let result: MutationResult
    try {
      ;({ result } = await tracedCall(context.trace, "lifecycle.commit", batch, () =>
        lifecycle.commit(batch, { actor: context.actor }),
      ))
    } catch (error) {
      if (!(error instanceof OperationError && UNCERTAIN.has(error.code))) throw error
      uncertain = error
      continue
    }
    if (result.status === MutationStatus.Committed) return admitted(result)
    if (result.status === MutationStatus.Unavailable) {
      uncertain = new OperationError(OperationErrorCode.Unavailable, result.reason)
      continue
    }
    // Another delivery of the same signal committed first, with another interpretation.
    if (result.status === MutationStatus.IdempotencyMismatch) {
      return (await recover(ports, prepared.sources[0]!, context)) ?? { status: AdmissionStatus.Rejected, rejection: result }
    }
    return { status: AdmissionStatus.Rejected, rejection: result }
  }
  // The write may have happened. If the lookup cannot answer either, the delivery fails and can be redelivered.
  const recovered = await recover(ports, prepared.sources[0]!, context)
  if (recovered) return recovered
  throw uncertain ?? new OperationError(OperationErrorCode.Unavailable, "The admission was not confirmed")
}

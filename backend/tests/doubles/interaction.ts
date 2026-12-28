import {
  AdmissionStatus,
  type AdmissionResult,
  type BeliefDraft,
  type ExecutionContext,
  HumanSignal,
  type HumanSignalIntake,
  type LifecycleManager,
  MutationStatus,
  MutationType,
  type SourceRef,
} from "@beliefloop/contracts"
import { contentHash } from "./cognitive-core"

// SIMULATED. The test supplies the drafts that a real Human Provider would extract from the reply.
export class ScriptedIntake implements HumanSignalIntake {
  constructor(
    private readonly core: LifecycleManager,
    private readonly extract: (signal: HumanSignal, source: SourceRef) => BeliefDraft[],
  ) {}

  async submit(input: HumanSignal, context: ExecutionContext): Promise<AdmissionResult> {
    const signal = HumanSignal.parse(input)
    const bytes = new TextEncoder().encode(JSON.stringify(signal))
    const sourceRef = { source_id: `simulated-reply-${signal.submissionId}` }
    const drafts = this.extract(signal, sourceRef)
    if (drafts.length === 0) return { status: AdmissionStatus.Empty }

    const source = {
      id: sourceRef.source_id,
      media_type: "application/json",
      content_hash: contentHash(bytes),
      captured_at: "2026-01-01T00:00:00.000Z",
      origin: { location: `human-signal/${signal.submissionId}` },
      coverage: "The complete reply as submitted",
    }
    const result = await this.core.commit(
      {
        operation_id: context.taskId,
        actor: context.actor,
        causes: context.causes,
        sources: [{ source, bytes }],
        mutations: drafts.map(draft => ({ type: MutationType.Create, draft })),
      },
      context,
    )
    return result.status === MutationStatus.Committed
      ? { status: AdmissionStatus.Admitted, commit: result.commit, sources: [sourceRef] }
      : { status: AdmissionStatus.Rejected, rejection: result }
  }
}

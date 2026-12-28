import { z } from "zod"
import {
  ActorKind,
  type ActorRef,
  type AdmissionResult,
  AdmissionStatus,
  type CanonicalReader,
  type ExecutionContext,
  type HumanSignal,
  type HumanSignalIntake,
  type Id,
  type InvocationContext,
  type LifecycleManager,
  type ModelGateway,
  OperationError,
  OperationErrorCode,
  PreparedIngestion,
  type PreparedSource,
  type Provider,
  type RunBudget,
} from "@beliefloop/contracts"
import { admit, recover } from "./admission"
import { interpret } from "./interpreter"
import { humanPlan, type ProviderPlan, pullRequestPlan, type PullRequestSignal, textPlan, type TextSignal } from "./providers"

// Any Runner. One that takes `stop` can also cancel a delivery.
type DeliveryRunner = {
  run<T>(
    invocation: InvocationContext,
    operation: (context: ExecutionContext) => Promise<T>,
    stop?: AbortSignal,
  ): Promise<T>
}

export type IngestionPorts = {
  lifecycle: LifecycleManager & CanonicalReader
  // The generation profile bound to Providers.
  gateway: ModelGateway
  runner: DeliveryRunner
  now?: () => Date
  budget?: RunBudget
  // The output allowance of one extraction call. The default is the largest that the default model accepts.
  maxOutputTokens?: number
  // Total commit attempts of one prepared payload. Model calls are retried by the gateway alone.
  attempts?: number
  retryDelayMs?: number
}

// One extraction of a whole capture, one repair, and room for the gateway's transport retries of the first. Tokens are a
// soft limit, checked before each call; calls and time are hard.
export const DEFAULT_INGESTION_BUDGET: RunBudget = { maxTokens: 500_000, maxModelCalls: 4, timeoutMs: 1_800_000 }
const DEFAULT_ATTEMPTS = 3
const DEFAULT_RETRY_DELAY_MS = 500

export const PROVIDER_ACTORS = {
  text: { kind: ActorKind.Provider, id: "text-provider" },
  pullRequest: { kind: ActorKind.Provider, id: "pull-request-provider" },
  human: { kind: ActorKind.Provider, id: "human-provider" },
} as const satisfies Record<string, ActorRef>

export type Intake<S> = Provider<S> & {
  // The task ID of a delivery, derived from the signal. A run that admits the signal must use it.
  taskIdOf(signal: S): Promise<Id>
  // Admits the signal inside a run that the caller owns.
  submit(signal: S, context: ExecutionContext): Promise<AdmissionResult>
  // Admits the signal in a run of its own. An abort of `stop` cancels the run, and the delivery then fails as cancelled.
  deliver(signal: S, options?: { causes?: Id[]; stop?: AbortSignal }): Promise<AdmissionResult>
}

export type Ingestion = {
  text: Intake<TextSignal>
  pullRequest: Intake<PullRequestSignal>
  human: Intake<HumanSignal> & HumanSignalIntake
}

const failed = (error: unknown): AdmissionResult => {
  if (!(error instanceof OperationError)) throw error
  return { status: AdmissionStatus.Failed, failure: error.toFailure() }
}

function parseWith<S>(plan: ProviderPlan<S>, signal: unknown): S {
  try {
    return plan.parse(signal)
  } catch (error) {
    if (error instanceof z.ZodError) throw new OperationError(OperationErrorCode.InvalidInput, z.prettifyError(error))
    throw error
  }
}

export function createIngestion(ports: IngestionPorts): Ingestion {
  const { lifecycle, gateway, runner, now = () => new Date(), budget = DEFAULT_INGESTION_BUDGET } = ports
  const admission = {
    lifecycle,
    attempts: ports.attempts ?? DEFAULT_ATTEMPTS,
    retryDelayMs: ports.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS,
  }

  function intake<S>(plan: ProviderPlan<S>, actor: ActorRef): Intake<S> {
    const interpretCapture = async (signal: S, capture: PreparedSource, context: ExecutionContext) => {
      const interpretation = { capture, ...(await plan.interpretation(signal, context.trace)) }
      const drafts = await interpret(gateway, interpretation, context, ports.maxOutputTokens)
      return PreparedIngestion.parse({ sources: [capture], drafts })
    }

    async function checkedCapture(input: S, context: ExecutionContext) {
      const signal = parseWith(plan, input)
      if (context.taskId !== (await plan.operationOf(signal))) {
        throw new OperationError(OperationErrorCode.InvalidInput, "The task ID must be the one derived from the signal")
      }
      return { signal, capture: await plan.capture(signal, context.taskId, now()) }
    }

    // A delivery that was admitted before is recovered without a model call.
    async function admitSignal(input: S, context: ExecutionContext): Promise<AdmissionResult> {
      const { signal, capture } = await checkedCapture(input, context)
      const recovered = await recover(admission, capture, context)
      if (recovered) return recovered
      return admit(admission, await interpretCapture(signal, capture, context), context)
    }

    const taskIdOf = (signal: S) => plan.operationOf(parseWith(plan, signal))

    return {
      taskIdOf,
      async prepare(input, context) {
        const { signal, capture } = await checkedCapture(input, context)
        return interpretCapture(signal, capture, context)
      },
      submit: (signal, context) => admitSignal(signal, context).catch(failed),
      async deliver(signal, { causes = [], stop } = {}) {
        try {
          const invocation = { taskId: await taskIdOf(signal), causes, actor, budget }
          return await runner.run(invocation, context => admitSignal(signal, context), stop)
        } catch (error) {
          return failed(error)
        }
      },
    }
  }

  return {
    text: intake(textPlan, PROVIDER_ACTORS.text),
    pullRequest: intake(pullRequestPlan, PROVIDER_ACTORS.pullRequest),
    human: intake(humanPlan(lifecycle), PROVIDER_ACTORS.human),
  }
}

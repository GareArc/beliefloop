import type { z } from "zod"
import {
  type CapabilityDescriptor,
  type CognitiveRead,
  type CognitiveWorkUnit,
  type ExecutionContext,
  type ModelGateway,
  type ModelMessage,
  type ModelPurpose,
  OperationError,
  OperationErrorCode,
  type TracedCognitiveRead,
} from "../../../contracts"
import { traceReads } from "../trace"
import { createEvidence, type Key } from "./evidence"
import { createPacing } from "./pacing"
import type { PlannedSeed } from "./prompts"
import { createRetrieval } from "./retrieval"
import { buildToolbox, type Toolbox } from "./tools"

export type InvestigatorPorts = {
  read: CognitiveRead
  // The generation profile bound to the Investigator.
  gateway: ModelGateway
  // Milliseconds of any steady clock. Only for sharing the time of one attempt between its steps.
  now?: () => number
}

type Request<T> = {
  instructions: string
  messages: ModelMessage[]
  tools?: CapabilityDescriptor[]
  output: z.ZodType<T>
  maxOutputTokens: number
  purpose: ModelPurpose
}

export const sizeOf = ({ instructions, messages, tools = [] }: Pick<Request<unknown>, "instructions" | "messages" | "tools">) =>
  instructions.length + JSON.stringify(messages).length + JSON.stringify(tools).length

// Everything one run holds: its evidence, its tools, its plan and its share of the budget. It is created for the run and
// dies with it, so no attempt remembers another.
export async function openSession({ read, gateway, now = () => performance.now() }: InvestigatorPorts, unit: CognitiveWorkUnit, context: ExecutionContext) {
  const pacing = createPacing(context, now)
  const reads = traceReads(read, context)
  const evidence = createEvidence(reads, unit.seeds)
  // The Seeds that exist and can be investigated.
  const seeds: Key[] = []
  for (const seed of evidence.seedKeys) if (await evidence.open(seed, [seed])) seeds.push(seed)
  const { toolbox, limitations } = await discover(reads, context, evidence.seedKeys)
  return {
    context,
    evidence,
    seeds,
    toolbox,
    limitations,
    pacing,
    retrieval: createRetrieval({ context, reads, evidence, toolbox }),
    plan: new Map<Key, PlannedSeed>(),
    async generate<T>(request: Request<T>) {
      const result = await gateway.generate({ ...request, tools: request.tools ?? [] }, context)
      pacing.measure(sizeOf(request), result.usage)
      return result
    },
  }
}
export type Session = Awaited<ReturnType<typeof openSession>>

// Which optional capabilities exist is asked anew in every run. The stable operations are enough to go on without them.
async function discover(reads: TracedCognitiveRead, { signal }: ExecutionContext, seeds: Key[]): Promise<{ toolbox: Toolbox; limitations: string[] }> {
  try {
    const { result } = await reads.listCapabilities()
    const toolbox = buildToolbox(result, seeds)
    return { toolbox, limitations: toolbox.withheld.map(({ capability, why }) => `${capability} was not offered: ${why}.`) }
  } catch (error) {
    signal.throwIfAborted()
    return { toolbox: buildToolbox([], seeds), limitations: [`Optional capabilities could not be listed (${codeOf(error) ?? "defect"}).`] }
  }
}

export const codeOf = (error: unknown): OperationErrorCode | null => (error instanceof OperationError ? error.code : null)

// Failures of the answer itself, which one repair may fix.
export const isUnusable = (code: OperationErrorCode | null) =>
  code === OperationErrorCode.MalformedOutput || code === OperationErrorCode.TruncatedOutput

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
} from "@beliefloop/contracts"
import { traceReads } from "../trace"
import { createEvidence, type Key } from "./evidence"
import { createPacing } from "./pacing"
import type { PlannedSeed, Role } from "./prompts"
import { createRetrieval } from "./retrieval"
import { buildToolbox, type Toolbox } from "./tools"
import { createTopicShelf, TOPIC_GUIDANCE, type TopicCatalog } from "./topics"

export type InvestigatorPorts = {
  read: CognitiveRead
  // The generation profile bound to the role.
  gateway: ModelGateway
  // Lets the role suggest Topics for its questions. Without it, it suggests none.
  topics?: TopicCatalog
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
export async function openSession(
  { read, gateway, topics: catalog, now = () => performance.now() }: InvestigatorPorts,
  role: Role,
  { seeds: refs }: Pick<CognitiveWorkUnit, "seeds">,
  context: ExecutionContext,
) {
  const pacing = createPacing(context, now)
  const reads = traceReads(read, context)
  const evidence = createEvidence(reads, refs, role)
  // The Seeds that exist and can be investigated.
  const seeds: Key[] = []
  for (const seed of evidence.seedKeys) if (await evidence.open(seed, [seed])) seeds.push(seed)
  const topics = catalog ? createTopicShelf(catalog, context) : null
  const { toolbox, limitations } = await discover(reads, context, evidence.seedKeys, topics !== null)
  return {
    role: topics ? { ...role, instructions: `${role.instructions}\n\n${TOPIC_GUIDANCE}` } : role,
    context,
    evidence,
    seeds,
    toolbox,
    limitations,
    pacing,
    topics,
    retrieval: createRetrieval({ context, reads, evidence, toolbox, topics }),
    plan: new Map<Key, PlannedSeed>(),
    topic: null as string | null,
    async generate<T>(request: Request<T>) {
      const result = await gateway.generate({ ...request, tools: request.tools ?? [] }, context)
      pacing.measure(sizeOf(request), result.usage)
      return result
    },
  }
}
export type Session = Awaited<ReturnType<typeof openSession>>

// Which optional capabilities exist is asked anew in every run. The stable operations are enough to go on without them.
async function discover(reads: TracedCognitiveRead, { signal }: ExecutionContext, seeds: Key[], hasTopics: boolean): Promise<{ toolbox: Toolbox; limitations: string[] }> {
  try {
    const { result } = await reads.listCapabilities()
    const toolbox = buildToolbox(result, seeds, hasTopics)
    return { toolbox, limitations: toolbox.withheld.map(({ capability, why }) => `${capability} was not offered: ${why}.`) }
  } catch (error) {
    signal.throwIfAborted()
    return { toolbox: buildToolbox([], seeds, hasTopics), limitations: [`Optional capabilities could not be listed (${codeOf(error) ?? "defect"}).`] }
  }
}

export const codeOf = (error: unknown): OperationErrorCode | null => (error instanceof OperationError ? error.code : null)

// Failures of the answer itself, which one repair may fix.
export const isUnusable = (code: OperationErrorCode | null) =>
  code === OperationErrorCode.MalformedOutput || code === OperationErrorCode.TruncatedOutput

// What to tell the model about an answer that could not even be read. Any other failure is not its fault and is thrown.
export function unusableProblem(error: unknown): string {
  const code = codeOf(error)
  if (!isUnusable(code)) throw error
  return code === OperationErrorCode.TruncatedOutput ? "the answer was cut off, so be shorter" : "the answer did not have the required form"
}

// How a run ended. "answered" says that the model answered, not that every Seed is covered.
export type Termination = "answered" | "nothing_to_investigate" | "budget_exhausted" | "refused" | "unusable_answer"

// How a run ends whose model gave no usable answer. What a retry could fix is thrown.
export function terminationOf(error: unknown): Termination {
  const code = codeOf(error)
  if (code === OperationErrorCode.Refused) return "refused"
  if (code === OperationErrorCode.BudgetExhausted) return "budget_exhausted"
  if (isUnusable(code)) return "unusable_answer"
  throw error
}

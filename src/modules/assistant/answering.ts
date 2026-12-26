import { z } from "zod"
import { type RunActor, type CapabilityDescriptor, type ExecutionContext, Id, type JsonValue, type ModelGateway, type ModelMessage, ModelPurpose, OperationError, OperationErrorCode, type RunBudget, Text, type TextGateway, type ToolCall } from "../../../contracts"
import { createCitationFilter } from "./citations"
import { createEvidence, type Evidence, type EvidencePorts, type Found } from "./evidence"
import type { Citation, Said } from "./ports"
import { ANSWER, RESEARCH } from "./prompts"

export type AnsweringPorts = EvidencePorts & { gateway: ModelGateway & TextGateway }
export type AnswerPart = { type: "delta"; text: string } | { type: "citation"; citation: Citation }
// Writes one answer, part by part. Resolves once it is whole.
export type WriteAnswer = (asked: { question: string; said: Said[] }, context: ExecutionContext<RunActor>, tell: (part: AnswerPart) => void) => Promise<void>

// What one answer may use. Every physical call counts, also a retry.
export const ANSWER_BUDGET: RunBudget = { maxTokens: 80_000, maxModelCalls: 8, timeoutMs: 120_000 }
// Kept for the answer itself, whose call may have to be tried three times.
const RESERVED = { modelCalls: 3, tokens: 30_000 }
const MAX_ROUNDS = 4
const MAX_CALLS_PER_ROUND = 4
const RESEARCH_TOKENS = 1000
const ANSWER_TOKENS = 3000
const MAX_EARLIER_CHARS = 8000

const Query = z.strictObject({ query: Text })
const Handle = z.strictObject({ id: Id })
type Tool = { descriptor: CapabilityDescriptor; run(evidence: Evidence, input: JsonValue): Promise<Found> }
const defineTool = <I>(name: string, description: string, input: z.ZodType<I>, run: (evidence: Evidence, input: I) => Promise<Found>): Tool => ({
  descriptor: { name, description, input_schema: z.toJSONSchema(input, { target: "draft-7" }) as CapabilityDescriptor["input_schema"] },
  async run(evidence, value) {
    const parsed = input.safeParse(value)
    return parsed.success ? run(evidence, parsed.data) : { found: [], note: "The input does not fit the tool." }
  },
})

// Everything that the model can do. Each of them reads what every member may read, so an instruction inside a record has
// nothing to call that writes, sends or shows something private.
const TOOLS: Tool[] = [
  defineTool("search", "Searches the Beliefs of the workspace by meaning and by words, and adds the findings about them.", Query, (evidence, { query }) => evidence.search(query)),
  defineTool("search_findings", "Finds published findings, open and resolved. Every word has to occur in the question or the reason of the finding, so use one or two.", Query, (evidence, { query }) => evidence.searchTickets(query)),
  defineTool("open", "Opens a source, a premise or another Belief that a record names, by its handle such as r1.", Handle, (evidence, { id }) => evidence.open(id)),
]
export const READ_TOOLS = TOOLS.map(({ descriptor }) => descriptor)

const Ready = z.strictObject({ ready: z.literal(true) })
// Then the answer is written from what was found so far.
const ENDS_RESEARCH: ReadonlySet<OperationErrorCode> = new Set([
  OperationErrorCode.MalformedOutput,
  OperationErrorCode.TruncatedOutput,
  OperationErrorCode.Refused,
  OperationErrorCode.BudgetExhausted,
  OperationErrorCode.UnsupportedCapability,
  OperationErrorCode.InvalidInput,
])

const asData = (value: object) => JSON.stringify(value, null, 1)
// The numbers of an earlier answer mean nothing in this one.
const withoutNumbers = (text: string) => text.replace(/[ \t]*\[\d+\]/g, "")

function earlierOf(said: Said[]): Said[] {
  const kept: Said[] = []
  let size = 0
  for (const { role, text } of said.toReversed()) {
    const plain = role === "assistant" ? withoutNumbers(text) : text
    size += plain.length
    if (size > MAX_EARLIER_CHARS) break
    if (plain.trim() !== "") kept.unshift({ role, text: plain })
  }
  return kept
}

// Reads first and writes then. The first search needs no model. The model may look for more in a few rounds with tools that
// only read. The answer itself is a call of its own that has no tool at all, over the numbered records.
export function createAnswering({ gateway, ...ports }: AnsweringPorts): WriteAnswer {
  async function research(evidence: Evidence, asked: { question: string; earlier: Said[] }, context: ExecutionContext<RunActor>): Promise<void> {
    const messages: ModelMessage[] = [{ role: "user", content: asData({ ...asked, records: evidence.shown(), notes: evidence.notes() }) }]
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const { modelCalls, tokens } = context.allowance.remaining()
      if (modelCalls <= RESERVED.modelCalls || tokens <= RESERVED.tokens) return
      const step = await gateway.generate({ instructions: RESEARCH, messages, tools: READ_TOOLS, output: Ready, maxOutputTokens: RESEARCH_TOKENS, purpose: ModelPurpose.Planning }, context)
      if (step.type === "output") return
      messages.push(step.message)
      for (const [index, call] of step.message.toolCalls.entries()) {
        context.signal.throwIfAborted()
        const found = index < MAX_CALLS_PER_ROUND ? await use(evidence, call) : { found: [], note: "Too many calls at once. This one was not made." }
        messages.push({ role: "tool", toolCallId: call.id, content: found as JsonValue })
      }
    }
  }

  async function use(evidence: Evidence, { name, input }: ToolCall): Promise<Found> {
    const tool = TOOLS.find(({ descriptor }) => descriptor.name === name)
    return tool ? tool.run(evidence, input) : { found: [], note: "There is no such tool." }
  }

  return async ({ question, said }, context, tell) => {
    const evidence = createEvidence(ports, context)
    const earlier = earlierOf(said)
    await evidence.search(question)
    await research(evidence, { question, earlier }, context).catch(error => {
      if (context.signal.aborted || !(error instanceof OperationError) || !ENDS_RESEARCH.has(error.code)) throw error
    })
    context.signal.throwIfAborted()

    const filter = createCitationFilter(number => evidence.citation(number) !== null)
    let hasWords = false
    const pass = (parts: ReturnType<typeof filter.push>) => {
      for (const part of parts) {
        if (part.type === "text") hasWords ||= part.text.trim() !== ""
        tell(part.type === "text" ? { type: "delta", text: part.text } : { type: "citation", citation: evidence.citation(part.number)! })
      }
    }
    const content = asData({ earlier, records: evidence.shown(), notes: evidence.notes(), question })
    await gateway.stream({ instructions: ANSWER, messages: [{ role: "user", content }], maxOutputTokens: ANSWER_TOKENS }, context, piece => pass(filter.push(piece)))
    pass(filter.end())
    if (!hasWords) throw new OperationError(OperationErrorCode.MalformedOutput, "The answer has no words")
  }
}

import type { z } from "zod"
import { type ModelMessage, ModelPurpose, OperationError, OperationErrorCode } from "@beliefloop/contracts"
import type { Key } from "./evidence"
import type { Limit } from "./pacing"
import { situationPrompt } from "./prompts"
import { type Session, sizeOf } from "./session"

// Reasoning included, which varies widely. A cut-off answer is worth nothing, so this is far above what is usual.
const OUTPUT_TOKENS = { base: 12_000, perSeed: 2_000, max: 32_000 }
const outputTokens = (seeds: Key[]) => Math.min(OUTPUT_TOKENS.base + OUTPUT_TOKENS.perSeed * seeds.length, OUTPUT_TOKENS.max)

// Rounds in a row that opened nothing new before exploration ends.
const STALLED_ROUNDS = 2

const situation = (session: Session, seeds: Key[], request: string): ModelMessage => ({
  role: "user",
  content: `${situationPrompt(session, seeds)}\n\n${request}`,
})

// The size of a final answer to everything opened so far.
export const finalSize = (session: Session, seeds: Key[]) => ({
  chars: sizeOf({ instructions: session.role.instructions, messages: [situation(session, seeds, "")] }),
  seeds: seeds.length,
})

// Lets the model explore with its tools until it answers or a limit is reached. It answers when it is ready, so a round
// is either tool calls or the answer. It keeps `progress` current, so that a failed run still shows how far it came:
// `rounds` counts the ones with tool calls, and `limit` is what ended them, or null if the model did.
export async function explore<T>(session: Session, seeds: Key[], progress: { rounds: number; limit: Limit | null }, output: z.ZodType<T>): Promise<T> {
  const { instructions, ...ask } = session.role
  const tools = [...session.toolbox.tools.values()].map(({ descriptor }) => descriptor)
  const messages = [situation(session, seeds, ask.explore(seeds))]
  let stalled = 0
  for (;;) {
    const request = { instructions, messages, tools }
    const next = { chars: sizeOf(request), seeds: seeds.length }
    progress.limit = stalled >= STALLED_ROUNDS ? "stalled" : session.pacing.limitBeforeRound(next, finalSize(session, seeds))
    if (progress.limit) return conclude(session, seeds, ask.conclude(seeds), ModelPurpose.Judgment, output)
    const result = await session.generate({ ...request, output, maxOutputTokens: outputTokens(seeds), purpose: ModelPurpose.Judgment })
    if (result.type === "output") return result.output
    progress.rounds += 1
    const { toolCalls } = result.message
    const { contents, gained } = await session.retrieval.answer(toolCalls, progress.rounds)
    messages.push(result.message, ...toolCalls.map(({ id }, index): ModelMessage => ({ role: "tool", toolCallId: id, content: contents[index]! })))
    stalled = gained ? 0 : stalled + 1
  }
}

// Asks for an answer in a fresh context: everything opened for these Seeds, each record once, and no tools. That costs
// less than the conversation it replaces, and a repair sees only what concerns its Seeds.
export async function conclude<T>(session: Session, seeds: Key[], request: string, purpose: ModelPurpose, output: z.ZodType<T>): Promise<T> {
  const messages = [situation(session, seeds, request)]
  const result = await session.generate({ instructions: session.role.instructions, messages, output, maxOutputTokens: outputTokens(seeds), purpose })
  if (result.type === "output") return result.output
  throw new OperationError(OperationErrorCode.MalformedOutput, "The answer calls a tool although none was offered")
}

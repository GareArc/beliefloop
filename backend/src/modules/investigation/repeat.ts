import { z } from "zod"
import { type Id, ModelPurpose, OperationErrorCode, Text, type Ticket } from "@beliefloop/contracts"
import { COMPARE_INSTRUCTIONS, comparePrompt, type ComparedQuestion } from "./prompts"
import { codeOf, isUnusable, type Session } from "./session"

// Reasoning included. A cut-off answer compares nothing, so this is far above what is usual.
const OUTPUT_TOKENS = 6_000

const RepeatAnswer = z.object({
  asks: Text.describe("What the new question wants to have settled, in one sentence"),
  closest: z.string().nullable().describe("Key of the open question that comes closest, or null if none asks anything similar"),
  // Asked before what is left, so that the new question is held against a complete answer and not against the words of
  // the open one. Compared with words alone, nearly every question leaves some shade open.
  full_answer: Text.nullable().describe("What a complete answer to that open question covers, with its reason and what has to be corrected because of it. One or two sentences. Null if there is no such question"),
  left_open: Text.nullable().describe("The fact, decision, investigation or correction of its own that the new question needs and that is still missing once that full answer is given. Null if only a shade, a detail or a consequence of that answer is left"),
  verdict: z.enum(["repeated", "distinct"]),
  why: Text.describe("One sentence"),
})

// What became of the comparison, for the trace. `repeats` is the Ticket that already asks the same, or null. `skipped`
// says why there is no answer of the model.
export type Compared = { tickets: Id[]; closest: Id | null; repeats: Id | null; asks: string | null; leftOpen: string | null; why: string | null; skipped: string | null }

// Asks once whether an open Ticket already asks the same. It is one short call without tools, before the paid searches
// of the review. A question is a repetition only if the model says so, names a Ticket that it was given and leaves
// nothing open. Whatever else comes back keeps the question, because a second Ticket costs less than a lost one.
export async function compare(session: Session, question: ComparedQuestion, related: Ticket[]): Promise<Compared> {
  const tickets = related.map(({ id }) => id)
  const nothing: Compared = { tickets, closest: null, repeats: null, asks: null, leftOpen: null, why: null, skipped: null }
  if (related.length === 0) return nothing
  const open = new Map(related.map((ticket, index) => [`T${index + 1}`, ticket]))
  try {
    const result = await session.generate({
      instructions: COMPARE_INSTRUCTIONS,
      messages: [{ role: "user", content: comparePrompt(question, open) }],
      output: RepeatAnswer,
      maxOutputTokens: OUTPUT_TOKENS,
      purpose: ModelPurpose.Judgment,
    })
    if (result.type !== "output") return { ...nothing, skipped: OperationErrorCode.MalformedOutput }
    const { asks, closest: key, left_open: leftOpen, verdict, why } = result.output
    const closest = open.get(key ?? "")?.id ?? null
    return { ...nothing, closest, repeats: verdict === "repeated" && !leftOpen ? closest : null, asks, leftOpen, why }
  } catch (error) {
    const code = codeOf(error)
    if (isUnusable(code) || code === OperationErrorCode.Refused || code === OperationErrorCode.BudgetExhausted) return { ...nothing, skipped: code }
    throw error
  }
}

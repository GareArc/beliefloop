import { z } from "zod"
import { type Id, ModelPurpose, OperationErrorCode, Text, type Ticket } from "../../../contracts"
import { COMPARE_INSTRUCTIONS, comparePrompt, type ComparedQuestion } from "./prompts"
import { codeOf, isUnusable, type Session } from "./session"

// Reasoning included. A cut-off answer compares nothing, so this is far above what is usual.
const OUTPUT_TOKENS = 6_000

const RepeatAnswer = z.object({
  asks: Text.describe("What the new question wants to have settled, in one sentence"),
  closest: z.string().nullable().describe("Key of the open question that comes closest, or null if none asks anything similar"),
  left_open: Text.nullable().describe("What the new question itself asks, a full answer to that open question would leave unanswered and somebody needs to know. Null if nothing"),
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

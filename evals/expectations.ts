// Evaluator only. Nothing that feeds a model may import this file.
import { readFile } from "node:fs/promises"
import { z } from "zod"
import { Id } from "../contracts"

export const ExpectedAction = { Ask: "ask", NoQuestion: "no_question", Unknown: "unknown" } as const

const Expectations = z.array(
  z.strictObject({
    id: Id,
    criteria: z.array(z.string().regex(/^C\d+$/)).min(1),
    known: z.array(Id),
    incoming: Id,
    after_reply: z.boolean(),
    action: z.enum(ExpectedAction),
    must_cite: z.array(Id),
    cites_reply: z.boolean(),
  }),
)
export type Expectation = z.infer<typeof Expectations>[number]

export async function loadExpectations(scenario: string): Promise<Expectation[]> {
  return Expectations.parse(
    JSON.parse(await readFile(new URL(`./${scenario}/expectations.json`, import.meta.url), "utf8")),
  )
}

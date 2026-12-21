import { z } from "zod"
import { ModelPurpose, OperationErrorCode } from "../../../contracts"
import { tracedCall } from "../trace"
import { finalSize } from "./judge"
import { PLAN_INSTRUCTIONS, planPrompt } from "./prompts"
import { codeOf, isUnusable, type Session, sizeOf } from "./session"

export const PLAN = "investigation.plan"

// Reasoning included. A cut-off plan is worth nothing, so this is far above what is usual.
const OUTPUT_TOKENS = 4_000
const MAX_QUESTIONS = 3

const PlanAnswer = z.object({
  seeds: z.array(z.object({ seed: z.string(), questions: z.array(z.string()), queries: z.array(z.string()) })),
})
type Proposed = z.infer<typeof PlanAnswer>["seeds"]

const usable = (texts: string[], limit: number) => [...new Set(texts.filter(text => /\S/.test(text)))].slice(0, limit)

// One call that proposes complementary questions and queries per Seed. Its keys come from code, and an entry for any
// other key is ignored. Without a usable plan the search from the Seed's own words stands, and the model still explores.
export async function makePlan(session: Session): Promise<void> {
  const { context, evidence, plan, retrieval, seeds, toolbox } = session
  const queriesPerSeed = seeds.length === 1 ? 4 : seeds.length <= 4 ? 3 : 2
  const { proposed, skipped } = await propose(session, planPrompt(evidence, retrieval, seeds, queriesPerSeed))
  for (const seed of seeds) {
    const entries = proposed.filter(entry => entry.seed === seed)
    if (entries.length === 0) continue
    plan.set(seed, {
      questions: usable(entries.flatMap(({ questions }) => questions), MAX_QUESTIONS),
      queries: usable(entries.flatMap(({ queries }) => queries), queriesPerSeed),
    })
  }
  await tracedCall(
    context.trace,
    PLAN,
    {
      seeds: seeds.map(key => ({ key, ref: evidence.refOf(key) })),
      tools: [...toolbox.tools.values()].map(({ name, capability }) => ({ tool: name, capability })),
      withheld: toolbox.withheld,
    },
    async () => ({
      accepted: [...plan].map(([seed, planned]) => ({ seed, ...planned })),
      ignored: proposed.map(({ seed }) => seed).filter(seed => !seeds.includes(seed)),
      fallback: seeds.filter(seed => !plan.get(seed)?.queries.length),
      skipped,
    }),
  )
}

// `skipped` says why there is no plan: a limit before the call or the failure of the call.
async function propose(session: Session, prompt: string): Promise<{ proposed: Proposed; skipped: string | null }> {
  const request = { instructions: PLAN_INSTRUCTIONS, messages: [{ role: "user" as const, content: prompt }] }
  const size = { chars: sizeOf(request), seeds: session.seeds.length }
  const limit = session.pacing.limitBeforePlan(size, finalSize(session, session.seeds))
  if (limit) return { proposed: [], skipped: limit }
  try {
    const result = await session.generate({ ...request, output: PlanAnswer, maxOutputTokens: OUTPUT_TOKENS, purpose: ModelPurpose.Planning })
    return { proposed: result.type === "output" ? result.output.seeds : [], skipped: null }
  } catch (error) {
    const code = codeOf(error)
    if (code && (isUnusable(code) || code === OperationErrorCode.Refused || code === OperationErrorCode.BudgetExhausted)) {
      return { proposed: [], skipped: code }
    }
    throw error
  }
}

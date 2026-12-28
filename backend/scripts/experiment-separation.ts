// The variants of phase 0.6: who answers when, how hard, in which form, from which allowance and on which clock. A name says it
// all: `gather-each-low@money+scaled` explores without answering, then asks for one answer per Seed with low effort, has the
// economic allowance of every other arm of this kind and keeps time for its answers by the number of Seeds.
//
// Unlike the variants of phase 0.5, everything is charged to the allowance of the group, see experiment-allowance.ts.
import { type ExecutionContext, type GenerationRequest, type GenerationResult, type Investigator, type ModelGateway, type ModelMessage, ModelPurpose, OperationError, OperationErrorCode, type RunActor, type RunAllowance } from "@beliefloop/contracts"
import { BUDGETS, type BudgetName, createGroupAllowance, type Used } from "./experiment-allowance"
import { createCompact } from "./experiment-compact"
import { type Ports, type Phase, seedsAskedFor, type Setting, sendAs, type Variant, VARIANTS } from "./experiment-variants"

export type Separation = {
  // One answer when the model is ready, as today, or an exploration that only gathers and is asked for answers afterwards.
  isGathering: boolean
  isEach: boolean
  isLow: boolean
  isCompact: boolean
  budget: BudgetName
  // How much time the answers keep. Without it, exploration may use half of the time, as today.
  clock: "half" | "fixed" | "scaled"
  // An answer or a repair that is too slow costs only the Seeds that it was for.
  isSaving: boolean
}
const NAME = /^(together|gather)(-each)?(-compact)?(-low)?@([a-z]+)(?:\+(fixed|scaled))?(\+save)?$/
export function separationOf(name: string): Separation | null {
  const [, answers, each, compact, low, budget, clock, saving] = NAME.exec(name) ?? []
  if (!answers || !budget) return null
  if (!(budget in BUDGETS)) throw new Error(`Unknown budget ${budget}. Use ${Object.keys(BUDGETS).join(", ")}`)
  if (each && answers !== "gather") throw new Error("One answer per Seed needs an exploration that only gathers")
  return { isGathering: answers === "gather", isEach: Boolean(each), isLow: Boolean(low), isCompact: Boolean(compact), budget: budget as BudgetName, clock: (clock as Separation["clock"]) ?? "half", isSaving: Boolean(saving) }
}

// Any variant by its name.
export function variantOf(name: string): Variant {
  const found = VARIANTS[name] ?? (separationOf(name) && { why: "See experiment-separation.ts" })
  if (!found) throw new Error(`Unknown variant ${name}. Use ${Object.keys(VARIANTS).join(", ")}, or a name like gather-each-low@product`)
  return found
}

// What the answers keep of the time of a unit. From the first batch: 90 of 100 answers of `together@product` to four or five Seeds
// took up to 101 seconds, and 90 of 100 of `gather-each@product` to one Seed up to 34.
export const RESERVED_MS = { fixed: 100_000, base: 15_000, perSeed: 20_000 }
const reservedFor = (clock: "fixed" | "scaled", seeds: number) => (clock === "fixed" ? RESERVED_MS.fixed : RESERVED_MS.base + RESERVED_MS.perSeed * seeds)
// For recording the judgment after the last answer.
const CLOSING_MS = 4_000
// Less is not enough for any answer that was measured.
const SHORTEST_ANSWER_MS = 8_000

// What the trace does not say. It goes beside the recorded run.
export type Separated = { configured: { budget: BudgetName; tokens: number; calls: number; counts: string; timeoutMs: number }; used: Used; exploredMs: number | null; askedAfterDone: boolean; answers: { seed: string; ending: "answered" | "refused" | "too slow" | "cut off" | "malformed" | "explored on" }[]; repairSkipped: boolean }

const EXPLORE = /Investigate with the tools, or answer now if this is enough\. The answer needs exactly one result for each of [S\d, ]+\./
export const GATHER = `Investigate all Seeds with the tools. Give no result yet. As soon as nothing more is worth reading, answer {"results": []} and nothing else. You are asked for the results afterwards, in this conversation.`
const OVER = "The investigation is over. Do not search further."
// What the Investigator allows for the answer to one Seed.
const ANSWER_TOKENS = 14_000

const appended = (messages: ModelMessage[], content: string): ModelMessage[] => {
  const last = messages.at(-1)
  return last?.role === "user" ? [...messages.slice(0, -1), { role: "user", content: `${last.content}\n\n${content}` }] : [...messages, { role: "user", content }]
}
const codeOf = (error: unknown) => (error instanceof OperationError ? error.code : null)

export function separate(create: (ports: Ports) => Investigator, { read, gateway }: Ports, setting: Setting, plan: Separation, report: (done: Separated) => void, now = () => performance.now()): Investigator {
  return {
    async investigate(unit, context) {
      const seeds = unit.seeds.length
      const budget = BUDGETS[plan.budget]
      const { timeoutMs } = context.budget
      const group = createGroupAllowance(budget, context.allowance)
      const startedAt = now()
      const endsAt = startedAt + timeoutMs - CLOSING_MS
      const done: Separated = { configured: { budget: plan.budget, tokens: budget.tokens, calls: budget.calls, counts: budget.counts, timeoutMs }, used: group.used, exploredMs: null, askedAfterDone: false, answers: [], repairSkipped: false }
      const compact = plan.isCompact ? createCompact() : null
      const answers = plan.isEach ? seeds : 1
      let input = 0
      const isExploring = () => done.exploredMs === null
      const endExploration = () => void (done.exploredMs ??= Math.round(now() - startedAt))
      // The Investigator paces its exploration by what is left. It is shown what is left beside the answers.
      const shown: RunAllowance = {
        ...group.whole,
        remaining() {
          const { tokens, modelCalls } = group.whole.remaining()
          if (!isExploring()) return { tokens, modelCalls }
          const kept = group.beyondPacing({ input, answers, seeds })
          return { tokens: Math.max(0, tokens - kept.tokens), modelCalls: Math.max(0, modelCalls - kept.calls) }
        },
      }
      // Exploration stops at half of this.
      const paced = plan.clock === "half" ? context.budget : { ...context.budget, timeoutMs: 2 * Math.max(0, timeoutMs - reservedFor(plan.clock, seeds)) }

      const varied: ModelGateway = {
        async generate<T>(given: GenerationRequest<T>, inside: ExecutionContext<RunActor>): Promise<GenerationResult<T>> {
          const ask = (request: GenerationRequest<T>, phase: Phase, { allowance = group.whole, isBounded = false } = {}) => {
            const left = endsAt - now()
            const signal = isBounded ? AbortSignal.any([inside.signal, AbortSignal.timeout(Math.max(0, Math.round(left)))]) : inside.signal
            const effort = plan.isLow && (phase === "answer" || phase === "repair") ? "low" : null
            return sendAs({ setting, effort, phase }, () => gateway.generate(request, { ...inside, budget: context.budget, allowance, signal }))
          }
          if (given.purpose === ModelPurpose.Planning) return ask(given, "plan")
          const asked = seedsAskedFor(given)
          const request = compact ? compact(given) : given

          if (request.purpose === ModelPurpose.Repair) {
            if (!plan.isSaving) return ask(request, "repair")
            // Without a repair the Investigator keeps every other Seed. Without time it would lose all of them.
            const giveUp = () => {
              done.repairSkipped = true
              return new OperationError(OperationErrorCode.BudgetExhausted, "No time is left for a repair")
            }
            if (endsAt - now() < SHORTEST_ANSWER_MS) throw giveUp()
            return ask(request, "repair", { isBounded: true }).catch((error: unknown) => {
              throw codeOf(error) === OperationErrorCode.Timeout && !inside.signal.aborted ? giveUp() : error
            })
          }

          const answerAll = async (conversation: ModelMessage[]): Promise<GenerationResult<T>> => {
            endExploration()
            if (!plan.isEach || asked.length === 1) {
              const result = await ask({ ...request, messages: conversation }, "answer")
              // It wants to read more after all, so the exploration goes on.
              if (result.type !== "output") done.exploredMs = null
              return result
            }
            const one = async (seed: string) => {
              const note = (ending: Separated["answers"][number]["ending"]) => void done.answers.push({ seed, ending })
              const messages = appended(conversation, `This answer is for ${seed} alone: give exactly one result, for ${seed}. The other Seeds are answered separately from the same records. Use whatever they show.`)
              try {
                const result = await ask({ ...request, messages, maxOutputTokens: ANSWER_TOKENS }, "answer", { allowance: group.shareFor(input), isBounded: plan.isSaving })
                note(result.type === "output" ? "answered" : "explored on")
                input = result.usage?.inputTokens ?? input
                return result.type === "output" ? result : null
              } catch (error) {
                const code = codeOf(error)
                if (code === OperationErrorCode.BudgetExhausted) note("refused")
                else if (code === OperationErrorCode.TruncatedOutput) note("cut off")
                else if (code === OperationErrorCode.MalformedOutput) note("malformed")
                else if (code === OperationErrorCode.Timeout && plan.isSaving && !inside.signal.aborted) note("too slow")
                else throw error
                return null
              }
            }
            // The first answer fills the cache of the vendor with what all of them read.
            const [first, ...rest] = asked
            const results = [await one(first!), ...(await Promise.all(rest.map(one)))].filter(result => result !== null)
            if (results.length === 0) {
              const isRefused = done.answers.every(({ ending }) => ending === "refused" || ending === "too slow")
              throw new OperationError(isRefused ? OperationErrorCode.BudgetExhausted : OperationErrorCode.MalformedOutput, "No Seed got an answer")
            }
            return { ...results.at(-1)!, type: "output", output: { results: results.flatMap(({ output }) => (output as { results: unknown[] }).results) } as T }
          }

          if (request.tools.length === 0) return answerAll(request.messages)
          if (!plan.isGathering) {
            const result = await ask(request, "explore")
            input = result.usage?.inputTokens ?? input
            if (result.type === "output") endExploration()
            return result
          }
          const messages = request.messages.map(message => (message.role === "user" ? { ...message, content: message.content.replace(EXPLORE, GATHER) } : message))
          if (!messages.some(message => message.role === "user" && message.content.includes(GATHER))) throw new Error("The request to explore has another form than the experiment expects")
          const result = await ask({ ...request, messages }, "explore")
          input = result.usage?.inputTokens ?? input
          if (result.type !== "output") return result
          done.askedAfterDone = true
          return answerAll(appended(messages, plan.isEach ? OVER : `${OVER} Answer now with exactly one result for each of ${asked.join(", ")}.`))
        },
      }
      try {
        return await create({ read, gateway: varied }).investigate(unit, { ...context, budget: paced, allowance: shown })
      } finally {
        report(done)
      }
    },
  }
}

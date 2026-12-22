// Diagnostic variants of the Investigator's surroundings. Production code is not changed: a variant wraps the ports that
// the Investigator is given, so that one thing differs and everything else is the production Harness.
import { type BeliefRef, beliefKey, type CognitiveRead, type ModelGateway, ModelPurpose } from "../../../contracts"
import { INSTRUCTIONS, PLAN_INSTRUCTIONS } from "../../../src/modules/investigation/prompts"

// E1. Generic, additive guidance: no sentence of the production instructions is removed or reworded. It names no fixture,
// no evidence, no optional capability and no call order.
export const EXPLORATION = `Explore boldly, conclude rigorously
- Explore plausible relationships provisionally before you decide whether the evidence supports them. An unverified relationship is not a disproven one.
- When you discover a new entity, dependency, affected behavior or meaningful relationship, consider whether it opens a further direction to investigate.
- Explore what the change enables, prevents, affects or depends on, and which constraints apply to those consequences.
- A difference in terminology or scope may deserve a look before you decide whether two records are related. Consider supporting and disconfirming evidence.
- Never present a working hypothesis as an established fact. Final conclusions need rigorous evidence.
- When an unresolved relationship could materially change the decision, consider whether one focused clarification is useful.
- Stop when further exploration has too little expected value or the budget is reached.`

// The sentence of each production prompt that the guidance is put before.
const PLACE = new Map([
  [PLAN_INSTRUCTIONS, "\n\nAnswer with JSON only."],
  [INSTRUCTIONS, "\n\nHow to decide, one result per Seed"],
])
const VARIANTS = {
  E0: (instructions: string) => instructions,
  E1(instructions: string) {
    const place = PLACE.get(instructions)
    if (!place || !instructions.includes(place)) throw new Error("Unknown instructions, so the variant would not apply")
    return instructions.replace(place, `\n\n${EXPLORATION}${place}`)
  },
}
export type Variant = keyof typeof VARIANTS
export const instructionsOf = (variant: Variant) => ({ plan: VARIANTS[variant](PLAN_INSTRUCTIONS), judge: VARIANTS[variant](INSTRUCTIONS) })

// Which records are guaranteed to be among the hits of a genuine search, and when. The Harness opens them itself with an
// exact read, so evidence and Trace bindings are real. The model sees ordinary retrieved records.
export type Injection = { at: "initial" | "plan"; refs: BeliefRef[]; focalKey: string; focalQuery: string }

export function surround(ports: { read: CognitiveRead; gateway: ModelGateway }, variant: Variant, injection: Injection | null) {
  let injected = 0
  let target = injection?.at === "initial" ? injection.focalQuery : null
  const read: CognitiveRead = {
    ...ports.read,
    async search(query, scope) {
      const result = await ports.read.search(query, scope)
      if (!injection || target === null || query.text !== target) return result
      target = null
      injected += 1
      const added = new Set(injection.refs.map(beliefKey))
      const others = result.hits.filter(hit => !added.has(beliefKey(hit)))
      return { ...result, hits: [...injection.refs, ...others].slice(0, Math.max(result.hits.length, injection.refs.length)) }
    },
  }
  const gateway: ModelGateway = {
    ...ports.gateway,
    async generate(request, context) {
      const result = await ports.gateway.generate({ ...request, instructions: VARIANTS[variant](request.instructions) }, context)
      if (injection?.at === "plan" && request.purpose === ModelPurpose.Planning && result.type === "output") {
        const planned = (result.output as { seeds?: { seed: string; queries: string[] }[] }).seeds
        target = planned?.find(({ seed }) => seed === injection.focalKey)?.queries.find(text => /\S/.test(text)) ?? null
      }
      return result
    },
  }
  return { read, gateway, injected: () => injected }
}

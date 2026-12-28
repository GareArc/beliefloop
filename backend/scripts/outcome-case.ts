// One case of evals/investigator/outcomes.json: what the Investigator concludes about each Seed of one change.
import { z } from "zod"
import { type CognitiveRead, type ModelGateway, ReadStatus, type SeedResult, SeedStatus, type TraceEvent } from "@beliefloop/contracts"
import { type Capture, Cases } from "../evals/skeptic/evaluation"
import { DEFAULT_SETTINGS } from "../src/composition"
import { OUTCOME } from "../src/modules/investigation"
import { SimulatedCore } from "../tests/doubles/cognitive-core"
import { callsIn, investigationHarness } from "../tests/investigation-harness"
import { admitCapture } from "./skeptic-records"

const { tokensForOneSeed, tokensForManySeeds, modelCalls, timeoutMs } = DEFAULT_SETTINGS.limits

// `unreadable` names captures whose text cannot be read, although their Beliefs can.
const Case = Cases.shape.cases.element.omit({ candidate: true, later: true }).extend({ unreadable: z.array(z.string()).default([]) })
type OutcomeCase = z.infer<typeof Case>
export const OutcomeCases = Cases.extend({ cases: z.array(Case) })
const Expectation = z.strictObject({ status: z.enum(SeedStatus), outputs: z.boolean(), aligned: z.boolean().nullable() })
export type OutcomeExpectation = z.infer<typeof Expectation>
export const OutcomeExpectations = z.strictObject({ about: z.string(), cases: z.record(z.string(), Expectation) })

// One result per Seed of the change, or none if the run failed. `names` has the name of each record by its Belief ID.
export type OutcomeRun = { case: string; repeat: number; results: SeedResult[]; comparisons: (string | null)[]; error: string | null; events: TraceEvent[]; names: Record<string, string> }

// `read` replaces the simulated search over the records of `core`, and `index` brings it up to them.
type Place = { gateway: ModelGateway; core?: SimulatedCore; now?: () => Date; read?: CognitiveRead; index?: () => Promise<unknown> }

export async function decideOutcome({ id, change, unreadable }: OutcomeCase, background: Capture[], repeat: number, { gateway, core, now = () => new Date(), read, index }: Place): Promise<OutcomeRun> {
  const harness = investigationHarness(core)
  const names: Record<string, string> = {}
  const admit = async (capture: Capture) => {
    const refs = await admitCapture(harness.core, capture, now())
    for (const [name, { belief_id }] of refs) names[belief_id] = name
    return [...refs.values()]
  }
  for (const capture of background) await admit(capture)
  const seeds = await admit(change)
  await index?.()
  const hidden = new Set(unreadable.map(capture => `source-${capture}`))
  const failure: { events: TraceEvent[]; error: string | null } = { events: [], error: null }
  const ran = await harness
    .investigate(seeds, gateway, {
      budget: { maxTokens: seeds.length === 1 ? tokensForOneSeed : tokensForManySeeds, maxModelCalls: modelCalls, timeoutMs },
      signal: AbortSignal.timeout(timeoutMs),
      read(own) {
        const from = read ?? own
        return { ...from, readSource: async (ref, limits) => (hidden.has(ref.source_id) ? { status: ReadStatus.NotFound } : from.readSource(ref, limits)) }
      },
    })
    .catch(error => (Object.assign(failure, { events: error.events ?? [], error: String(error) }), null))
  const events = ran?.events ?? failure.events
  const outcome = callsIn(events).find(({ operation }) => operation === OUTCOME)
  const comparisons = seeds.map((_, index) => outcome?.output?.seeds[index].comparison ?? null)
  return { case: id, repeat, results: ran?.results ?? [], comparisons, error: failure.error, events, names }
}

// What differs from the expectation, or null. A question where the Seed should stay open is neither of the two wrong
// statuses, so it is counted for itself.
export function differenceOf(expected: OutcomeExpectation, result: SeedResult): string | null {
  if (result.outputs.length > 0) return expected.outputs ? null : "unexpected output"
  if (result.status !== expected.status) return result.status === SeedStatus.Covered ? "wrongly covered" : "wrongly unresolved"
  if (expected.outputs) return "missing output"
  const isAligned = result.status === SeedStatus.Covered && result.assessment !== undefined
  return expected.aligned === null || expected.aligned === isAligned ? null : isAligned ? "wrongly aligned" : "missing alignment"
}

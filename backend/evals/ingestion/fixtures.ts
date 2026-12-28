// The invented human submissions of human-signals.json and the regression checks that they carry. Used by
// eval:ingestion with the real model and by the unit tests with a simulated one.
import { z } from "zod"
import { ActorRef, AdmissionStatus, type Belief, type BeliefRef, HumanSignal, parseLocator, Turn } from "@beliefloop/contracts"

export const HumanFixture = z.strictObject({
  author: ActorRef,
  ticketId: z.string().optional(),
  turns: z.array(Turn).min(1),
  expect: z.strictObject({
    status: z.enum([AdmissionStatus.Admitted, AdmissionStatus.Empty]),
    beliefs: z.int().nonnegative().optional(),
    // Every Belief must cite an earlier turn as well as the final one, as a short confirmation needs.
    citesEarlierTurn: z.boolean().optional(),
  }),
})
export type HumanFixture = z.infer<typeof HumanFixture>

export async function loadHumanFixtures(): Promise<Record<string, HumanFixture>> {
  const raw = (await Bun.file(new URL("human-signals.json", import.meta.url)).json()) as Record<string, unknown>
  return Object.fromEntries(
    Object.entries(raw)
      .filter(([name]) => !name.startsWith("_"))
      .map(([name, fixture]) => [name, HumanFixture.parse(fixture)]),
  )
}

// An Answer names the exact target of its Ticket, which the caller supplies.
export function signalOf({ author, ticketId, turns }: HumanFixture, submissionId: string, target?: BeliefRef): HumanSignal {
  return HumanSignal.parse({ submissionId, author, turns, ...(ticketId && { ticketId }), ...(target && { target }) })
}

// What an admission did differently from the fixture's expectation. Empty when it matches. `finalTurnStart` is the
// first line of the final turn in the capture, as the Human Provider rendered it.
export function checkFixture(fixture: HumanFixture, status: string, beliefs: Belief[], finalTurnStart: number): string[] {
  const { expect } = fixture
  const problems: string[] = []
  if (status !== expect.status) problems.push(`status ${status}, expected ${expect.status}`)
  if (expect.beliefs !== undefined && beliefs.length !== expect.beliefs) {
    problems.push(`${beliefs.length} Beliefs, expected ${expect.beliefs}`)
  }
  for (const belief of beliefs) {
    const ranges = belief.basis.source_refs.flatMap(({ locator }) => (locator ? [parseLocator(locator)] : []))
    const earlier = ranges.some(range => range !== null && range.start < finalTurnStart)
    if (expect.citesEarlierTurn === true && !earlier) problems.push(`"${belief.claim}" does not cite an earlier turn`)
  }
  return problems
}

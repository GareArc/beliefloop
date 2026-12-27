// What the assistant is given of the published Tickets that name the Beliefs of a search. PostgreSQL and the Interaction
// module are real. SIMULATED: the findings, which a person wrote, and their many copies.
import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import type { BeliefRef, Ticket } from "../../contracts"
import { createTicketReads } from "../../src/composition/assistance"
import { createInteractionStore } from "../../src/infrastructure/postgres/interaction-store"
import { tickets } from "../../src/infrastructure/postgres/schema/interaction"
import { createInteraction, FindingOrder, type Interaction } from "../../src/modules/interaction"
import { systemClock } from "../../src/shared/clock"
import { createStoredCore } from "./canonical"
import { createFinding, emptyEverything, ON_THE_BOARD, publishedBy, type SimulatedFinding } from "./interaction-support"
import { createMigratedDatabase } from "./support"

setDefaultTimeout(60_000)

const LIMIT = 6
let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
let interaction: Interaction
let finding: SimulatedFinding
beforeAll(async () => {
  migrated = await createMigratedDatabase()
  const { database } = migrated
  const deliver = () => Promise.reject(new Error("Nothing is delivered here"))
  interaction = createInteraction({ store: createInteractionStore(database), beliefs: createStoredCore(database), deliver, clock: systemClock, attempts: 1, retryDelayMs: 1, leaseMs: 1_000 })
})
afterAll(() => migrated.drop())
beforeEach(async () => {
  await emptyEverything(migrated.database)
  finding = await createFinding(migrated.database)
})

// What was read before the limit counted in the lookup: every Ticket that names one, and the first of them in the list.
async function unrestricted(beliefs: BeliefRef[]) {
  const ids = await interaction.citing({ beliefs })
  return ids.length > 0 ? (await interaction.list({ ids, limit: LIMIT })).findings : []
}
// The same reads, with the number of Tickets that the lookup hands on.
async function about(beliefs: BeliefRef[]) {
  let handedOn = 0
  const reads = createTicketReads({
    list: interaction.list,
    async citing(...asked) {
      const ids = await interaction.citing(...asked)
      handedOn = ids.length
      return ids
    },
  })
  const found = await reads.about(beliefs, LIMIT)
  expect(handedOn).toBe(found.length)
  expect(found as unknown[]).toEqual(await unrestricted(beliefs))
  return found.map(({ ticket }) => ticket.id)
}

const minute = (at: number) => new Date(Date.UTC(2026, 0, 1) + at * 60_000).toISOString()
type Copy = { id: string; at: number; target?: BeliefRef; premises?: BeliefRef[] }
async function publishCopies(copies: Copy[]) {
  const [row] = await migrated.database.db.select().from(tickets).limit(1)
  const rows = copies.map(({ id, at, target = row!.target, premises = row!.basis.premise_refs }) => ({ ...row!, id, operationId: `copy-${id}`, target, basis: { ...row!.basis, premise_refs: premises }, publishedAt: minute(at) }))
  for (let from = 0; from < rows.length; from += 500) await migrated.database.db.insert(tickets).values(rows.slice(from, from + 500))
}

test("no Ticket names the Beliefs, or fewer than the limit do, and an approved candidate is none before it is published", async () => {
  const { limit, change, inferred, importing } = finding.beliefs
  const approved = await finding.approve()
  for (const beliefs of [[], [limit, change, inferred], [{ belief_id: "B-unknown" }]]) expect(await about(beliefs)).toEqual([])
  const ticket: Ticket = await publishedBy(interaction, approved)
  // Only the reviewer read this one, and that is private.
  expect(await about([importing])).toEqual([])
  expect(await about([limit])).toEqual([ticket.id])
  const board = await publishedBy(interaction, await finding.approve(ON_THE_BOARD))
  expect((await about([limit, change, importing])).toSorted()).toEqual([ticket.id, board.id].toSorted())
})

test("of many it is given the newest, each once, and the ID decides between those of one moment", async () => {
  const { limit, change, inferred } = finding.beliefs
  await publishedBy(interaction, await finding.approve())
  await migrated.database.db.update(tickets).set({ id: "first", publishedAt: minute(0) })
  await publishCopies([
    // Several Beliefs of the search name it, as its target and twice as a premise.
    { id: "shared", at: 9, target: inferred, premises: [change, limit] },
    { id: "same-a", at: 5 },
    { id: "same-c", at: 5 },
    { id: "same-b", at: 5 },
    { id: "same-d", at: 5 },
    { id: "older", at: 4 },
    { id: "target-only", at: 8, target: limit, premises: [] },
    // The newest of all is about something else.
    { id: "elsewhere", at: 20, target: { belief_id: "B-elsewhere" }, premises: [{ belief_id: "B-other" }] },
  ])
  expect(await about([limit, change, inferred])).toEqual(["shared", "target-only", "same-d", "same-c", "same-b", "same-a"])
  expect(await about([inferred])).toEqual(["shared", "same-d", "same-c", "same-b", "same-a", "older"])
})

test("a Belief that thousands of Tickets rest on hands on no more than the limit", async () => {
  const { limit, change, inferred } = finding.beliefs
  await publishedBy(interaction, await finding.approve())
  await migrated.database.db.update(tickets).set({ publishedAt: minute(0) })
  // Written in an order that says nothing about their age, and three of each moment.
  const copies = Array.from({ length: 3_000 }, (_, index) => ({ id: `copy-${String(index).padStart(4, "0")}`, at: 1 + Math.floor(((index * 7_919) % 3_000) / 3) }))
  await publishCopies(copies)
  const newest = copies.toSorted((one, other) => other.at - one.at || (one.id < other.id ? 1 : -1)).slice(0, LIMIT)
  expect(await about([limit, change, inferred])).toEqual(newest.map(({ id }) => id))
  // Without an order the oldest still come first, as the views of the evidence expect.
  const [oldest] = await interaction.citing({ beliefs: [limit] }, { limit: 1 })
  expect(oldest).toBe((await interaction.list({ order: FindingOrder.Oldest, limit: 1 })).findings[0]!.ticket.id)
})

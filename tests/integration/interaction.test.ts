// The Interaction module, the Human Provider, Lifecycle, the recorder and PostgreSQL are real. The findings are written by
// a person and the model is SIMULATED, so these tests prove publication, the freeze and recovery, not cognition.
import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import {
  ActorKind,
  AdmissionStatus,
  type AdmissionResult,
  beliefKey,
  BeliefState,
  MutationStatus,
  OperationErrorCode,
  PublicationStatus,
  ReadStatus,
  type Resolution,
  type Ticket,
  ticketContent,
} from "../../contracts"
import { CONCLUSIONS, DISCUSSION } from "../../evals/development/scenario"
import { beliefsIn } from "../../src/infrastructure/postgres/canonical-stores"
import { type Database, openDatabase } from "../../src/infrastructure/postgres/database"
import { createInteractionStore } from "../../src/infrastructure/postgres/interaction-store"
import { createPostgresTraceStore } from "../../src/infrastructure/postgres/trace-store"
import { ticketResolutions, tickets, ticketTurns } from "../../src/infrastructure/postgres/schema/interaction"
import { CommentStatus, createInteraction, type InteractionPorts, type InteractionStore, ResolveStatus } from "../../src/modules/interaction"
import { ControlledClock } from "../clock"
import { ScriptedModel, type ScriptedStep } from "../doubles/model"
import { answer, corrected, ingestionHarness } from "../ingestion-harness"
import { contentsOf, createStoredCore, holdSpace } from "./canonical"
import { conclude, createFinding, discuss, emptyEverything, NOTIFIED, ON_THE_BOARD, ONLY_DISCUSSED, publishedBy, TWO_DEFAULTS } from "./interaction-support"
import { createMigratedDatabase } from "./support"

// The races take several seconds on a busy machine. A test that is given up goes on in the background and breaks the next.
setDefaultTimeout(30_000)

const LEASE_MS = 60_000
const RETRY_MS = 5_000

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
// Another process: a pool of its own.
let other: Database
beforeAll(async () => {
  migrated = await createMigratedDatabase()
  other = openDatabase(migrated.url)
})
afterAll(async () => {
  await other.close()
  await migrated.drop()
})
beforeEach(() => emptyEverything(migrated.database))

type SetUp = Partial<InteractionPorts> & { database?: Database; steps?: ScriptedStep[]; around?: (store: InteractionStore) => InteractionStore }

function setUp({ database = migrated.database, steps = [], around = store => store, ...ports }: SetUp = {}) {
  const clock = (ports.clock ?? new ControlledClock()) as ControlledClock
  const core = createStoredCore(database)
  const script = [...steps]
  const { ingestion } = ingestionHarness({
    lifecycle: core,
    gateway: new ScriptedModel(script),
    store: createPostgresTraceStore(database),
  })
  const delivered: Parameters<InteractionPorts["deliver"]>[] = []
  const deliver = ports.deliver ?? ingestion.human.deliver
  const interaction = createInteraction({
    store: around(createInteractionStore(database)),
    beliefs: core,
    clock,
    attempts: 3,
    retryDelayMs: RETRY_MS,
    leaseMs: LEASE_MS,
    ...ports,
    deliver(signal, options) {
      delivered.push([signal, options])
      return deliver(signal, options)
    },
  })
  return { interaction, clock, core, delivered, stepsLeft: () => script.length }
}

const rows = (table: typeof tickets | typeof ticketTurns | typeof ticketResolutions) => migrated.database.db.$count(table)
const invalidInput = { code: OperationErrorCode.InvalidInput }

function valueOf<T>(outcome: { status: typeof ReadStatus.Ok; value: T } | { status: typeof ReadStatus.NotFound }): T {
  if (outcome.status !== ReadStatus.Ok) throw new Error("Not found")
  return outcome.value
}

function admittedOf(result: AdmissionResult | null | undefined) {
  if (result?.status !== AdmissionStatus.Admitted) throw new Error(`Not admitted: ${JSON.stringify(result)}`)
  return result
}

describe("publication", () => {
  test("freezes what was judged, and the feed and the inbox show one identity", async () => {
    const finding = await createFinding(migrated.database)
    const { interaction } = setUp()
    const approved = await finding.approve()
    const ticket = await publishedBy(interaction, approved)
    expect(ticket).toEqual({ id: ticket.id, ...ticketContent(approved), tags: [], publishedAt: "2026-01-01T00:00:00.000Z" })
    expect(ticket).toMatchObject({ proposer: { kind: ActorKind.Investigator }, target: finding.beliefs.inferred, classification: "difference" })
    const onTheBoard = await publishedBy(interaction, await finding.approve(ON_THE_BOARD))

    const idsOf = async (filter: object) => (await interaction.list(filter)).findings.map(({ ticket }) => ticket.id).sort()
    expect(await idsOf({})).toEqual([ticket.id, onTheBoard.id].sort())
    expect(await idsOf({ delivery: "notify" })).toEqual([ticket.id])
    // Judged outputs, in order, as Trace reads them.
    expect((await interaction.findByOperation("investigate-1")).map(({ ticket }) => ticket)).toEqual([ticket, onTheBoard])
    expect(await interaction.findByOperation("investigate-2")).toEqual([])
    expect(valueOf(await interaction.get(ticket.id))).toEqual({ ticket, resolution: null, intake: null })
    expect(await interaction.get("ticket-unknown")).toEqual({ status: ReadStatus.NotFound })

    // By a premise, by what the question is about, and never by another Belief or by what only the reviewer read.
    const { change, limit, inferred, importing } = finding.beliefs
    expect(await interaction.citing({ beliefs: [inferred] })).toEqual([ticket.id])
    expect(await interaction.citing({ beliefs: [change, importing] })).toEqual([ticket.id])
    expect((await interaction.citing({ beliefs: [limit] })).sort()).toEqual([ticket.id, onTheBoard.id].sort())
    for (const refs of [[], [importing], [{ belief_id: "B-unknown" }]]) expect(await interaction.citing({ beliefs: refs })).toEqual([])

    // The open ones for the final review: what shares the most comes first, up to the limit, and a resolution ends it.
    expect(await interaction.findOpen([limit, change], 5)).toEqual([ticket, onTheBoard])
    expect(await interaction.findOpen([limit, change], 1)).toEqual([ticket])
    for (const refs of [[], [importing], [{ belief_id: "B-unknown" }]]) expect(await interaction.findOpen(refs, 5)).toEqual([])
    await interaction.resolve(ticket.id, { personId: "ana", conclusion: "The higher limit is intended." })
    expect(await interaction.findOpen([limit, change], 5)).toEqual([onTheBoard])
    expect((await interaction.citing({ beliefs: [limit] })).sort()).toEqual([ticket.id, onTheBoard.id].sort())
  })

  test("binds the Tag IDs that the composition supplies, and none twice", async () => {
    const finding = await createFinding(migrated.database)
    const approved = await finding.approve()
    const repeating = setUp({ tagsOf: async () => ["tag-uploads", "tag-uploads"] })
    await expect(repeating.interaction.publish(approved)).rejects.toMatchObject(invalidInput)
    const { interaction } = setUp({ tagsOf: async approved => [`tag-${ticketContent(approved).classification}`, "tag-uploads"] })
    const ticket = await publishedBy(interaction, approved)
    expect(ticket.tags).toEqual(["tag-difference", "tag-uploads"])
    // Bound once: a later publication of the candidate does not bind others.
    expect(await publishedBy(setUp().interaction, approved)).toEqual(ticket)
  })

  test("refuses a candidate that was suppressed, that needs a recheck or whose approval is for another operation", async () => {
    const finding = await createFinding(migrated.database)
    const another = await createFinding(migrated.database, "investigate-2")
    const candidate = { operationId: "investigate-1", output: NOTIFIED }
    const basis = { source_refs: [], premise_refs: [finding.beliefs.limit], reason: "The rule covers it" }
    const { interaction } = setUp()
    const refused = [
      await finding.review("suppressing", reads => ({ decision: "suppress", candidate, basis, reads })),
      await finding.review("incomplete", reads => ({ decision: "recheck", candidate, reason: "A source was cut", reads })),
      { ...(await finding.approve()), approval: (await another.approve()).approval },
    ]
    for (const approved of refused) await expect(interaction.publish(approved)).rejects.toMatchObject(invalidInput)
    expect(await rows(tickets)).toBe(0)
  })

  test("of concurrent publications of one candidate from two processes one stores the Ticket, and all return it", async () => {
    const finding = await createFinding(migrated.database)
    const approvals = [await finding.approve(), await finding.approve(NOTIFIED, "review-again")]
    const processes = [setUp().interaction, setUp({ database: other }).interaction]
    const published = await Promise.all(Array.from({ length: 12 }, (_, index) => publishedBy(processes[index % 2]!, approvals[index % 3 ? 0 : 1]!)))
    expect(new Set(published.map(({ id }) => id)).size).toBe(1)
    expect(published).toEqual(published.map(() => published[0]!))
    expect(await rows(tickets)).toBe(1)
  })
})

describe("a premise that is retired", () => {
  const cases = [
    ["a premise of the candidate", "change", NOTIFIED],
    ["the target", "inferred", NOTIFIED],
    ["a premise that only the reviewer adopted", "importing", ON_THE_BOARD],
  ] as const

  test.each(cases)("before the publication makes it outdated, and nothing is stored: %s", async (_, name, output) => {
    const finding = await createFinding(migrated.database)
    const approved = await finding.approve(output)
    const { interaction } = setUp()
    // The retirement and then the publication wait for the Belief Space, and get it in that order.
    const space = await holdSpace(other)
    const retiring = finding.retire(finding.beliefs[name])
    await space.waitForWriters(1)
    const publishing = interaction.publish(approved)
    await space.waitForWriters(2)
    await space.release()
    await retiring
    expect(await publishing).toEqual({ status: PublicationStatus.Outdated, outdated: [finding.beliefs[name]] })
    expect(await rows(tickets)).toBe(0)
  })

  test("while the Ticket is being stored has to wait, and the Ticket stays as it was", async () => {
    const finding = await createFinding(migrated.database)
    const approved = await finding.approve()
    const [stored, committing] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    const slow: Database = {
      ...migrated.database,
      transaction: work =>
        migrated.database.transaction(async queries => {
          const result = await work(queries)
          stored.resolve()
          await committing.promise
          return result
        }),
    }
    const publishing = publishedBy(setUp({ database: slow }).interaction, approved)
    await stored.promise
    let isRetired = false
    const retiring = finding.retire(finding.beliefs.limit, finding.beliefs.importing).then(() => (isRetired = true))
    for (;;) {
      const [waiting] = await other.db.execute<{ count: number }>(
        "select count(*)::int as count from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
      )
      if (waiting!.count > 0) break
    }
    expect(isRetired).toBe(false)
    committing.resolve()
    const ticket = await publishing
    await retiring

    // A retry gets the same Ticket. The other candidate rests on the retired rule too, and is refused.
    const { interaction } = setUp()
    expect(await publishedBy(interaction, approved)).toEqual(ticket)
    // Reads the historical evidence as cited, with what became of it.
    const { cited, ...found } = valueOf(await interaction.inspect(ticket.id))
    expect(found.ticket).toEqual(ticket)
    const states = Object.fromEntries(cited.map(({ ref, isActive }) => [beliefKey(ref), isActive]))
    const { limit, change, inferred, importing } = finding.beliefs
    expect(states).toEqual({ [beliefKey(limit)]: false, [beliefKey(change)]: true, [beliefKey(inferred)]: true })
    const rule = cited.find(({ ref }) => beliefKey(ref) === beliefKey(limit))!
    expect(rule.belief).toMatchObject({
      claim: "Attachments from the web editor are limited to 20 MB",
      state: "retired",
      retirement: { reason: "The rule was replaced", replaced_by: importing },
    })
  })

  test("in a race with publications is never the premise of a new Ticket", async () => {
    for (let round = 0; round < 12; round += 1) {
      const finding = await createFinding(migrated.database, `race-${round}`)
      const { limit } = finding.beliefs
      const [approved, later] = [await finding.approve(), await finding.approve(ON_THE_BOARD)]
      // Looks at the rule once more at the very end of the transaction that publishes.
      let wasActive = false
      const watched: Database = {
        ...other,
        transaction: work =>
          other.transaction(async queries => {
            const result = await work(queries)
            const read = await beliefsIn(queries).get(limit)
            wasActive = read.status === ReadStatus.Ok && read.value.state === BeliefState.Active
            return result
          }),
      }
      const { interaction } = setUp({ database: watched })
      const race = [() => finding.retire(limit), () => interaction.publish(approved)]
      await Promise.all((round % 2 ? race : race.reverse()).map(start => start()))
      const stored = await interaction.findByOperation(`race-${round}`)
      expect(stored).toHaveLength(wasActive ? 1 : 0)
      expect(await interaction.publish(later)).toEqual({ status: PublicationStatus.Outdated, outdated: [limit] })
    }
  })
})

describe("read state", () => {
  test("belongs to one person and changes nothing else", async () => {
    const finding = await createFinding(migrated.database)
    const { interaction } = setUp()
    const ticket = await publishedBy(interaction, await finding.approve())
    const before = await contentsOf(migrated.database)
    const unreadOf = async (personId: string) => (await interaction.list({ personId, unread: true, delivery: "notify" })).total
    expect([await unreadOf("ana"), await unreadOf("ben")]).toEqual([1, 1])
    expect(await interaction.setRead([ticket.id], "ana", true)).toEqual([ticket.id])
    expect(await interaction.setRead([ticket.id], "ana", true)).toEqual([ticket.id])
    expect([await unreadOf("ana"), await unreadOf("ben")]).toEqual([0, 1])
    expect((await interaction.list({ personId: "ana", unread: false })).findings).toEqual([{ ticket, resolution: null, intake: null, isRead: true, comments: 0 }])
    expect(valueOf(await interaction.inspect(ticket.id, "ben")).isRead).toBe(false)
    expect((await interaction.list()).findings[0]!.isRead).toBeNull()
    await interaction.setRead([ticket.id], "ana", false)
    expect(await unreadOf("ana")).toBe(1)
    expect(await interaction.setRead(["ticket-unknown"], "ana", true)).toEqual([])
    expect(valueOf(await interaction.get(ticket.id)).ticket).toEqual(ticket)
    expect(await contentsOf(migrated.database)).toEqual(before)
  })

  test("the list filters by class, resolution and text, newest first and in pages", async () => {
    const finding = await createFinding(migrated.database)
    const { interaction, clock } = setUp()
    const first = await publishedBy(interaction, await finding.approve())
    clock.advance(1_000)
    const second = await publishedBy(interaction, await finding.approve(ON_THE_BOARD))
    await conclude(interaction, first.id)
    const idsOf = async (filter: object) => (await interaction.list(filter)).findings.map(({ ticket }) => ticket.id)
    expect(await idsOf({})).toEqual([second.id, first.id])
    expect(await idsOf({ limit: 1 })).toEqual([second.id])
    expect(await interaction.list({ limit: 1, offset: 1 })).toMatchObject({ findings: [{ ticket: first }], total: 2 })
    expect(await idsOf({ classification: "open_question" })).toEqual([second.id])
    expect([await idsOf({ resolved: true }), await idsOf({ resolved: false })]).toEqual([[first.id], [second.id]])
    expect(await idsOf({ text: "UPLOAD rules" })).toEqual([first.id])
    // No character of the text is a wildcard.
    expect(await idsOf({ text: "100% of" })).toEqual([second.id])
    expect(await idsOf({ text: "%scanner" })).toEqual([])
    for (const filter of [{ unread: true }, { limit: 0 }, { state: "open" }]) await expect(idsOf(filter)).rejects.toMatchObject(invalidInput)
  })
})

describe("discussion", () => {
  test("keeps who said what and when, the mentions and the exact citations, and triggers nothing", async () => {
    const finding = await createFinding(migrated.database)
    const { interaction, clock, delivered } = setUp()
    const ticket = await publishedBy(interaction, await finding.approve())
    const before = await contentsOf(migrated.database)
    clock.advance(60_000)
    const { limit, importing } = finding.beliefs
    const [asked, answered] = [DISCUSSION[0], DISCUSSION[1]]
    expect(await interaction.comment(ticket.id, { personId: asked.speaker, text: asked.text, mentions: ["ben"], references: [limit, importing] })).toEqual({
      status: CommentStatus.Added,
      turn: {
        speaker: { kind: ActorKind.Human, id: "ana" },
        text: asked.text,
        mentions: [{ kind: ActorKind.Human, id: "ben" }],
        references: [limit, importing],
        createdAt: "2026-01-01T00:01:00.000Z",
      },
    })
    await interaction.comment(ticket.id, { personId: answered.speaker, text: answered.text })
    const { discussion, cited } = valueOf(await interaction.inspect(ticket.id))
    expect(discussion.map(({ speaker, text }) => ({ speaker: speaker.id, text }))).toEqual([{ ...asked }, { ...answered }])
    // The Belief that only the discussion cites is shown too, and each of them once.
    expect(cited.map(({ ref }) => beliefKey(ref)).sort()).toEqual(Object.values(finding.beliefs).map(beliefKey).sort())

    clock.advance(60_000)
    expect(await interaction.processResolutions()).toEqual([])
    expect(delivered).toEqual([])
    expect(await contentsOf(migrated.database)).toEqual(before)
  })

  test("refuses what it could not keep exactly, and a citation of what does not exist", async () => {
    const finding = await createFinding(migrated.database)
    const { interaction } = setUp()
    const ticket = await publishedBy(interaction, await finding.approve())
    const { limit } = finding.beliefs
    const refused = [
      { text: " " },
      { text: "nul \u0000" },
      { personId: "two words" },
      { mentions: ["@ ben"] },
      { references: [limit.belief_id] },
      { references: [{ ...limit, note: "of the old rules" }] },
      { references: [limit, { belief_id: "B-unknown" }] },
    ]
    for (const input of refused) {
      await expect(interaction.comment(ticket.id, { personId: "ana", text: "See this", ...input } as never)).rejects.toMatchObject(invalidInput)
    }
    await expect(interaction.resolve(ticket.id, { personId: "ana", conclusion: " \n" })).rejects.toMatchObject(invalidInput)
    expect([await rows(ticketTurns), await rows(ticketResolutions)]).toEqual([0, 0])
    expect(await interaction.comment("ticket-unknown", { personId: "ana", text: "Hello" })).toEqual({ status: CommentStatus.NotFound })
    expect(await conclude(interaction, "ticket-unknown")).toEqual({ status: ResolveStatus.NotFound })
  })
})

describe("resolution", () => {
  test("freezes the whole discussion once, and nothing follows it", async () => {
    const finding = await createFinding(migrated.database)
    const { interaction, clock } = setUp()
    const ticket = await publishedBy(interaction, await finding.approve())
    await discuss(interaction, ticket.id)
    const { discussion } = valueOf(await interaction.inspect(ticket.id))
    clock.advance(1_000)
    const result = await conclude(interaction, ticket.id)
    const resolution: Resolution = {
      ticketId: ticket.id,
      resolver: { kind: ActorKind.Human, id: "ben" },
      conclusion: CONCLUSIONS.scoped.text,
      discussion,
      resolvedAt: "2026-01-01T00:00:01.000Z",
    }
    expect(result).toEqual({ status: ResolveStatus.Resolved, resolution })
    expect(discussion).toHaveLength(DISCUSSION.length)

    clock.advance(1_000)
    // The answer was lost, and the same person submits the same conclusion again.
    expect(await conclude(interaction, ticket.id)).toEqual(result)
    for (const changed of [{ resolver: "ana", text: resolution.conclusion }, { resolver: "ben", text: "Another conclusion" }]) {
      expect(await conclude(interaction, ticket.id, changed)).toEqual({ status: ResolveStatus.AlreadyResolved, resolution })
    }
    expect(await interaction.comment(ticket.id, { personId: "ana", text: "One more thing" })).toEqual({ status: CommentStatus.Closed })
    expect(valueOf(await interaction.get(ticket.id))).toEqual({ ticket, resolution, intake: { ticketId: ticket.id, admission: null } })
    expect(await rows(ticketTurns)).toBe(DISCUSSION.length)
    // Reading it is still personal.
    expect(await interaction.setRead([ticket.id], "ana", true)).toEqual([ticket.id])
  })

  test("needs no discussion", async () => {
    const finding = await createFinding(migrated.database)
    const { interaction } = setUp()
    const ticket = await publishedBy(interaction, await finding.approve())
    expect(await conclude(interaction, ticket.id)).toMatchObject({ status: ResolveStatus.Resolved, resolution: { discussion: [] } })
  })

  test("is never earlier than the last turn, also if the clock of another process is behind", async () => {
    const finding = await createFinding(migrated.database)
    const ahead = setUp({ clock: new ControlledClock(Date.UTC(2026, 0, 2)) })
    const behind = setUp({ database: other })
    const ticket = await publishedBy(ahead.interaction, await finding.approve())
    await behind.interaction.comment(ticket.id, { personId: "ana", text: "First" })
    ahead.clock.advance(5_000)
    await ahead.interaction.comment(ticket.id, { personId: "ben", text: "Second" })
    const result = await conclude(behind.interaction, ticket.id)
    if (result.status !== ResolveStatus.Resolved) throw new Error(result.status)
    const { discussion, resolvedAt } = result.resolution
    expect([ticket.publishedAt, ...discussion.map(({ createdAt }) => createdAt), resolvedAt]).toEqual([
      "2026-01-02T00:00:00.000Z",
      "2026-01-02T00:00:00.000Z",
      "2026-01-02T00:00:05.000Z",
      "2026-01-02T00:00:05.000Z",
    ])
  })

  test("in a race with comments holds exactly those that were accepted", async () => {
    let turns = 0
    for (let round = 0; round < 6; round += 1) {
      const finding = await createFinding(migrated.database, `race-${round}`)
      const processes = [setUp().interaction, setUp({ database: other }).interaction]
      const ticket = await publishedBy(processes[0]!, await finding.approve())
      const isUnderWay = Promise.withResolvers<void>()
      // Each person goes on until the discussion is closed.
      const speak = async (index: number) => {
        const accepted: string[] = []
        for (let turn = 0; ; turn += 1) {
          const text = `Turn ${turn} of person-${index}`
          const { status } = await processes[index % 2]!.comment(ticket.id, { personId: `person-${index}`, text })
          if (status === CommentStatus.Closed) return accepted
          expect(status).toBe(CommentStatus.Added)
          accepted.push(text)
          if (turn === 2) isUnderWay.resolve()
        }
      }
      const speaking = Promise.all([0, 1, 2, 3, 4, 5].map(speak))
      await isUnderWay.promise
      const closed = await conclude(processes[1]!, ticket.id)
      if (closed.status !== ResolveStatus.Resolved) throw new Error(closed.status)
      const accepted = (await speaking).flat()
      expect(closed.resolution.discussion.map(({ text }) => text).sort()).toEqual(accepted.sort())
      expect(await rows(ticketTurns)).toBe((turns += accepted.length))
      expect(valueOf(await processes[0]!.get(ticket.id)).resolution).toEqual(closed.resolution)
    }
  })

  test("of concurrent resolutions one stands, and every other person gets that one", async () => {
    const finding = await createFinding(migrated.database)
    const processes = [setUp().interaction, setUp({ database: other }).interaction]
    const ticket = await publishedBy(processes[0]!, await finding.approve())
    await discuss(processes[0]!, ticket.id)
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, index) => conclude(processes[index % 2]!, ticket.id, { resolver: `person-${index}`, text: `Conclusion ${index}` })),
    )
    expect(results.filter(({ status }) => status === ResolveStatus.Resolved)).toHaveLength(1)
    const { resolution } = valueOf(await processes[1]!.get(ticket.id))
    expect(results.map(result => ("resolution" in result ? result.resolution : null))).toEqual(results.map(() => resolution))
    expect(await rows(ticketResolutions)).toBe(1)
  })
})

// A Ticket of the scenario with its discussion, resolved.
async function resolved(interaction: ReturnType<typeof setUp>["interaction"], conclusion?: { resolver: string; text: string }): Promise<Ticket> {
  const finding = await createFinding(migrated.database)
  const ticket = await publishedBy(interaction, await finding.approve())
  await discuss(interaction, ticket.id)
  await conclude(interaction, ticket.id, conclusion)
  return ticket
}

describe("feedback", () => {
  test("becomes scoped assertions of the confirmed conclusion, linked to the finding and to the exact turn", async () => {
    const { interaction, core, delivered, stepsLeft } = setUp({ steps: [answer(...TWO_DEFAULTS)] })
    const ticket = await resolved(interaction)
    const admission = (await interaction.processResolutions())[0]?.admission
    const { commit, sources } = admittedOf(admission)
    expect(commit).toMatchObject({ operation_id: `human-resolution-${ticket.id}`, causes: ["investigate-1"], actor: { kind: ActorKind.Provider } })
    expect(commit.changes).toHaveLength(2)
    for (const change of commit.changes) {
      const belief = valueOf(await core.get(change.belief))
      expect(belief.kind).toBe("asserted")
      expect(belief.basis.source_refs).toEqual([{ ...sources[0]!, locator: "L15" }])
    }
    const { bytes } = valueOf(await core.readSource({ ...sources[0]!, locator: "L14-L15" }))
    expect(new TextDecoder().decode(bytes)).toBe(`Turn 5 of 5, by human/ben, the Final Resolution of the Ticket:\n> ${CONCLUSIONS.scoped.text}`)

    expect(valueOf(await interaction.get(ticket.id))).toMatchObject({ ticket, intake: { ticketId: ticket.id, admission } })
    expect(valueOf(await interaction.inspect(ticket.id)).processing).toEqual({ attempts: 1, lastFailure: null, nextAttemptAt: null, settledAt: expect.any(String) })
    // Final. Neither a later round nor a retry delivers it again.
    expect(await interaction.processResolutions()).toEqual([])
    expect(valueOf(await interaction.retry(ticket.id))).toEqual({ ticketId: ticket.id, admission: admission! })
    expect(await interaction.processResolutions()).toEqual([])
    expect([delivered.length, stepsLeft()]).toEqual([1, 0])
    expect(delivered[0]![0]).toMatchObject({ ticketId: ticket.id, submissionId: `resolution-${ticket.id}`, target: ticket.target })
  })

  test("may be empty, and the Ticket stays resolved", async () => {
    const { interaction } = setUp({ steps: [answer()] })
    const ticket = await resolved(interaction, CONCLUSIONS.empty)
    const before = await contentsOf(migrated.database)
    const intake = { ticketId: ticket.id, admission: { status: AdmissionStatus.Empty } }
    expect(await interaction.processResolutions()).toEqual([intake])
    expect(valueOf(await interaction.get(ticket.id))).toMatchObject({ resolution: { conclusion: CONCLUSIONS.empty.text }, intake })
    expect(valueOf(await interaction.retry(ticket.id))).toEqual(intake)
    expect(await contentsOf(migrated.database)).toEqual(before)
  })

  test("asserts nothing that only the discussion says, even if the model proposes it", async () => {
    // The model takes the wish in the last turn for a claim. Told that the conclusion does not say it, it withdraws it.
    const { interaction, stepsLeft } = setUp({ steps: [answer(...TWO_DEFAULTS, ONLY_DISCUSSED), corrected([3, null])] })
    const ticket = await resolved(interaction)
    await interaction.processResolutions()
    const { commit } = admittedOf(valueOf(await interaction.get(ticket.id)).intake?.admission)
    expect(commit.changes).toHaveLength(2)
    const { beliefs } = await contentsOf(migrated.database)
    expect(JSON.stringify(beliefs)).not.toContain("All limits will be dropped")
    expect(stepsLeft()).toBe(0)
  })

  test("that fails for good waits for a person, whose retry sends the identical snapshot", async () => {
    const { interaction, delivered, clock } = setUp({ steps: [{ error: OperationErrorCode.Refused }, answer(...TWO_DEFAULTS)] })
    const ticket = await resolved(interaction)
    const before = await contentsOf(migrated.database)
    const { resolution } = valueOf(await interaction.get(ticket.id))
    expect(await interaction.processResolutions()).toMatchObject([{ admission: { status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.Refused } } }])
    expect(await contentsOf(migrated.database)).toEqual(before)
    clock.advance(3_600_000)
    expect(await interaction.processResolutions()).toEqual([])
    expect(await interaction.comment(ticket.id, { personId: "ana", text: "It failed?" })).toEqual({ status: CommentStatus.Closed })

    expect(valueOf(await interaction.retry(ticket.id)).admission).toBeNull()
    expect(await interaction.retry("ticket-unknown")).toEqual({ status: ReadStatus.NotFound })
    const admission = (await interaction.processResolutions())[0]?.admission
    expect(admittedOf(admission).commit.changes).toHaveLength(2)
    expect(JSON.stringify(delivered[1])).toBe(JSON.stringify(delivered[0]))
    expect(valueOf(await interaction.get(ticket.id))).toMatchObject({ ticket, resolution })
  })

  test("that Lifecycle rejected can be retried too", async () => {
    const reason = "The caller is not a Provider"
    const rejected: AdmissionResult = { status: AdmissionStatus.Rejected, rejection: { status: MutationStatus.Forbidden, reason } }
    const { interaction, delivered } = setUp({ deliver: async () => rejected })
    const ticket = await resolved(interaction)
    expect(await interaction.processResolutions()).toEqual([{ ticketId: ticket.id, admission: rejected }])
    expect(await interaction.processResolutions()).toEqual([])
    await interaction.retry(ticket.id)
    await interaction.processResolutions()
    expect(delivered[1]).toEqual(delivered[0]!)
  })

  test("that fails in passing is tried again with a growing delay, and then stays failed", async () => {
    const outage: ScriptedStep = { error: OperationErrorCode.Unavailable }
    const { interaction, clock, stepsLeft } = setUp({ steps: [outage, outage, outage, answer(...TWO_DEFAULTS)] })
    const ticket = await resolved(interaction)
    const processing = async () => valueOf(await interaction.inspect(ticket.id)).processing
    const pending = [{ ticketId: ticket.id, admission: null }]
    expect(await interaction.processResolutions()).toEqual(pending)
    expect(await processing()).toMatchObject({ attempts: 1, lastFailure: { code: OperationErrorCode.Unavailable }, nextAttemptAt: "2026-01-01T00:00:05.000Z" })
    expect(await interaction.processResolutions()).toEqual([])
    clock.advance(RETRY_MS)
    expect(await interaction.processResolutions()).toEqual(pending)
    clock.advance(RETRY_MS)
    expect(await interaction.processResolutions()).toEqual([])
    clock.advance(RETRY_MS)
    expect(await interaction.processResolutions()).toMatchObject([{ admission: { status: AdmissionStatus.Failed } }])
    expect(await processing()).toMatchObject({ attempts: 3, nextAttemptAt: null })
    clock.advance(3_600_000)
    expect(await interaction.processResolutions()).toEqual([])
    expect(stepsLeft()).toBe(1)

    await interaction.retry(ticket.id)
    expect(await processing()).toMatchObject({ attempts: 0 })
    expect(await interaction.processResolutions()).toMatchObject([{ admission: { status: AdmissionStatus.Admitted } }])
  })

  test("that was admitted before the process died ends with the same commit, and no second one", async () => {
    const dying = setUp({
      steps: [answer(...TWO_DEFAULTS)],
      around: store => ({ ...store, settle: () => Promise.reject(new Error("The process died")) }),
    })
    const ticket = await resolved(dying.interaction)
    await expect(dying.interaction.processResolutions()).rejects.toThrow("The process died")
    const admitted = await contentsOf(migrated.database)
    expect(valueOf(await dying.interaction.get(ticket.id)).intake!.admission).toBeNull()

    // Its script is empty, so a model call would fail.
    const next = setUp({ database: other })
    expect(await next.interaction.processResolutions()).toEqual([])
    next.clock.advance(LEASE_MS)
    const admission = (await next.interaction.processResolutions())[0]?.admission
    const { commit } = admittedOf(admission)
    expect(admitted.commits!.at(-1)).toMatchObject({ operation_id: commit.operation_id, watermark: commit.watermark })
    expect(await contentsOf(migrated.database)).toEqual(admitted)
  })

  test("that ends its process every time stops being delivered and waits for a person", async () => {
    let deliveries = 0
    const { interaction, clock } = setUp({
      deliver() {
        deliveries += 1
        return Promise.reject(new Error("The process died"))
      },
    })
    const ticket = await resolved(interaction)
    // Three attempts and the one that could find a commit.
    for (let died = 1; died <= 4; died += 1) {
      await expect(interaction.processResolutions()).rejects.toThrow("The process died")
      clock.advance(LEASE_MS)
    }
    expect(await interaction.processResolutions()).toMatchObject([
      { ticketId: ticket.id, admission: { status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.BudgetExhausted } } },
    ])
    expect(deliveries).toBe(4)
    expect(valueOf(await interaction.retry(ticket.id)).admission).toBeNull()
  })

  test("is delivered by one of several processes, also if that takes longer than a lease", async () => {
    const [started, finishing] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    const renewed: Promise<boolean>[] = []
    const slow = setUp({
      async deliver() {
        started.resolve()
        await finishing.promise
        return { status: AdmissionStatus.Empty }
      },
      around: store => ({
        ...store,
        renew(...input) {
          const renewal = store.renew(...input)
          renewed.push(renewal)
          return renewal
        },
      }),
    })
    const others = [setUp({ database: other }), setUp({ database: other })]
    await resolved(slow.interaction)
    const processing = slow.interaction.processResolutions()
    await started.promise
    for (let third = 1; third <= 6; third += 1) {
      for (const { clock } of [slow, ...others]) clock.advance(LEASE_MS / 3)
      expect(await Promise.all(renewed)).toEqual(Array(third).fill(true))
      expect(await Promise.all(others.map(({ interaction }) => interaction.processResolutions()))).toEqual([[], []])
    }
    finishing.resolve()
    expect(await processing).toMatchObject([{ admission: { status: AdmissionStatus.Empty } }])
    expect(slow.clock.waiting).toBe(0)
    expect(others.flatMap(({ delivered }) => delivered)).toEqual([])
  })

  test("that starts in several processes at once is delivered once", async () => {
    const processes = Array.from({ length: 6 }, (_, index) =>
      setUp({ database: index % 2 ? other : migrated.database, deliver: async () => ({ status: AdmissionStatus.Empty }) }),
    )
    await resolved(processes[0]!.interaction)
    await Promise.all(processes.map(({ interaction }) => interaction.processResolutions()))
    expect(processes.flatMap(({ delivered }) => delivered)).toHaveLength(1)
  })

  test("of a process that lost its claim does not replace the outcome of the next one", async () => {
    const finishing = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    const stop = new AbortController()
    const stopped = setUp({
      async deliver() {
        started.resolve()
        await finishing.promise
        return { status: AdmissionStatus.Failed, failure: { code: OperationErrorCode.Refused, message: "Too late", retryable: false } }
      },
    })
    const ticket = await resolved(stopped.interaction)
    const processing = stopped.interaction.processResolutions(stop.signal)
    await started.promise
    // A process that stops no longer renews its lease.
    stop.abort()
    stopped.clock.advance(LEASE_MS)
    const next = setUp({ database: other, steps: [answer()] })
    next.clock.advance(LEASE_MS)
    expect(await next.interaction.processResolutions()).toMatchObject([{ admission: { status: AdmissionStatus.Empty } }])
    finishing.resolve()
    await processing
    expect(valueOf(await next.interaction.get(ticket.id)).intake!.admission).toEqual({ status: AdmissionStatus.Empty })
  })
})

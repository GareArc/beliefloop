// Who is told what, as pure rules. Nothing is stored here.
import { describe, expect, test } from "bun:test"
import type { AdmissionResult, DiscussionTurn, Resolution } from "../../contracts"
import { type Background, type Choices, noticesOf, type Occurrence, type Recipient, shortened } from "../../src/modules/notifications"

const AT = "2026-12-20T09:00:00.000Z"
const person = (id: string, fields: Partial<Recipient> = {}): Recipient => ({ id, name: id.toUpperCase(), isAdmin: false, since: "2026-12-01T00:00:00.000Z", ...fields })
const PEOPLE = [person("ada", { isAdmin: true }), person("ben"), person("cleo")]
const human = (id: string) => ({ kind: "human" as const, id })

const ticket = { id: "ticket-1", question: "Is 50 MB intended?", proposer: { kind: "skeptic", id: "skeptic" }, delivery: "notify", tags: ["t-2", "t-1"] } as const
const told = { ...ticket, tags: [...ticket.tags] }
const turn = (speaker: string, ...mentions: string[]): DiscussionTurn => ({ speaker: human(speaker), text: `From ${speaker}`, createdAt: AT, ...(mentions.length > 0 && { mentions: mentions.map(human) }) })
const resolution = (resolver: string, ...speakers: string[]): Resolution => ({ ticketId: "ticket-1", resolver: human(resolver), conclusion: "50 MB it is.", discussion: speakers.map(speaker => turn(speaker)), resolvedAt: AT })
const failure = { code: "timeout" as const, message: "Too slow", retryable: true }
const settled = (admission: AdmissionResult): Occurrence => ({ key: "k", at: AT, type: "conclusion_settled", ticket: told, resolution: resolution("ben", "cleo"), admission })
const published = (delivery: "notify" | "board"): Occurrence => ({ key: "k", at: AT, type: "ticket_published", ticket: { ...told, delivery } })
const read: Occurrence = { key: "k", at: AT, type: "intake_failed", subject: { document: "rules.md", version: 2 }, failure }
const role: Occurrence = { key: "k", at: AT, type: "role_changed", memberId: "ben", changedBy: "ada", role: "admin" }

const NOTHING: Background = { topics: [], belief: null, failure: null }
// `off` names what somebody turned off, and `pins` who pinned which Topic.
const choicesOf = ({ off = [] as string[], pins = [] as string[] } = {}): Choices => ({
  isEnabled: (id, kind) => !off.includes(`${id} ${kind}`),
  hasPinned: (id, topicId) => pins.includes(`${id} ${topicId}`),
})
const tell = (occurrence: Occurrence, { background = {} as Partial<Background>, people = PEOPLE, ...choices }: { background?: Partial<Background>; people?: Recipient[]; off?: string[]; pins?: string[] } = {}) =>
  noticesOf(occurrence, people, { ...NOTHING, ...background }, choicesOf(choices)).map(({ personId, kind, target, excerpt }) => [personId, kind, target.type, target.label, excerpt])

describe("who is told", () => {
  test("everybody of a priority Ticket, and of another one only who pinned an active Topic of it", () => {
    const ofTicket = (id: string) => [id, "finding_published", "ticket", ticket.question, null]
    expect(tell(published("notify"))).toEqual([ofTicket("ada"), ofTicket("ben"), ofTicket("cleo")])
    expect(tell(published("board"))).toEqual([])
    // The Topic that the background leaves out is not active, so nobody learns its name.
    const background = { topics: [{ id: "t-1", name: "Upload limits" }] }
    const ofTopic = ["ben", "pinned_topic", "topic", "Upload limits", ticket.question]
    expect(tell(published("board"), { background, pins: ["ben t-1", "cleo t-2"] })).toEqual([ofTopic])
    // One notice for one person, the more specific one, and the other one if that is turned off.
    expect(tell(published("notify"), { background, pins: ["ben t-1"] })).toEqual([ofTicket("ada"), ofTopic, ofTicket("cleo")])
    expect(tell(published("notify"), { background, pins: ["ben t-1"], off: ["ben pinned_topic"] })).toEqual([ofTicket("ada"), ofTicket("ben"), ofTicket("cleo")])
    expect(tell(published("notify"), { background, pins: ["ben t-1"], off: ["ben finding_published"] })[1]).toEqual(ofTopic)
  })

  test("whom a comment names, and not the speaker", () => {
    expect(tell({ key: "k", at: AT, type: "commented", ticket: told, turn: turn("ben", "ben", "cleo", "gone") })).toEqual([["cleo", "mentioned", "ticket", ticket.question, "From ben"]])
  })

  test("who commented before somebody else resolved it, once", () => {
    expect(tell({ key: "k", at: AT, type: "ticket_resolved", ticket: told, resolution: resolution("ben", "cleo", "ben", "cleo") })).toEqual([["cleo", "ticket_resolved", "ticket", ticket.question, "50 MB it is."]])
  })

  test("the author of a conclusion of what came of it", () => {
    const ref = { belief_id: "b-1", revision: 1 }
    const admitted: AdmissionResult = { status: "admitted", commit: { operation_id: "o", watermark: 1, actor: { kind: "provider", id: "human" }, causes: [], changes: [{ before: null, after: ref }] }, sources: [{ source_id: "s" }] }
    expect(tell(settled(admitted), { background: { belief: { ref, subject: "Uploads" } } })).toEqual([["ben", "conclusion_admitted", "belief", "Uploads", "50 MB it is."]])
    expect(tell(settled({ status: "failed", failure }), { background: { failure: "Too slow" } })).toEqual([["ben", "conclusion_failed", "ticket", ticket.question, "Too slow"]])
  })

  test("only an Admin of a document or a pull request that could not be read", () => {
    expect(tell(read, { background: { failure: "Too slow" } })).toEqual([["ada", "intake_failed", "document", "rules.md", "Too slow"]])
  })

  test("the member whose role changed, and not who changed the own one", () => {
    expect(tell(role)).toEqual([["ben", "role_changed", "member", "BEN", "The role is now Admin"]])
    expect(tell({ ...role, changedBy: "ben" })).toEqual([])
  })

  test("nobody of what happened before the first sign-in, and a preset member of everything", () => {
    const people = [person("late", { since: "2026-12-20T09:00:00.001Z" }), person("just", { since: AT }), person("preset", { since: null })]
    expect(tell(published("notify"), { people }).map(([id]) => id)).toEqual(["just", "preset"])
  })
})

test("a long text is cut between characters, and one that breaks the contract makes no notice", () => {
  expect(shortened("a".repeat(500))).toHaveLength(500)
  const cut = shortened("😀".repeat(501))
  expect([[...cut].length, cut.isWellFormed(), cut.endsWith("😀…")]).toEqual([500, true, true])
  expect(() => noticesOf({ ...published("notify"), ticket: { ...told, question: " " } } as Occurrence, PEOPLE, NOTHING, choicesOf())).toThrow()
})

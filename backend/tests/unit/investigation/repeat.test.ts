// The comparison with open Tickets on the real questions and Tickets of the two runs of evals/duplicates. The answers
// were recorded from the real model with the present guidance, so this checks what code makes of them, not the model.
import { describe, expect, test } from "bun:test"
import type { Ticket } from "@beliefloop/contracts"
import recorded from "../../../evals/duplicates/comparisons.json"
import readings from "../../../evals/duplicates/readings-pr80.json"
import first from "../../../evals/duplicates/runs/pr80-1.json"
import second from "../../../evals/duplicates/runs/pr80-2.json"
import { compare } from "../../../src/modules/investigation/repeat"
import type { Session } from "../../../src/modules/investigation/session"

type Id = keyof typeof recorded.comparisons
const rows = new Map([...first.rows, ...second.rows].map(row => [row.id, row]))
const mattersOf = (id: string): string[] => readings[id as keyof typeof readings].matters

async function replay(id: Id, overrides: object = {}) {
  const { open, answer } = recorded.comparisons[id]
  const asked: { messages: { content: string }[] }[] = []
  // Only what the comparison uses of a session and of a Ticket.
  const session = {
    generate: async (request: (typeof asked)[number]) => {
      asked.push(request)
      return { type: "output", output: { ...answer, ...overrides } }
    },
  } as unknown as Session
  const related = open.map(ticket => {
    const { question, reason, reviewReason } = rows.get(ticket)!
    return { id: ticket, question, reason, classification: "open_question", basis: { reason: reviewReason } } as unknown as Ticket
  })
  const { question, reason, premises } = rows.get(id)!
  const compared = await compare(session, { question, reason, classification: "open_question", argument: premises.join(" ") }, related)
  return { compared, prompt: asked[0]!.messages[0]!.content }
}

describe("recorded questions against their real open Tickets", () => {
  test.each<[string, Id, string]>([
    ["intended, or a mistake", "pr80-1-07", "pr80-1-01"],
    ["the new value replaces the documented one", "pr80-2-04", "pr80-2-01"],
    ["the limit that was decided still holds", "pr80-1-43", "pr80-1-20"],
    ["the same check in more detail", "pr80-1-14", "pr80-1-02"],
  ])("one matter: %s", async (_, id, ticket) => {
    const { compared, prompt } = await replay(id)
    expect(compared).toMatchObject({ repeats: ticket, leftOpen: null, skipped: null })
    expect(prompt).toContain(rows.get(ticket)!.question)
  })

  test.each<[string, Id]>([
    ["the scanner, while the limit is asked about", "pr80-1-02"],
    ["the scanner, while the limit is asked about, in the other run", "pr80-2-02"],
    ["the limit of the mobile app, while the web editor is asked about", "pr80-1-20"],
    ["the limit of the mobile app, in the other run", "pr80-2-12"],
    // An earlier run had lost this finding.
    ["the scanner for the mobile app, while the web editor is asked about", "pr80-1-22"],
    ["the scanner for the mobile app, in the other run", "pr80-2-16"],
  ])("a matter of its own: %s", async (_, id) => {
    const { compared } = await replay(id)
    expect(compared).toMatchObject({ repeats: null, leftOpen: expect.any(String), skipped: null })
  })

  test("no question is held back whose matter no Ticket named by the comparison asks about", async () => {
    for (const id of Object.keys(recorded.comparisons) as Id[]) {
      const { compared } = await replay(id)
      if (!compared.repeats) continue
      const open = recorded.comparisons[id].open.flatMap(mattersOf)
      expect([id, mattersOf(id).filter(matter => !open.includes(matter))]).toEqual([id, []])
    }
  })

  test("a question stays if anything is left open, whatever the verdict says", async () => {
    const { compared } = await replay("pr80-1-07", { left_open: "Whether the setting is deployed" })
    expect(compared).toMatchObject({ closest: "pr80-1-01", repeats: null })
  })
})

import { describe, expect, test } from "bun:test"
import { AnswerKind, ASSISTANT_OPERATIONS, type AssistantAnswer, type AssistantEvent, AssistantMessage, type Conversation, EvidenceRef, HttpMethod, LAST_EVENTS } from "@beliefloop/contracts/http"
import { EXAMPLES, NAMED_EXAMPLES } from "@beliefloop/contracts/http/examples"

type Named<T> = Record<string, { value: T }>
const streams: [string, AssistantEvent[]][] = [
  ["completed", EXAMPLES.askAssistant.response as AssistantEvent[]],
  ...Object.entries(NAMED_EXAMPLES.askAssistant!.responses! as unknown as Named<AssistantEvent[]>).map(([name, { value }]) => [name, value] as [string, AssistantEvent[]]),
]
const conversations = [EXAMPLES.getConversation.response, ...Object.values(NAMED_EXAMPLES.getConversation!.responses! as unknown as Named<Conversation>).map(({ value }) => value)]

describe("a streamed answer", () => {
  test.each(streams)("%s: it starts once, ends once, and its pieces are its whole text", (_, events) => {
    expect(events.map(({ type }) => type === "started")).toEqual(events.map((_, index) => index === 0))
    expect(events.map(({ type }) => LAST_EVENTS.has(type))).toEqual(events.map((_, index) => index === events.length - 1))
    const text = events.flatMap(event => (event.type === "delta" ? [event.text] : [])).join("")
    const cited = events.flatMap(event => (event.type === "citation" ? [event.citation] : []))
    const last = events.at(-1)!
    if (last.type === "completed" || last.type === "interrupted") expect(last.answer).toMatchObject({ text, citations: cited })
  })

  test("a citation comes before the text that has its number", () => {
    for (const [, events] of streams) {
      const known = new Set<number>()
      for (const event of events) {
        if (event.type === "citation") known.add(event.citation.number)
        if (event.type === "delta") for (const [, number] of event.text.matchAll(/\[\[cite:(\d+)\]\]/g)) expect(known).toContain(Number(number))
      }
    }
  })

  test("the examples show each end", () => {
    expect(new Set(streams.map(([, events]) => events.at(-1)!.type))).toEqual(LAST_EVENTS as Set<never>)
  })
})

describe("a conversation", () => {
  test("a stored answer has every citation of its text and no other one, each a Ticket, a Belief or a capture", () => {
    const answers = conversations.flatMap(({ messages }) => messages).filter((message): message is AssistantAnswer => message.role === "assistant")
    expect(new Set(answers.map(({ state }) => state))).toEqual(new Set(["completed", "running", "interrupted", "failed"]))
    for (const { text, citations } of answers) {
      expect([...text.matchAll(/\[\[cite:(\d+)\]\]/g)].map(([, number]) => Number(number))).toEqual(citations.map(({ number }) => number))
      for (const { link } of citations) expect(EvidenceRef.safeParse(link.ref).success).toBe(true)
    }
  })

  test("only an answer that failed has a failure, and only one that is over has an end", () => {
    const [question, answer] = EXAMPLES.getConversation.response.messages as [object, object]
    for (const refused of [{ ...answer, state: "failed" }, { ...answer, state: "running" }, { ...answer, failure: { code: "internal", message: "x", retryable: false } }, { ...question, state: "completed" }]) {
      expect(AssistantMessage.safeParse(refused).success).toBe(false)
    }
  })
})

test("the assistant changes nothing but the own conversations", () => {
  for (const [name, { method, path, params }] of Object.entries(ASSISTANT_OPERATIONS)) {
    if (method !== HttpMethod.Get) expect(path, name).toStartWith("/api/me/assistant/conversations")
    expect(Object.keys(params.shape), name).not.toContain("memberId")
  }
  expect(Object.entries(ASSISTANT_OPERATIONS).filter(([, { answers }]) => answers === AnswerKind.Events).map(([name]) => name)).toEqual(["askAssistant"])
})

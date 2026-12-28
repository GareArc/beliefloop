import {
  ApiError,
  ApiErrorCode,
  type AssistantAnswer,
  type AssistantEvent,
  type AssistantMessage,
  type ASSISTANT_OPERATIONS,
  type AssistantQuestion,
  type Conversation,
  type Handlers,
  LAST_EVENTS,
} from "@beliefloop/contracts/http"
import { EXAMPLES } from "@beliefloop/contracts/http/examples"

type Answering = { answer: Extract<AssistantAnswer, { state: "running" }>; tell(event: AssistantEvent): void }
type Talk = { owner: string; title: string | null; createdAt: string; updatedAt: string; messages: AssistantMessage[]; answering: Answering | null }
type Options = { now(): number; stepMs: number }

const MAX_MESSAGES = 200
const example = EXAMPLES.getConversation.response
const PARTS = EXAMPLES.askAssistant.response.filter(({ type }) => type === "citation" || type === "delta")
const WITHOUT_EVIDENCE: AssistantEvent[] = [{ type: "delta", text: "The fixture has no record that answers this. A model could still have cited one [[cite:?]]." }]
const conflict = (message: string) => new ApiError(ApiErrorCode.Conflict, message)

// Conversations in memory, each for its member alone. An answer is always the one of the examples, piece by piece. It goes
// on if the client leaves, and it can be stopped. The words of a question choose another end: `#fail` breaks off after the
// first piece, and `#empty` cites nothing.
export function createFixtureAssistant({ now, stepMs }: Options): Omit<Handlers<typeof ASSISTANT_OPERATIONS>, "listNextSteps" | "getDocumentGuide"> {
  const { id: firstId, title, createdAt, updatedAt } = example.conversation
  const talks = new Map<string, Talk>([[firstId, { owner: EXAMPLES.getSession.response.member.id, title, createdAt, updatedAt, messages: example.messages, answering: null }]])
  let made = 100
  const newId = (kind: string) => `${kind}-${made++}`
  const present = () => new Date(now()).toISOString()

  function own(id: string, viewerId: string): Talk {
    const talk = talks.get(id)
    if (talk?.owner !== viewerId) throw new ApiError(ApiErrorCode.NotFound, "There is no such conversation")
    return talk
  }
  const messagesOf = ({ messages, answering }: Talk) => [...messages, ...(answering ? [answering.answer] : [])]
  function summaryOf(id: string, talk: Talk): Conversation["conversation"] {
    const messages = messagesOf(talk)
    return { id, title: talk.title, firstQuestion: messages[0]?.text ?? null, createdAt: talk.createdAt, updatedAt: talk.updatedAt, messageCount: messages.length, isAnswering: talk.answering !== null }
  }
  const viewOf = (id: string, talk: Talk): Conversation => ({ conversation: summaryOf(id, talk), messages: messagesOf(talk) })

  function finish(talk: Talk, { answer, tell }: Answering, end: { state: "completed" } | { state: "interrupted" } | { state: "failed"; failure: Extract<AssistantAnswer, { state: "failed" }>["failure"] }) {
    const ended = { ...answer, ...end, endedAt: present() }
    talk.messages = [...talk.messages, ended]
    talk.updatedAt = ended.endedAt
    talk.answering = null
    tell(ended.state === "failed" ? { type: "failed", error: ended.failure } : ended.state === "completed" ? { type: "completed", answer: ended } : { type: "interrupted", answer: ended })
    return ended
  }

  // Writes the answer, whether anybody listens or not.
  async function write(talk: Talk, answering: Answering, question: string) {
    const parts = question.includes("#empty") ? WITHOUT_EVIDENCE : question.includes("#fail") ? PARTS.slice(0, 2) : PARTS
    for (const part of parts) {
      await Bun.sleep(stepMs)
      if (talk.answering !== answering) return
      if (part.type === "delta") answering.answer.text += part.text
      if (part.type === "citation") answering.answer.citations = [...answering.answer.citations, part.citation]
      answering.tell(part)
    }
    await Bun.sleep(stepMs)
    if (talk.answering !== answering) return
    finish(talk, answering, question.includes("#fail") ? { state: "failed", failure: { code: "unavailable", message: "The fixture fails because the question says #fail", retryable: true } } : { state: "completed" })
  }

  return {
    listConversations: async ({ query: { limit, offset }, viewerId }) => {
      const items = [...talks].filter(([, { owner }]) => owner === viewerId).map(([id, talk]) => summaryOf(id, talk)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      return { items: items.slice(offset, offset + limit), total: items.length, limit, offset }
    },
    createConversation: async ({ body, viewerId }) => {
      const id = newId("conversation")
      const talk: Talk = { owner: viewerId, title: body.title, createdAt: present(), updatedAt: present(), messages: [], answering: null }
      talks.set(id, talk)
      return viewOf(id, talk)
    },
    getConversation: async ({ params: { conversationId }, viewerId }) => viewOf(conversationId, own(conversationId, viewerId)),
    deleteConversation: async ({ params: { conversationId }, viewerId }) => {
      const talk = own(conversationId, viewerId)
      if (talk.answering) finish(talk, talk.answering, { state: "interrupted" })
      talks.delete(conversationId)
      return { deleted: conversationId }
    },
    askAssistant: async ({ params: { conversationId }, body: { text }, viewerId }) => {
      const talk = own(conversationId, viewerId)
      if (talk.answering) throw conflict("Another answer of this conversation is being written")
      if (talk.messages.length + 2 > MAX_MESSAGES) throw conflict(`This conversation has ${MAX_MESSAGES} messages. Start another one.`)
      const question: AssistantQuestion = { id: newId("message"), role: "member", text, createdAt: present() }
      const answer = { id: newId("message"), role: "assistant" as const, state: "running" as const, text: "", citations: [], createdAt: present() }
      const events: AssistantEvent[] = [{ type: "started", question, answerId: answer.id }]
      let wake = () => {}
      const tell = (event: AssistantEvent) => {
        events.push(event)
        wake()
      }
      talk.messages = [...talk.messages, question]
      talk.updatedAt = question.createdAt
      talk.answering = { answer, tell }
      void write(talk, talk.answering, text)
      return (async function* () {
        for (let next = 0; ; next++) {
          while (events.length <= next) await new Promise<void>(resolve => (wake = resolve))
          const event = events[next]!
          yield event
          if (LAST_EVENTS.has(event.type)) return
        }
      })()
    },
    stopAnswer: async ({ params: { conversationId, messageId }, viewerId }) => {
      const talk = own(conversationId, viewerId)
      if (talk.answering?.answer.id === messageId) return finish(talk, talk.answering, { state: "interrupted" })
      const ended = talk.messages.find(({ id }) => id === messageId)
      if (ended?.role !== "assistant") throw new ApiError(ApiErrorCode.NotFound, "There is no such answer")
      return ended
    },
  }
}

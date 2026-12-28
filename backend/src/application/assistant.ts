import { OperationErrorCode, type OperationFailure } from "@beliefloop/contracts"
import { ApiError, ApiErrorCode, type ApiFailure, type ASSISTANT_OPERATIONS, type AssistantAnswer, type AssistantEvent, type AssistantMessage, type Citation, type Conversation, type Handlers, toLink } from "@beliefloop/contracts/http"
import { type Answer, type AnswerEvent, AnswerState, type Assistant, type Citation as RecordedCitation, type EndedAnswer, MAX_ANSWERS, MAX_MESSAGES, type Message, type Refusal, type Talk } from "../modules/assistant"

type AssistantHandlers = Omit<Handlers<typeof ASSISTANT_OPERATIONS>, "listNextSteps" | "getDocumentGuide">

const notFound = (what: string) => new ApiError(ApiErrorCode.NotFound, `There is no such ${what}`)
const REFUSED: Record<Refusal, () => ApiError> = {
  not_found: () => notFound("conversation"),
  answering: () => new ApiError(ApiErrorCode.Conflict, "Another answer of this conversation is being written"),
  busy: () => new ApiError(ApiErrorCode.Conflict, `${MAX_ANSWERS} of your answers are being written. Wait for one or stop it.`),
  full: () => new ApiError(ApiErrorCode.Conflict, `This conversation has ${MAX_MESSAGES} messages. Start another one.`),
}

// What a member reads about a failure. The recorded message can name a profile, a limit or a part of the answer. `false`
// means that asking the same again does not help.
const SHOWN: Partial<Record<OperationErrorCode, [string, boolean]>> = {
  [OperationErrorCode.Paused]: ["An Admin paused all paid model calls. Ask again after they were resumed", true],
  [OperationErrorCode.Misconfigured]: ["The model of the assistant is not set up correctly. An Admin can correct the model settings", false],
  [OperationErrorCode.UnsupportedCapability]: ["The model of the assistant cannot do what this needs. An Admin can choose another one", false],
  [OperationErrorCode.Timeout]: ["The answer took too long", true],
  [OperationErrorCode.BudgetExhausted]: ["The answer needed more than one answer may use. A narrower question can help", false],
  [OperationErrorCode.TruncatedOutput]: ["The answer became too long and broke off. A narrower question can help", true],
  [OperationErrorCode.MalformedOutput]: ["The model gave no answer that could be used", true],
  [OperationErrorCode.Refused]: ["The model refused to answer", false],
}
function shownFailure({ code }: Pick<OperationFailure, "code">): ApiFailure["error"] {
  const [message, retryable] = SHOWN[code] ?? ["The answer could not be written to its end", true]
  return { code: ApiErrorCode.Unavailable, message, retryable }
}

const toCitation = ({ number, record, title, excerpt }: RecordedCitation): Citation => ({ number, link: toLink(record, title), excerpt })

function toEnded(answer: EndedAnswer): Exclude<AssistantAnswer, { state: "running" }> {
  const { id, role, text, createdAt, endedAt } = answer
  const written = { id, role, text, citations: answer.citations.map(toCitation), createdAt, endedAt }
  return answer.state === AnswerState.Failed ? { ...written, state: answer.state, failure: shownFailure(answer.failure) } : { ...written, state: answer.state }
}
function toAnswer(answer: Answer): AssistantAnswer {
  if (answer.state !== AnswerState.Running) return toEnded(answer)
  return { ...answer, citations: answer.citations.map(toCitation) }
}
const toMessage = (message: Message): AssistantMessage => (message.role === "member" ? message : toAnswer(message))
const toView = ({ conversation, messages }: Talk): Conversation => ({ conversation, messages: messages.map(toMessage) })

function toEvent(event: AnswerEvent): AssistantEvent {
  if (event.type === "citation") return { type: event.type, citation: toCitation(event.citation) }
  if (event.type !== "ended") return event
  const answer = toEnded(event.answer)
  if (answer.state === AnswerState.Failed) return { type: answer.state, error: answer.failure }
  return answer.state === AnswerState.Completed ? { type: answer.state, answer } : { type: answer.state, answer }
}

// The conversations of the member who asks (#125). For anybody else, also an Admin, they do not exist.
export function createAssistantHandlers(assistant: Assistant): AssistantHandlers {
  return {
    async listConversations({ query: { limit, offset }, viewerId }) {
      const { conversations, total } = await assistant.list(viewerId, { limit, offset })
      return { items: conversations, total, limit, offset }
    },
    createConversation: async ({ body: { title }, viewerId }) => toView(await assistant.create(viewerId, title)),
    async getConversation({ params: { conversationId }, viewerId }) {
      const talk = await assistant.find(viewerId, conversationId)
      if (!talk) throw notFound("conversation")
      return toView(talk)
    },
    async deleteConversation({ params: { conversationId }, viewerId }) {
      if (!(await assistant.remove(viewerId, conversationId))) throw notFound("conversation")
      return { deleted: conversationId }
    },
    async askAssistant({ params: { conversationId }, body: { text }, viewerId }) {
      const asked = await assistant.ask(viewerId, conversationId, text)
      if (asked.status !== "started") throw REFUSED[asked.status]()
      return toEvents(asked.events)
    },
    async stopAnswer({ params: { conversationId, messageId }, viewerId }) {
      const answer = await assistant.stopAnswer(viewerId, conversationId, messageId)
      if (!answer) throw notFound("answer")
      return toEnded(answer)
    },
  }
}

async function* toEvents(events: AsyncIterable<AnswerEvent>): AsyncGenerator<AssistantEvent> {
  for await (const event of events) yield toEvent(event)
}

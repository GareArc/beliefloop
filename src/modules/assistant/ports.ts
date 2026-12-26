import type { RunActor, BeliefRef, ExecutionContext, Id, InvocationContext, OperationFailure, SourceRef, TicketRecord, Timestamp, ValueOf } from "../../../contracts"

// What an answer can rest on: one published Ticket, one exact Belief, or a capture or some lines of it.
export type CitedRecord = { kind: "ticket"; ticketId: Id } | { kind: "belief"; belief: BeliefRef } | { kind: "source"; source: SourceRef }
// `title` is the recorded words that name the record, and `excerpt` those that the answer rests on. It is null if the title
// has them.
export type Citation = { number: number; record: CitedRecord; title: string; excerpt: string | null }

export const AnswerState = { Running: "running", Completed: "completed", Interrupted: "interrupted", Failed: "failed" } as const
export type AnswerState = ValueOf<typeof AnswerState>
export type AnswerEnd = { state: typeof AnswerState.Completed | typeof AnswerState.Interrupted } | { state: typeof AnswerState.Failed; failure: OperationFailure }

export type Question = { id: Id; role: "member"; text: string; createdAt: Timestamp }
type Written = { id: Id; role: "assistant"; text: string; citations: Citation[]; createdAt: Timestamp }
export type EndedAnswer = Written & AnswerEnd & { endedAt: Timestamp }
export type Answer = (Written & { state: typeof AnswerState.Running }) | EndedAnswer
export type Message = Question | Answer
export type ConversationRecord = { id: Id; title: string | null; firstQuestion: string | null; createdAt: Timestamp; updatedAt: Timestamp; messageCount: number; isAnswering: boolean }
// The earliest message first.
export type Talk = { conversation: ConversationRecord; messages: Message[] }
// What was said before a question, the earliest first.
export type Said = { role: "member" | "assistant"; text: string }

// `answering`: another answer of the conversation is being written. `busy`: as many answers of the person are being written as
// one may have at once. `full`: the conversation holds as many messages as it may.
export type Refusal = "not_found" | "answering" | "busy" | "full"

// Every method that takes a person finds only the conversations of that person.
export interface AssistantStore {
  // The last used first.
  list(personId: Id, page: { limit: number; offset: number }): Promise<{ conversations: ConversationRecord[]; total: number }>
  create(conversation: { id: Id; personId: Id; title: string | null; createdAt: Timestamp }): Promise<void>
  find(personId: Id, conversationId: Id): Promise<Talk | null>
  // With all its messages. False if there was none.
  remove(personId: Id, conversationId: Id): Promise<boolean>
  // Stores the question and its empty running answer, both or none. Of two that ask at once, in whatever process, one gets
  // `answering`. Those of one person take turns, so that the limit of `answers` holds too.
  ask(input: { personId: Id; conversationId: Id; question: Question; answerId: Id; aliveUntil: Timestamp; limits: { messages: number; answers: number; said: number } }): Promise<{ said: Said[] } | Refusal>
  // Keeps what is written so far and says that its process lives. `stopped` if somebody asked for a stop, and `ended` if the
  // answer is not running any more or is gone.
  save(answerId: Id, written: Pick<Answer, "text" | "citations"> & { aliveUntil: Timestamp }): Promise<"running" | "stopped" | "ended">
  // Ends a running answer, with `written` if it is given. One that has ended stays as it is. Returns the answer as it stands,
  // or null if it is gone.
  finish(conversationId: Id, answerId: Id, end: AnswerEnd & { endedAt: Timestamp }, written?: Pick<Answer, "text" | "citations">): Promise<EndedAnswer | null>
  findAnswer(personId: Id, conversationId: Id, answerId: Id): Promise<Answer | null>
  // Tells the process that writes it. Changes nothing if it has ended.
  requestStop(answerId: Id, at: Timestamp): Promise<void>
  // Ends every answer whose process was not heard of in time. Returns how many. Each is ended once, whoever asks.
  failLost(now: Timestamp, failure: OperationFailure): Promise<number>
}

// The published findings, as every member may read them.
export type PublishedTickets = {
  search(text: string, limit: number): Promise<TicketRecord[]>
  // Those that are about one of these Beliefs or rest on one.
  about(beliefs: BeliefRef[], limit: number): Promise<TicketRecord[]>
}

// One run of the Runner. It records the run, holds its budget and deadline, and ends it when `stop` aborts.
export type RunAnswer = <T>(invocation: InvocationContext<RunActor>, operation: (context: ExecutionContext<RunActor>) => Promise<T>, stop: AbortSignal) => Promise<T>

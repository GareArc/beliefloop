import { RunKind, type Id, OperationError, OperationErrorCode, type OperationFailure } from "@beliefloop/contracts"
import { type Clock, pause, within } from "../../shared/clock"
import type { Log } from "../../shared/log"
import { guardPaidWork, type PaidWork } from "../../shared/paid-work"
import { ANSWER_BUDGET, type AnswerPart, type WriteAnswer } from "./answering"
import { type AnswerEnd, AnswerState, type AssistantStore, type Citation, type EndedAnswer, type ConversationRecord, type Question, type Refusal, type RunAnswer, type Said, type Talk } from "./ports"
import { ASSISTANT_TASK_PREFIX } from "./trace"

export type AssistantPorts = {
  store: AssistantStore
  write: WriteAnswer
  run: RunAnswer
  paidWork: PaidWork
  // Why the model of the assistant cannot be called at this moment, or null.
  modelProblem(): Promise<"key_missing" | "rejected" | null>
  clock: Clock
  log: Log
  // How long a stop of the process waits for its answers.
  stopMs: number
}

export type AnswerEvent = { type: "started"; question: Question; answerId: Id } | AnswerPart | { type: "ended"; answer: EndedAnswer }
export type AskResult = { status: "started"; events: AsyncIterable<AnswerEvent> } | { status: Refusal }

export type Assistant = {
  list(personId: Id, page: { limit: number; offset: number }): Promise<{ conversations: ConversationRecord[]; total: number }>
  create(personId: Id, title: string | null): Promise<Talk>
  find(personId: Id, conversationId: Id): Promise<Talk | null>
  remove(personId: Id, conversationId: Id): Promise<boolean>
  // Rejects before anything is stored if no model may be called now. The answer is written and stored whether somebody
  // reads the events or not. They can be read once.
  ask(personId: Id, conversationId: Id, text: string): Promise<AskResult>
  // Null if there is no such answer. One that has ended is returned as it is.
  stopAnswer(personId: Id, conversationId: Id, answerId: Id): Promise<EndedAnswer | null>
  // Whether the provider refused the present configuration of this role. It halts no other role.
  isHalted(): Promise<boolean>
  // Ends the answers of processes that died. Returns how many.
  recover(): Promise<number>
  // Ends every answer that this process writes, and starts no other. Takes a bounded time.
  close(): Promise<void>
}

export const MAX_MESSAGES = 200
// At once and for one person, in all conversations and processes. Every role waits for the same few calls of the models.
export const MAX_ANSWERS = 2
// So many of the last messages help to understand a question.
const SAID_BEFORE = 12
const SAVE_MS = 500
// Far above the time between two saves, so that a slow database makes nobody take a living process for dead.
const ALIVE_MS = 30_000
// How long a stop waits for the process that writes the answer, and how often it looks.
const STOP_WAIT_MS = 5_000
const STOP_LOOK_MS = 200

const unavailable = (message: string) => new OperationError(OperationErrorCode.Unavailable, message)
const STOPPED_SERVER: OperationFailure = unavailable("The server stopped while the answer was being written").toFailure()

type Reason = "stopped" | "deleted" | "shutdown"
type Live = { conversationId: Id; end(reason: Reason): void; settled: Promise<EndedAnswer | null> }

// The conversations of the members and the life of an answer: it runs, and then it is completed, interrupted or failed,
// once and for good. The database decides which end came first. The process that writes an answer keeps saying so, and one
// that falls silent loses it.
export function createAssistant({ store, write, run, paidWork, modelProblem, clock, log, stopMs }: AssistantPorts): Assistant {
  const guard = guardPaidWork(paidWork)
  const live = new Map<Id, Live>()
  const asking = new Set<Promise<unknown>>()
  let isClosing = false
  const now = () => clock.now().toISOString()
  const aliveUntil = () => new Date(clock.now().getTime() + ALIVE_MS).toISOString()
  const late = () => new OperationError(OperationErrorCode.Timeout, "The answer did not end in time")

  // The gate at each call decides. This only keeps a question from being stored that nobody could answer now.
  async function admit() {
    if (isClosing) throw unavailable("The server is stopping")
    const [admission, problem] = await Promise.all([guard.admit(), modelProblem()])
    if (guard.isPaused()) throw new OperationError(OperationErrorCode.Paused, "An Admin paused all paid model calls")
    if (!admission || problem === "rejected") throw new OperationError(OperationErrorCode.Misconfigured, "The settings of the assistant's model are refused")
    if (problem === "key_missing") throw new OperationError(OperationErrorCode.Misconfigured, "No model is configured for the assistant")
    return admission
  }

  function start(conversationId: Id, question: Question, answerId: Id, said: Said[], admission: { version: number }): AsyncIterable<AnswerEvent> {
    const events: AnswerEvent[] = [{ type: "started", question, answerId }]
    let wake = () => {}
    const tell = (event: AnswerEvent) => {
      events.push(event)
      wake()
    }
    const stop = new AbortController()
    let reason: Reason | null = null
    const end = (why: Reason) => {
      reason ??= why
      stop.abort()
    }
    const written: { text: string; citations: Citation[] } = { text: "", citations: [] }
    let isOver = false
    const take = (part: AnswerPart) => {
      // An abandoned call can still bring something.
      if (isOver || stop.signal.aborted) return
      if (part.type === "delta") written.text += part.text
      else written.citations = [...written.citations, part.citation]
      tell(part)
    }

    // Saves what is there and learns from the answer whether it should end.
    let callOff = () => {}
    let saving: Promise<void> = Promise.resolve()
    const saveLater = () => {
      callOff = clock.after(SAVE_MS, () => {
        // What is not saved now is saved with the next one. The end is stored in any case.
        saving = store.save(answerId, { ...written, aliveUntil: aliveUntil() }).then(state => {
          if (state !== "running") end(state === "stopped" ? "stopped" : "deleted")
        }, () => {})
        void saving.then(() => {
          if (!isOver) saveLater()
        })
      })
    }

    async function endOf(): Promise<AnswerEnd> {
      const invocation = { taskId: `${ASSISTANT_TASK_PREFIX}${answerId}`, causes: [], actor: { kind: RunKind.Assistant, id: RunKind.Assistant }, budget: ANSWER_BUDGET }
      const error = await run(invocation, context => write({ question: question.text, said }, context, take), stop.signal).then(() => null, (thrown: unknown) => thrown)
      // Before what the run says. Nothing was taken after the stop, so an answer that came to its end meanwhile is not whole.
      if (reason === "shutdown") return { state: AnswerState.Failed, failure: STOPPED_SERVER }
      if (reason !== null) return { state: AnswerState.Interrupted }
      if (error === null) return { state: AnswerState.Completed }
      const failure = error instanceof OperationError ? error.toFailure() : unavailable("The answer failed unexpectedly").toFailure()
      if (failure.code === OperationErrorCode.Misconfigured && guard.halt(admission)) log("assistant_halted", { code: failure.code, action: "Correct the model configuration of the assistant" })
      return { state: AnswerState.Failed, failure }
    }

    async function settle(): Promise<EndedAnswer | null> {
      saveLater()
      const ending = await endOf()
      isOver = true
      callOff()
      await saving
      const ended = { ...ending, endedAt: now() }
      const own: EndedAnswer = { id: answerId, role: "assistant", ...written, createdAt: question.createdAt, ...ended }
      try {
        // Another end may have come first, and then that one counts.
        const stands = await store.finish(conversationId, answerId, ended, written)
        tell({ type: "ended", answer: stands ?? { ...own, state: AnswerState.Interrupted } })
        return stands
      } catch (error) {
        // It stays running in the database until somebody finds that nobody writes it any more.
        const { code } = error instanceof OperationError ? error : unavailable("")
        log("assistant_answer_not_stored", { answerId, code })
        const failure = unavailable("The answer could not be stored").toFailure()
        tell({ type: "ended", answer: { ...own, state: AnswerState.Failed, failure } })
        return null
      } finally {
        live.delete(answerId)
      }
    }

    live.set(answerId, { conversationId, end, settled: Promise.resolve().then(settle) })
    if (isClosing) end("shutdown")

    return (async function* () {
      for (let next = 0; ; next++) {
        while (events.length <= next) await new Promise<void>(resolve => (wake = resolve))
        const event = events[next]!
        yield event
        if (event.type === "ended") return
      }
    })()
  }

  // Its process may be another one, or dead.
  async function stopElsewhere(personId: Id, conversationId: Id, answerId: Id): Promise<EndedAnswer | null> {
    await store.requestStop(answerId, now())
    for (let waited = 0; waited < STOP_WAIT_MS; waited += STOP_LOOK_MS) {
      await pause(clock, STOP_LOOK_MS, new AbortController().signal)
      const answer = await store.findAnswer(personId, conversationId, answerId)
      if (!answer || answer.state !== AnswerState.Running) return answer
    }
    return store.finish(conversationId, answerId, { state: AnswerState.Interrupted, endedAt: now() })
  }

  async function ask(personId: Id, conversationId: Id, text: string): Promise<AskResult> {
    const admission = await admit()
    const question: Question = { id: `message-${crypto.randomUUID()}`, role: "member", text, createdAt: now() }
    const answerId = `message-${crypto.randomUUID()}`
    const asked = await store.ask({ personId, conversationId, question, answerId, aliveUntil: aliveUntil(), limits: { messages: MAX_MESSAGES, answers: MAX_ANSWERS, said: SAID_BEFORE } })
    if (typeof asked === "string") return { status: asked }
    return { status: "started", events: start(conversationId, question, answerId, asked.said, admission) }
  }

  return {
    list: store.list,
    async create(personId, title) {
      const id = `conversation-${crypto.randomUUID()}`
      const createdAt = now()
      await store.create({ id, personId, title, createdAt })
      return { conversation: { id, title, firstQuestion: null, createdAt, updatedAt: createdAt, messageCount: 0, isAnswering: false }, messages: [] }
    },
    find: store.find,

    async remove(personId, conversationId) {
      if (!(await store.remove(personId, conversationId))) return false
      // Another process notices with its next save.
      const own = [...live.values()].filter(answer => answer.conversationId === conversationId)
      for (const answer of own) answer.end("deleted")
      await within(clock, stopMs, Promise.all(own.map(({ settled }) => settled)), late()).catch(() => {})
      return true
    },

    ask(personId, conversationId, text) {
      const asked = ask(personId, conversationId, text)
      asking.add(asked)
      const forget = () => void asking.delete(asked)
      asked.then(forget, forget)
      return asked
    },

    async stopAnswer(personId, conversationId, answerId) {
      const answer = await store.findAnswer(personId, conversationId, answerId)
      if (!answer || answer.state !== AnswerState.Running) return answer
      const own = live.get(answerId)
      if (!own) return stopElsewhere(personId, conversationId, answerId)
      own.end("stopped")
      const ended = await within(clock, stopMs, own.settled, late())
      if (ended) return ended
      const left = await store.findAnswer(personId, conversationId, answerId)
      if (left?.state === AnswerState.Running) throw unavailable("The end of the answer could not be stored")
      return left
    },

    async isHalted() {
      // Nobody asks in between, so a corrected configuration would go unnoticed.
      await guard.admit()
      return guard.isHalted()
    },
    recover: () => store.failLost(now(), STOPPED_SERVER),

    async close() {
      isClosing = true
      const all = async () => {
        for (const { end } of live.values()) end("shutdown")
        // One that is just being stored ends as soon as it starts.
        await Promise.allSettled(asking)
        await Promise.allSettled([...live.values()].map(({ settled }) => settled))
      }
      await within(clock, stopMs, all(), late()).catch(() => log("assistant_not_stopped", { answers: live.size }))
    },
  }
}

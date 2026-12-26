import { expect, test } from "bun:test"
import { type AnswerEvent, type AssistantStore, createAssistant, type EndedAnswer } from "../../../src/modules/assistant"
import { UNSUPERVISED } from "../../../src/shared/paid-work"
import { ControlledClock } from "../../clock"

// One conversation of one member, with nothing but what these tests look at.
function start() {
  const clock = new ControlledClock()
  let running: { id: string; createdAt: string } | null = null
  let ended: EndedAnswer | null = null
  const saves: string[] = []
  const store = {
    async ask({ answerId, question }: Parameters<AssistantStore["ask"]>[0]) {
      running = { id: answerId, createdAt: question.createdAt }
      return { said: [] }
    },
    async save(_: string, { text }: { text: string }) {
      saves.push(text)
      return "running"
    },
    async finish(_conversation: string, id: string, end: object, written: object) {
      return (ended ??= { id, role: "assistant", createdAt: running!.createdAt, ...written, ...end } as EndedAnswer)
    },
    findAnswer: async () => ended ?? { ...running!, role: "assistant", state: "running", text: "", citations: [] },
  } as unknown as AssistantStore
  const { promise: held, resolve: release } = Promise.withResolvers<void>()
  const assistant = createAssistant({
    store,
    // Writes its last word only after it was let go, and never looks at the stop.
    async write(_, __, tell) {
      tell({ type: "delta", text: "Up to" })
      await held
      tell({ type: "delta", text: " 50 MB." })
    },
    run: async (_, operation) => operation({} as never),
    paidWork: UNSUPERVISED,
    modelProblem: async () => null,
    clock,
    log: () => {},
    stopMs: 1000,
  })
  return { assistant, clock, release, saves }
}
const read = async (events: AsyncIterable<AnswerEvent>) => Array.fromAsync(events)

test("an answer that comes to its end after a stop is interrupted, and nothing is added to it", async () => {
  const { assistant, release } = start()
  const asked = await assistant.ask("robin", "c1", "How large?")
  if (asked.status !== "started") throw new Error(asked.status)
  const { value: first } = await asked.events[Symbol.asyncIterator]().next()
  const stopping = assistant.stopAnswer("robin", "c1", first.answerId)
  await Bun.sleep(1)
  release()
  expect(await stopping).toMatchObject({ state: "interrupted", text: "Up to" })
})

test("a stop of the process ends its answers as failed and refuses another question", async () => {
  const { assistant, release } = start()
  const asked = await assistant.ask("robin", "c1", "How large?")
  if (asked.status !== "started") throw new Error(asked.status)
  const events = read(asked.events)
  await Bun.sleep(1)
  const closing = assistant.close()
  release()
  await closing
  expect((await events).map(event => (event.type === "ended" ? event.answer.state : event.type))).toEqual(["started", "delta", "failed"])
  expect(await assistant.ask("robin", "c1", "And now?").catch(error => error)).toMatchObject({ code: "unavailable" })
})

test("it is saved while it runs, and no timer is left behind it", async () => {
  const { assistant, clock, release, saves } = start()
  const asked = await assistant.ask("robin", "c1", "How large?")
  if (asked.status !== "started") throw new Error(asked.status)
  for (let round = 0; round < 3; round++) {
    await clock.untilWaitingFor(500)
    clock.advance(500)
    await Bun.sleep(1)
  }
  expect(saves).toEqual(["Up to", "Up to", "Up to"])
  release()
  expect((await read(asked.events)).at(-1)).toMatchObject({ answer: { state: "completed", text: "Up to 50 MB." } })
  expect(clock.waiting).toBe(0)
})

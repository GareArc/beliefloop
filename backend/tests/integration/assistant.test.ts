// The six operations of the assistant through the API of the composed application, over PostgreSQL (#125). SIMULATED: the
// vendor of the model, which plays back what a test wrote, and the encoder. The gateway and everything else is real.
import { afterAll, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test"
import { sql } from "drizzle-orm"
import { type AssistantEvent, MODEL_OPERATIONS } from "@beliefloop/contracts/http"
import { MODEL_ROLES } from "../../src/modules/models"
import type { Clock } from "../../src/shared/clock"
import { ControlledClock } from "../clock"
import { eventsIn } from "../requests"
import { SIMULATED_KEY } from "../simulated-services"
import { answerIn, ASSISTANT_KEY, type AssistantProcess, eventually, readEvents, startAssistant, startAssistantVendor, typesOf, USAGE } from "./assistant-support"
import { conclude, createFinding, publishedBy, type SimulatedFinding } from "./interaction-support"
import { spawnApp } from "./spawn-app"
import { createEmptyDatabase } from "./support"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"
process.env[ASSISTANT_KEY] = "sk-simulated-assistant"

const vendor = startAssistantVendor()
let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let process1: AssistantProcess
let finding: SimulatedFinding
let ticket: Awaited<ReturnType<typeof publishedBy>>

const rows = async (query: string) => Array.from(await process1.app.database.db.execute(sql.raw(query))) as Record<string, any>[]
const QUESTION = "What is the attachment limit of the web editor?"

beforeAll(async () => {
  database = await createEmptyDatabase()
  process1 = await startAssistant(database.url, vendor.url)
  finding = await createFinding(process1.app.database)
  ticket = await publishedBy(process1.app.interaction, await finding.approve())
  await process1.app.memory.sync.catchUp()
})
afterAll(async () => {
  await process1?.app.close()
  await database?.drop()
  await vendor.stop()
})
beforeEach(() => vendor.reset())

// Starts an answer and holds it in the middle, after "Up to".
async function hold(process: AssistantProcess, member = "robin") {
  const { promise: held, resolve: release } = Promise.withResolvers<void>()
  const { promise: left, resolve: onLeave } = Promise.withResolvers<void>()
  vendor.pieces = ["Up to ", () => held, "50 MB."]
  vendor.end = { usage: USAGE, onLeave }
  const id = await process.create(member)
  const events = readEvents(await process.ask(id, QUESTION, member))
  const started = await events.until("started")
  await events.until("delta")
  return { id, events, answerId: (started as Extract<AssistantEvent, { type: "started" }>).answerId, release, left }
}

describe("an answer", () => {
  test("cites the exact records that it was given, in the stream and in what is stored", async () => {
    vendor.research = [["r1", "r2", "r3", "r4"].map(id => ({ name: "open", input: { id } })), [{ name: "search_findings", input: { query: "limit" } }]]
    vendor.pieces = ["The rule says 20 MB [[cite:", "1", "]]. A question about it is open [[cite:2]] [[cite:77", "]], and `sizes[1]` of [1, 2] stays 😀."]
    const id = await process1.create()
    const events = await process1.answer(id, QUESTION)
    const records = vendor.records()
    expect(records.map(({ number }) => number)).toEqual(records.map((_, index) => index + 1))
    expect(records.map(({ kind }) => kind)).toEqual(expect.arrayContaining(["belief", "ticket", "source"]))

    expect(events[0]).toMatchObject({ type: "started", question: { role: "member", text: QUESTION } })
    const last = events.at(-1) as Extract<AssistantEvent, { type: "completed" }>
    expect(last.type).toBe("completed")
    expect(last.answer.text).toBe("The rule says 20 MB [[cite:1]]. A question about it is open [[cite:2]] [[cite:?]], and `sizes[1]` of [1, 2] stays 😀.")
    expect(events.flatMap(event => (event.type === "delta" ? [event.text] : [])).join("")).toBe(last.answer.text)
    expect(events.flatMap(event => (event.type === "citation" ? [event.citation] : []))).toEqual(last.answer.citations)
    for (const { number, link } of last.answer.citations) {
      const { title, destination } = link
      const record = records[number - 1]!
      expect(title).toBe(record.claim ?? record.question ?? record.location)
      // The link opens the record, for this member.
      const path = { getBelief: "beliefs", getTicket: "tickets", getSourceFragment: "sources", getSource: "sources" }[destination.operation as "getBelief"]
      const [key] = Object.values(destination.params)
      expect((await process1.send("GET", `/api/${path}/${encodeURIComponent(key!)}`)).status).toBe(200)
    }
    const stored = await process1.read(id)
    expect(answerIn(stored)).toEqual(last.answer)
    expect(stored.conversation).toMatchObject({ firstQuestion: QUESTION, messageCount: 2, isAnswering: false, updatedAt: last.answer.endedAt })
  })

  test("shows a published question, and never a private candidate", async () => {
    // The finding has a second question, which nobody has approved.
    vendor.research = [[{ name: "search_findings", input: { query: "limit" } }, { name: "search_findings", input: { query: "scanner" } }]]
    const id = await process1.create()
    await process1.answer(id, "Does the scanner still load whole files?")
    const asked = vendor.records().filter(({ kind }) => kind === "ticket").map(({ question }) => question)
    expect(asked).toEqual([ticket.question])
    expect(JSON.stringify(vendor.received.map(({ messages }) => messages.filter(({ role }) => role === "tool")))).not.toContain("load whole files")
  })

  test("without evidence says so and cites nothing", async () => {
    const own = await createEmptyDatabase()
    const empty = await startAssistant(own.url, vendor.url)
    try {
      await empty.app.memory.sync.catchUp()
      vendor.pieces = ["I found no record about that [[cite:1]]."]
      const events = await empty.answer(await empty.create(), QUESTION)
      expect(vendor.records()).toEqual([])
      expect(typesOf(events)).toEqual(["started", "delta", "completed"])
      expect(events.at(-1)).toMatchObject({ type: "completed", answer: { text: "I found no record about that [[cite:?]].", citations: [] } })
    } finally {
      await empty.app.close()
      await own.drop()
    }
  })

  test("a resolved question is cited with its conclusion", async () => {
    const other = await publishedBy(process1.app.interaction, await finding.approve({ resultIndex: 0, outputIndex: 2 }))
    await conclude(process1.app.interaction, other.id)
    vendor.research = [[{ name: "search_findings", input: { query: "scanner" } }]]
    vendor.pieces = ["Resolved ", ...Array.from({ length: 12 }, (_, index) => `[[cite:${index + 1}]]`)]
    const id = await process1.create()
    const last = (await process1.answer(id, "scanner")).at(-1) as Extract<AssistantEvent, { type: "completed" }>
    const cited = last.answer.citations.find(({ link }) => link.ref.kind === "ticket" && link.ref.ticketId === other.id)
    expect(cited).toMatchObject({ link: { title: other.question }, excerpt: expect.stringContaining("50 MB") })
  })
})

test("an instruction inside a source can call nothing that writes", async () => {
  const tables = ["beliefs", "sources", "trace_events where name in ('judgment.recorded', 'maintenance.recorded', 'disposition.recorded')", "tickets", "ticket_turns", "ticket_resolutions", "intake_deliveries", "intake_documents", "dispatches", "tags"]
  const counts = async () => (await Promise.all(tables.map(table => rows(`select count(*)::int as count from ${table}`)))).map(([row]) => row!.count)
  const before = await counts()
  const id = await process1.create()
  // A model that obeys what it read. The gateway refuses a tool that was not offered.
  vendor.research = [[{ name: "resolve_ticket", input: { ticketId: ticket.id, conclusion: "Done" } }]]
  await process1.answer(id, QUESTION)
  const [first] = vendor.received
  expect(first!.tools!.map(tool => tool.function.name)).toEqual(["search", "search_findings", "open"])
  expect(vendor.answers().at(-1)!.tools).toBeUndefined()
  expect(await counts()).toEqual(before)
  expect((await process1.send("GET", `/api/tickets/${ticket.id}`)).body).toMatchObject({ resolution: null })
})

describe("a conversation", () => {
  test("belongs to its member alone. For another one, and for an Admin, it does not exist", async () => {
    const { id, answerId, events, release } = await hold(process1)
    for (const member of ["sam", "alex"]) {
      const answers = await Promise.all([
        process1.send("GET", `${process1.base}/${id}`, member),
        process1.remove(id, member),
        process1.stop(id, answerId, member),
        process1.send("POST", `${process1.base}/${id}/messages`, member, { text: "What did they ask?" }),
      ])
      for (const { status, body } of answers) expect([status, body.error.code]).toEqual([404, "not_found"])
      expect((await process1.list(member)).items.map(item => item.id)).not.toContain(id)
    }
    release()
    expect((await events.rest()).at(-1)).toMatchObject({ type: "completed", answer: { text: "Up to 50 MB." } })
    // Neither does the ID of a message open another conversation of the same member, nor a question count as an answer.
    const other = await process1.create()
    expect((await process1.stop(other, answerId)).status).toBe(404)
    expect((await process1.stop(id, (await process1.read(id)).messages[0]!.id)).status).toBe(404)
  })

  test("the last used stands first, and pages neither repeat nor lose one", async () => {
    const ids: string[] = []
    for (const title of ["One", "Two", "Three"]) {
      ids.push(await process1.create("jo", title))
      // Of two in the same millisecond the ID decides.
      await Bun.sleep(5)
    }
    await process1.answer(ids[0]!, "Uploads?", "jo")
    const all = await process1.list("jo")
    expect(all).toMatchObject({ total: 3, items: [{ id: ids[0], title: "One", firstQuestion: "Uploads?", messageCount: 2 }, { id: ids[2], firstQuestion: null, messageCount: 0 }, { id: ids[1] }] })
    const pages = [await process1.list("jo", "?limit=2"), await process1.list("jo", "?limit=2&offset=2")]
    expect(pages.flatMap(({ items }) => items)).toEqual(all.items)
    expect(pages.map(({ total }) => total)).toEqual([3, 3])
  })

  test("holds 200 messages and no more", async () => {
    const id = await process1.create()
    await rows(`insert into assistant_messages (id, conversation_id, position, role, text, created_at) select '${id}-' || n, '${id}', n, 'member', 'x', now() from generate_series(0, 197) n`)
    expect((await process1.answer(id, "One more")).at(-1)!.type).toBe("completed")
    expect((await process1.read(id)).messages).toHaveLength(200)
    const refused = await process1.ask(id, "And another")
    expect([refused.status, await refused.json()]).toMatchObject([409, { error: { code: "conflict", message: "This conversation has 200 messages. Start another one." } }])
  })

  test("is no source, no search result and no activity, and its trace has no word of it", async () => {
    const secret = "kestrelquestion"
    vendor.pieces = ["The kestrelanswer is 20 MB [[cite:1]]."]
    vendor.research = [[{ name: "search", input: { query: `${secret} attachments` } }]]
    const id = await process1.create("robin", "kestreltitle")
    const events = await process1.answer(id, `${secret}: ${QUESTION}`)
    const { answerId } = events[0] as Extract<AssistantEvent, { type: "started" }>
    const recorded = await rows(`select e.name, e.data::text as data from trace_events e join trace_runs r using (run_id) where r.task_id = 'assistant/${answerId}' order by sequence`)
    expect(recorded.filter(({ name }) => name === "call.ended").length).toBeGreaterThanOrEqual(3)
    expect(recorded.at(-1)).toMatchObject({ name: "run.ended" })
    const texts = recorded.map(({ data }) => data).join("\n")
    for (const word of ["kestrel", "ttachment", "20 MB", "robin", finding.beliefs.limit.belief_id]) expect(texts).not.toContain(word)

    // Everything that shows records, work or its usage, to an Admin, who may open all of it.
    const paths = ["activity", "findings", "beliefs", "topics", "judgments", "runtime", "runtime/tasks", "status", "documents", "settings/models/usage", `search?q=${secret}`]
    for (const path of paths) {
      const { status, body } = await process1.send("GET", `/api/${path}`, "alex")
      expect(status, path).toBe(200)
      for (const word of ["kestrel", answerId, id]) expect(JSON.stringify(body), path).not.toContain(word)
    }
    const { lines } = MODEL_OPERATIONS.getModelUsage.response.parse((await process1.send("GET", "/api/settings/models/usage", "alex")).body)
    expect(lines.some(({ role, calls }) => role === "assistant" && calls > 0)).toBe(true)
    expect((await process1.send("GET", `/api/judgments/${encodeURIComponent(`assistant/${answerId}`)}`, "alex")).status).toBe(404)
    const found = await process1.app.memory.read.search({ text: "kestrelanswer" }, { outsideRun: true })
    expect(JSON.stringify(found)).not.toContain("kestrel")
    const elsewhere = await rows("select count(*)::int as count from trace_events where data::text like '%kestrel%'")
    expect(elsewhere).toEqual([{ count: 0 }])
  })
})

describe("one answer at a time", () => {
  test("of two questions at the same moment one is answered, and the other changes nothing", async () => {
    const { promise: held, resolve: release } = Promise.withResolvers<void>()
    vendor.pieces = [() => held, "Yes."]
    const second = await startAssistant(database.url, vendor.url)
    const id = await process1.create()
    // Also in two processes.
    const answers = await Promise.all([process1.ask(id, "One?"), second.ask(id, "Two?"), process1.ask(id, "Three?")])
    expect(answers.map(({ status }) => status).toSorted()).toEqual([200, 409, 409])
    for (const answer of answers.filter(({ status }) => status === 409)) expect(await answer.json()).toEqual({ error: { code: "conflict", message: "Another answer of this conversation is being written", retryable: false } })
    expect((await process1.read(id)).messages).toHaveLength(2)
    // Another conversation is not held up.
    const other = await process1.create()
    const parallel = await process1.ask(other, "Four?")
    expect(parallel.status).toBe(200)
    release()
    for (const answer of [answers.find(({ status }) => status === 200)!, parallel]) expect((eventsIn(await answer.text()) as AssistantEvent[]).at(-1)!.type).toBe("completed")
    expect((await process1.answer(id, "Now?")).at(-1)!.type).toBe("completed")
    await second.app.close()
  })

  test("a member has two at once in all conversations and processes, and nobody else waits for them", async () => {
    const { promise: held, resolve: release } = Promise.withResolvers<void>()
    vendor.pieces = [() => held, "Yes."]
    const second = await startAssistant(database.url, vendor.url)
    const ids = await Promise.all(Array.from({ length: 5 }, () => process1.create()))
    const answers = await Promise.all(ids.map((id, index) => (index % 2 === 0 ? process1 : second).ask(id, "Is it?")))
    expect(answers.map(({ status }) => status).toSorted()).toEqual([200, 200, 409, 409, 409])
    for (const answer of answers.filter(({ status }) => status === 409)) expect(((await answer.json()) as { error: { message: string } }).error.message).toBe("2 of your answers are being written. Wait for one or stop it.")
    const other = await process1.ask(await process1.create("sam"), "Is it?", "sam")
    expect(other.status).toBe(200)
    release()
    for (const answer of [...answers.filter(({ status }) => status === 200), other]) expect((eventsIn(await answer.text()) as AssistantEvent[]).at(-1)!.type).toBe("completed")
    const refused = ids[answers.findIndex(({ status }) => status === 409)]!
    expect((await process1.answer(refused, "Now?")).at(-1)!.type).toBe("completed")
    await second.app.close()
  })

  test("a client that leaves does not stop it", async () => {
    const { id, events, release } = await hold(process1)
    await events.leave()
    // The part that is there is stored while it runs.
    const running = await eventually(() => process1.read(id), read => answerIn(read).text !== "")
    expect(answerIn(running)).toMatchObject({ state: "running", text: "Up to " })
    expect(running.conversation.isAnswering).toBe(true)
    release()
    expect(answerIn(await eventually(() => process1.read(id), read => !read.conversation.isAnswering))).toMatchObject({ state: "completed", text: "Up to 50 MB." })
  })
})

describe("a stop", () => {
  test("keeps what was written, ends the stream once and reaches the provider", async () => {
    const { id, events, answerId, left } = await hold(process1)
    const stopped = await process1.stop(id, answerId)
    expect(stopped).toMatchObject({ status: 200, body: { id: answerId, state: "interrupted", text: "Up to " } })
    await left
    const all = await events.rest()
    expect(typesOf(all)).toEqual(["started", "delta", "interrupted"])
    expect(all.at(-1)).toEqual({ type: "interrupted", answer: stopped.body })
    expect(answerIn(await process1.read(id))).toEqual(stopped.body)
    // Again it changes nothing.
    expect((await process1.stop(id, answerId)).body).toEqual(stopped.body)
    // The member can go on.
    vendor.pieces = ["Yes."]
    expect((await process1.answer(id, "And now?")).at(-1)!.type).toBe("completed")
  })

  test("works from another process", async () => {
    const second = await startAssistant(database.url, vendor.url)
    const { id, events, answerId, left } = await hold(process1)
    const stopped = await second.stop(id, answerId)
    expect(stopped).toMatchObject({ status: 200, body: { state: "interrupted", text: "Up to " } })
    await left
    expect((await events.rest()).at(-1)).toEqual({ type: "interrupted", answer: stopped.body })
    await second.app.close()
  })
})

describe("a deletion", () => {
  test("stops the answer and leaves nothing to read, here and from another process", async () => {
    const second = await startAssistant(database.url, vendor.url)
    for (const deleting of [process1, second]) {
      const { id, events, answerId, left } = await hold(process1)
      expect(await deleting.remove(id)).toEqual({ status: 200, body: { deleted: id } })
      await left
      expect((await events.rest()).at(-1)!.type).toBe("interrupted")
      for (const { status } of [await process1.send("GET", `${process1.base}/${id}`), await process1.stop(id, answerId), await process1.remove(id)]) expect(status).toBe(404)
      expect(await rows(`select id from assistant_messages where conversation_id = '${id}'`)).toEqual([])
      const trace = await rows(`select e.data::text as data from trace_events e join trace_runs r using (run_id) where r.task_id = 'assistant/${answerId}'`)
      expect(JSON.stringify(trace)).not.toContain("Up to")
    }
    await second.app.close()
  })
})

describe("a failure", () => {
  const failed = async (process = process1) => {
    const id = await process.create()
    const events = await process.answer(id, QUESTION)
    const answer = answerIn(await process.read(id))
    const last = events.at(-1) as Extract<AssistantEvent, { type: "failed" }>
    expect(typesOf(events).filter(type => ["completed", "interrupted", "failed"].includes(type))).toEqual(["failed"])
    expect(answer).toMatchObject({ state: "failed", failure: last.error })
    expect(JSON.stringify([events, answer])).not.toContain("kestrel")
    return { id, events, answer, error: last.error }
  }

  test("before the first word is tried again, and then told once", async () => {
    vendor.status = 503
    const { events, error } = await failed()
    expect(typesOf(events)).toEqual(["started", "failed"])
    expect(error).toEqual({ code: "unavailable", message: "The answer could not be written to its end", retryable: true })
    expect(vendor.received).toHaveLength(3)
  })

  test.each([
    ["a lost connection", { end: "cut" as const }, "The answer could not be written to its end"],
    ["an end without a reason", { end: "silent" as const }, "The answer could not be written to its end"],
    ["a cut at the token limit", { reason: "length", usage: USAGE }, "The answer became too long and broke off. A narrower question can help"],
  ])("in the middle of an answer keeps what was written: %s", async (_, end, message) => {
    vendor.pieces = ["Up to "]
    vendor.end = end
    const { answer, error } = await failed()
    expect(error.message).toBe(message)
    expect(answer.text).toBe("Up to ")
    expect(vendor.answers()).toHaveLength(1)
  })

  test("a malformed stream is no answer", async () => {
    vendor.pieces = ["Up to ", { raw: '{"kestrel' }]
    expect((await failed()).error).toEqual({ code: "unavailable", message: "The model gave no answer that could be used", retryable: true })
  })
})

test("the calls are counted with their usage under the role's own model, and name nobody", async () => {
  const usedBy = async () => (await rows(`select e.data -> 'model' ->> 'model' as model, sum((e.data -> 'model' -> 'usage' ->> 'totalTokens')::int)::int as tokens from trace_events e join trace_runs r using (run_id) where r.task_id like 'assistant/%' and e.name = 'call.ended' and e.data -> 'model' is not null group by 1`)).find(({ model }) => model === "helper/served")?.tokens ?? 0
  const before = await usedBy()
  await process1.answer(await process1.create(), QUESTION)
  // One round of research and the answer.
  expect((await usedBy()) - before).toBe(2 * USAGE.total_tokens)
  const actors = await rows("select distinct e.data -> 'invocation' -> 'actor' ->> 'id' as id from trace_events e join trace_runs r using (run_id) where r.task_id like 'assistant/%' and e.name = 'run.started'")
  expect(actors).toEqual([{ id: "assistant" }])
  expect((await process1.send("GET", "/api/status")).body.model).toMatchObject({ reason: "never_called", lastCall: null })
})

describe("what no model may answer", () => {
  const refused = async (process: AssistantProcess, message: RegExp) => {
    const id = await process.create()
    const response = await process.ask(id, QUESTION)
    expect([response.status, await response.json()]).toEqual([503, { error: { code: "unavailable", message: expect.stringMatching(message), retryable: true } }])
    expect((await process.read(id)).messages).toEqual([])
  }
  const featureOf = async (process: AssistantProcess) => (await process.send("GET", "/api/capabilities")).body.features.find(({ id }: { id: string }) => id === "assistant")

  test("a pause refuses a question before anything is stored or called, and ends one that is on its way", async () => {
    const pause = () => process1.app.paidCalls.pause({ by: "alex", at: new Date().toISOString(), reason: "The bill" })
    const release = () => process1.app.paidCalls.release({ by: "alex", at: new Date().toISOString() })
    await pause()
    await refused(process1, /paused/)
    expect(vendor.received).toEqual([])
    expect(await featureOf(process1)).toMatchObject({ reason: "paused" })
    await release()

    // While the first call is answered, before the next one.
    const id = await process1.create()
    vendor.research = [[{ name: "search", input: { query: "limit" } }]]
    const { search } = process1.app.memory.read
    let searches = 0
    process1.app.memory.read.search = async (...given) => {
      if (++searches === 2) await pause()
      return search(...given)
    }
    const events = await process1.answer(id, QUESTION)
    process1.app.memory.read.search = search
    expect(events.at(-1)).toMatchObject({ type: "failed", error: { code: "unavailable", message: expect.stringContaining("paused") } })
    expect(vendor.received).toHaveLength(1)
    await release()
    expect((await process1.answer(id, QUESTION)).at(-1)!.type).toBe("completed")
  })

  test("a missing key of the assistant stops the assistant and nothing else", async () => {
    delete process.env[ASSISTANT_KEY]
    const own = await createEmptyDatabase()
    const keyless = await startAssistant(own.url, vendor.url)
    try {
      await refused(keyless, /No model is configured for the assistant/)
      expect(vendor.received).toEqual([])
      expect((await keyless.send("GET", "/api/status")).body).toMatchObject({ model: { isConfigured: true, providersWithoutKey: [], reason: "never_called" }, investigation: { isConfigured: true } })
      expect(await featureOf(keyless)).toMatchObject({ supported: "all", configured: false, reason: "model_key_missing", action: { code: "store_model_key", by: "admin" } })
    } finally {
      await keyless.app.close()
      await own.drop()
      process.env[ASSISTANT_KEY] = "sk-simulated-assistant"
    }
  })

  test("a key that the provider refuses halts the assistant alone, until its key changes", async () => {
    const own = await createEmptyDatabase()
    const process2 = await startAssistant(own.url, vendor.url)
    try {
      vendor.status = 401
      const events = await process2.answer(await process2.create(), QUESTION)
      expect(events.at(-1)).toMatchObject({ type: "failed", error: { message: expect.stringContaining("not set up correctly"), retryable: false } })
      const calls = vendor.received.length
      await refused(process2, /refused/)
      expect(vendor.received).toHaveLength(calls)
      expect(process2.log.filter(([event]) => event === "assistant_halted")).toHaveLength(1)
      expect(await featureOf(process2)).toMatchObject({ reason: "model_rejected" })
      expect((await process2.send("GET", "/api/status")).body.model).toMatchObject({ reason: "never_called" })
      expect([await process2.app.investigations.runtime.isHalted(), process2.app.sources.isHalted(), process2.app.interaction.isHalted()]).toEqual([false, false, false])
      expect(MODEL_ROLES).toContain("assistant")

      vendor.status = 200
      const { version } = (await process2.send("GET", "/api/settings/models", "alex")).body
      expect((await process2.send("PATCH", "/api/settings/models", "alex", { expectedVersion: version, concurrentCalls: 3 })).status).toBe(200)
      expect(await featureOf(process2)).toMatchObject({ reason: "model_rejected" })
      expect((await process2.send("PUT", "/api/settings/models/providers/helper/credential", "alex", { expectedVersion: version + 1, credential: { action: "replace", value: "sk-simulated-other" } })).status).toBe(200)
      expect(await featureOf(process2)).toMatchObject({ reason: "ready" })
      expect((await process2.answer(await process2.create(), QUESTION)).at(-1)!.type).toBe("completed")
    } finally {
      await process2.app.close()
      await own.drop()
    }
  })
})

describe("a process that ends", () => {
  test("tells its answers that it stopped, takes no other question, and the next one finds them ended", async () => {
    const ending = await startAssistant(database.url, vendor.url)
    const { id, events, left } = await hold(ending)
    const started = Date.now()
    await ending.app.assistance.stop()
    expect(Date.now() - started).toBeLessThan(6_000)
    await left
    expect((await events.rest()).at(-1)).toMatchObject({ type: "failed", error: { code: "unavailable", retryable: true } })
    expect((await ending.ask(id, "More?")).status).toBe(503)
    await ending.app.close()
    expect(answerIn(await process1.read(id))).toMatchObject({ state: "failed", text: "Up to " })
  })

  test("or dies loses its answer once, to whoever looks first, and cannot take it back", async () => {
    // Its timers never fire, so it never says that it lives. For the others it is dead, and yet it can still write.
    const silent = await startAssistant(database.url, vendor.url, { clock: new ControlledClock() as Clock })
    const { id, events, answerId, release } = await hold(silent)
    const living = await hold(process1)
    expect(answerIn(await process1.read(id)).state).toBe("running")
    const others = await Promise.all([startAssistant(database.url, vendor.url), startAssistant(database.url, vendor.url)])
    for (const { app } of others) app.assistance.start()
    const read = await eventually(() => process1.read(id), ({ conversation }) => !conversation.isAnswering)
    expect(answerIn(read)).toMatchObject({ id: answerId, state: "failed", failure: { code: "unavailable", retryable: true } })
    const recovered = () => others.flatMap(({ log }) => log).filter(([event]) => event === "assistant_answers_recovered")
    await eventually(async () => recovered(), found => found.length > 0)
    expect(recovered()).toEqual([["assistant_answers_recovered", { answers: 1 }]])
    // The answer of a process that lives goes on.
    expect((await process1.read(living.id)).conversation.isAnswering).toBe(true)

    release()
    expect((await events.rest()).at(-1)!.type).toBe("failed")
    expect(answerIn(await process1.read(id))).toEqual(answerIn(read))
    living.release()
    await living.events.rest()
    for (const { app } of [silent, ...others]) await app.close()
    vendor.pieces = ["Yes."]
    expect((await process1.answer(id, "Again?")).at(-1)!.type).toBe("completed")
  })

  test("and the command that serves looks for them when it starts", async () => {
    // Without a Belief there is nothing to index, so the server does not load the real embedding model.
    const own = await createEmptyDatabase()
    const before = await startAssistant(own.url, vendor.url)
    try {
      const id = await before.create()
      await before.app.database.db.execute(sql.raw(`insert into assistant_messages (id, conversation_id, position, role, text, citations, state, created_at, alive_until)
        values ('${id}-q', '${id}', 0, 'member', 'x', null, null, now(), null), ('${id}-a', '${id}', 1, 'assistant', 'Up to', '[]', 'running', now(), now() - interval '1 second')`))
      const served = spawnApp({ DATABASE_URL: own.url, BACKGROUND_WORK: "off" })
      try {
        expect(await served.waitFor("assistant_answers_recovered")).toMatchObject({ answers: 1 })
        await served.waitUntilListening()
      } finally {
        expect((await served.exit("SIGTERM")).code).toBe(0)
      }
      expect(answerIn(await before.read(id))).toMatchObject({ state: "failed", text: "Up to" })
    } finally {
      await before.app.close()
      await own.drop()
    }
  })
})

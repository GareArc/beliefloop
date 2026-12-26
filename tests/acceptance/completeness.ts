import { type AssistantEvent, destinationOf, type EntityRef } from "../../contracts/http"
import { DOCUMENTS } from "../../evals/development/scenario"
import type { Browser } from "./client"
import { ACCEPTANCE } from "./people"

// What a member and an Admin do with the whole product (#113), on the installation that the other checks of run.ts have
// filled. Every number is compared with something that did not come from the same operation: the rows, the simulated model
// or other operations.

export type Tools = {
  ana: Browser
  ben: Browser
  browser(): Browser
  check(point: string, what: string, body: () => Promise<string | void>): Promise<void>
  equal(what: string, actual: unknown, expected: unknown): void
  holds(what: string, isTrue: unknown): void
  until<T>(what: string, probe: () => Promise<T | null | undefined | false>, seconds?: number): Promise<T>
  query(text: string): Promise<string>
  rowsOf(tables: string[]): Promise<Record<string, string>>
  restart(): Promise<void>
  // How often each role asked the simulated model.
  asked(): Promise<Record<string, number>>
  control(path: string): Promise<unknown>
}

// Nothing that somebody reads, marks or asks may change one of these.
const COGNITION = ["tickets", "ticket_turns", "ticket_resolutions", "belief_revisions", "belief_heads", "sources", "commits", "seeds", "candidates", "intake_deliveries"]
const PERSONAL = ["member_preferences", "saved_filters", "notification_preferences", "notifications", "assistant_conversations", "assistant_messages"]
const REPOSITORY = { owner: "example", name: "harbor" }

export function completeness({ ana, ben, browser, check, equal, holds, until, query, rowsOf, restart, asked, control }: Tools) {
  const count = async (from: string) => Number(await query(`select count(*) from ${from}`))
  const idOf = async (person: Browser) => (await person.call("getSession")).member.id
  // Opens a record with the operation that its reference names.
  const open = (person: Browser, ref: EntityRef) => {
    const { operation, params, query } = destinationOf(ref)
    return person.call(operation, { params, query } as never)
  }
  const kept = { conversation: "", filter: "", inbox: [] as string[] }

  // C. From a Belief up to its captures and down to what rests on it.
  async function evidence(ticketId: string, laterId: string): Promise<void> {
    await check("C-1", "the graph of the answer leads up to the recorded words and down to the later question", async () => {
      const ticket = await ben.call("getTicket", { params: { ticketId } })
      const [answer] = ticket.resolution!.processing.beliefs
      const beliefKey = `${answer!.ref.belief_id}@${answer!.ref.revision}`
      const { root, graph } = await ben.call("getBeliefGraph", { params: { beliefKey }, query: { direction: "both", depth: 10, nodes: 200 } })
      equal("the root", root, `belief:${beliefKey}`)
      const ends = new Set([...graph.nodes, ...graph.gaps].map(({ id }) => id))
      holds("closed", graph.edges.every(({ from, to }) => ends.has(from) && ends.has(to)))
      holds("complete", graph.isComplete)
      holds("the Ticket that it answers", graph.edges.some(({ type, from, to }) => type === "answered_in" && from === root && to === `ticket:${ticketId}`))
      const cites = graph.edges.filter(({ type, from }) => type === "cites" && from === root).flatMap(({ citations }) => citations)
      equal("its capture", cites.map(({ source_id }) => source_id), ticket.resolution!.processing.sources.map(({ source_id }) => source_id))
      for (const { source_id: sourceId, locator } of cites) {
        const { lines } = await ben.call("getSourceFragment", { params: { sourceId }, query: locator ? { locator } : {} })
        holds("the cited lines", lines.length > 0)
      }
      for (const node of graph.nodes) if (node.kind === "belief") await ben.call("getBelief", { params: { beliefKey: node.id.slice("belief:".length) } })
      const impact = await ben.call("getBeliefImpact", { params: { beliefKey }, query: { nodes: 200 } })
      const affected = impact.tickets.map(({ finding }) => finding.id)
      // Found again from the other side, in what each Ticket itself names.
      const reached = new Set([beliefKey, ...impact.beliefs.map(({ belief }) => `${belief.ref.belief_id}@${belief.ref.revision}`)])
      const { items } = await ben.call("listFindings", { query: { limit: 100 } })
      const naming: string[] = []
      for (const { id } of items) {
        const { target, premises } = await ben.call("getTicket", { params: { ticketId: id } })
        if ([target, ...premises].some(ref => ref && reached.has(`${ref.belief_id}@${ref.revision}`))) naming.push(id)
      }
      equal("the affected Tickets", affected.toSorted(), naming.toSorted())
      holds("the later question", affected.includes(laterId))
      return `${graph.nodes.length} records, ${graph.edges.length} links, ${impact.beliefs.length} dependent Beliefs, ${affected.length} Tickets`
    })
    await check("C-2", "a pull request, a document and a conclusion each lead to what became of them", async () => {
      const notes: string[] = []
      const { items } = await ben.call("listPullRequests", { params: REPOSITORY })
      const { number } = items.find(({ processing }) => processing.state === "admitted")!
      for (const subject of [{ repository: "example/harbor", number }, { document: DOCUMENTS.rule.name, version: 1 }, { ticketId }]) {
        const { capture, direct, attempts, usage, missing } = await ben.call("getProvenance", { query: subject })
        const sourceId = capture!.ref.source_id
        const citing = await query(`select count(distinct belief_id) from belief_revisions where revision = 1 and basis -> 'source_refs' @> '[{"source_id": "${sourceId}"}]'`)
        equal("the Beliefs that cite the capture", direct.beliefs.length, Number(citing))
        holds("an attempt with its usage", attempts.length > 0 && usage.every(({ calls }) => calls > 0) && missing.length === 0)
        for (const { citations } of direct.beliefs) for (const { source_id, locator } of citations) await ben.call("getSourceFragment", { params: { sourceId: source_id }, query: locator ? { locator } : {} })
        notes.push(`${Object.values(subject).join(" ")}: ${direct.beliefs.length} Beliefs`)
      }
      return notes.join(", ")
    })
  }

  // The search over everything that a member may read.
  async function discovery(ticketId: string): Promise<void> {
    await check("C-3", "one search finds records of several kinds, each opens, and what is related stands in the records", async () => {
      const { items } = await ben.call("discover", { query: { q: "limit", limit: 50 } })
      const kinds = new Set(items.map(({ entity }) => entity.ref.kind))
      holds("Tickets and Beliefs", kinds.has("ticket") && kinds.has("belief"))
      for (const { entity } of items) await open(ben, entity.ref)
      const { suggestions } = await ben.call("suggest", { query: { q: "lim" } })
      holds("suggestions", suggestions.length > 0)
      const related = JSON.stringify(await ben.call("listRelated", { params: { key: `ticket:${ticketId}` } }))
      const { resolution } = await ben.call("getTicket", { params: { ticketId } })
      holds("the answer is related", resolution!.processing.beliefs.every(({ ref }) => related.includes(ref.belief_id)))
      return `${items.length} hits: ${[...kinds].toSorted().join(", ")}`
    })
  }

  // D.
  async function inbox(ticketId: string): Promise<void> {
    await check("D", "a published question, a mention and an answer each reach whom they concern, once", async () => {
      const [a, b] = [await idOf(ana), await idOf(ben)]
      const listOf = async (person: Browser) => (await person.call("listNotifications", { query: { limit: 100 } })).items
      const about = (items: Awaited<ReturnType<typeof listOf>>) => items.filter(({ target }) => target.type === "ticket" && target.ticketId === ticketId).map(({ kind }) => kind).toSorted()
      // Ben named Ana, and resolved a Ticket on which Ana had commented. The conclusion was that of Ben.
      const [ofAna, ofBen] = await until("everybody is told", async () => {
        const both = await Promise.all([listOf(ana), listOf(ben)])
        return about(both[0]).includes("ticket_resolved") && both[1].some(({ kind }) => kind === "conclusion_admitted") && both
      })
      equal("Ana", about(ofAna), ["finding_published", "mentioned", "ticket_resolved"])
      equal("Ben", about(ofBen), ["finding_published"])
      equal("who named Ana", ofAna.find(({ kind }) => kind === "mentioned")!.actor!.id, b)
      equal("rows of both", [ofAna.length, ofBen.length], [await count(`notifications where member_id = '${a}'`), await count(`notifications where member_id = '${b}'`)])
      const before = await rowsOf(COGNITION)
      const [first] = ofAna
      const notificationId = first!.id
      equal("one of somebody else", (await ben.refused("markNotificationRead", { params: { notificationId }, body: { read: true } })).code, "not_found")
      await ana.call("markNotificationRead", { params: { notificationId }, body: { read: true } })
      equal("unread", (await ana.call("countUnreadNotifications")).unread, ofAna.length - 1)
      const { asOf } = await ana.call("listNotifications")
      equal("marked", (await ana.call("markAllNotificationsRead", { body: { before: asOf } })).marked, ofAna.length - 1)
      equal("of Ben", (await ben.call("countUnreadNotifications")).unread, ofBen.length)
      equal("the records", await rowsOf(COGNITION), before)
      await ben.call("updateNotificationPreferences", { body: { inApp: { pinned_topic: false } } })
      kept.inbox = ofBen.map(({ id }) => id)
      return `${ofAna.length} for Ana, ${ofBen.length} for Ben`
    })
  }

  // F.
  async function measurement(): Promise<void> {
    const period = () => ({ from: new Date(Date.now() - 86_400_000).toISOString(), to: new Date(Date.now() + 3_600_000).toISOString() })
    await check("F-1", "the dashboard agrees with the rows and with the lists", async () => {
      const { now, inPeriod } = await ben.call("getAnalyticsOverview", { query: period() })
      const heads = async (state: string) => count(`belief_heads h join belief_revisions r on r.belief_id = h.belief_id and r.revision = h.revision where r.state = '${state}'`)
      const resolved = await count("ticket_resolutions")
      const tickets = await count("tickets")
      equal("Tickets", [now.tickets, inPeriod.ticketsPublished, inPeriod.ticketsResolved], [{ open: tickets - resolved, resolved }, tickets, resolved])
      equal("the list of Tickets", (await ben.call("listFindings", { query: { status: "open", limit: 1 } })).total, now.tickets.open)
      equal("Beliefs", now.beliefs, { active: await heads("active"), retired: await heads("retired") })
      equal("the list of Beliefs", (await ben.call("listBeliefs", { query: { state: "active", limit: 1 } })).total, now.beliefs.active)
      equal("members", now.members, await count("members where is_active"))
      const [trend, beliefs, sources, topics] = [
        await ben.call("getTicketTrends", { query: period() }),
        await ben.call("getBeliefTrends", { query: period() }),
        await ben.call("getSourceStatistics", { query: period() }),
        await ben.call("getTopicDistribution", { query: period() }),
      ]
      const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
      equal("published by day", [sum(trend.buckets.map(({ published }) => published)), trend.totals.published, topics.total], [tickets, tickets, tickets])
      equal("Beliefs by day", sum(beliefs.buckets.map(({ recorded }) => sum(Object.values(recorded)))), inPeriod.beliefsRecorded)
      equal("documents", sources.documents.versions.found, await count("intake_document_versions"))
      return `${tickets} Tickets, ${now.beliefs.active} active Beliefs`
    })
    await check("F-2", "the usage is what the simulated model was asked, without the private reviews", async () => {
      const usage = await until("nothing asks any more", async () => {
        const before = await asked()
        const answer = await ben.call("getUsageStatistics", { query: period() })
        await Bun.sleep(3000)
        return Bun.deepEquals(before, await asked()) && { answer, before }
      })
      const { extraction = 0, investigator = 0, skeptic = 0, plan = 0, dream = 0, assistant = 0 } = usage.before
      const byRole = Object.fromEntries(usage.answer.byRole.map(({ role, calls }) => [role, calls]))
      const expected = { provider: extraction, investigator: investigator + plan, skeptic, dream, assistant }
      equal("calls by role", byRole, Object.fromEntries(Object.entries(expected).filter(([, calls]) => calls > 0)))
      const { calls, inputTokens, outputTokens, estimatedCostUsd } = usage.answer.totals
      // The simulated model reports 100 and 20 tokens for each call. Nobody set a price for it, so its cost is not known.
      equal("tokens", [inputTokens, outputTokens], [{ known: calls * 100, unknownCalls: 0 }, { known: calls * 20, unknownCalls: 0 }])
      equal("the cost", estimatedCostUsd, { known: null, unknownCalls: calls })
      const runs = await ben.call("getRunStatistics", { query: period() })
      holds("no run of a review", runs.byRole.every(({ role }) => role in expected))
      return `${calls} calls, ${runs.totals.runs} runs`
    })
  }

  // H.
  async function assistant(): Promise<void> {
    await check("H-1", "an answer comes as a stream, and each citation opens what it names", async () => {
      const before = await rowsOf(COGNITION)
      const { conversation } = await ben.call("createConversation", { body: { title: null } })
      const events = await ben.ask(conversation.id, "What is the limit of an attachment?")
      const text = events.flatMap(event => (event.type === "delta" ? [event.text] : [])).join("")
      const last = events.at(-1) as Extract<AssistantEvent, { type: "completed" }>
      equal("the order", [events[0]!.type, last.type, events.filter(({ type }) => ["completed", "failed", "interrupted"].includes(type)).length], ["started", "completed", 1])
      equal("the text", last.answer.text, text)
      holds("citations", last.answer.citations.length > 0 && !text.includes("[99]"))
      for (const { number, link } of last.answer.citations) {
        holds("its number in the text", text.includes(`[${number}]`))
        await open(ben, link.ref)
      }
      equal("the stored answer", (await ben.call("getConversation", { params: { conversationId: conversation.id } })).messages.at(-1), last.answer)
      equal("the records", await rowsOf(COGNITION), before)
      kept.conversation = conversation.id
      return `${events.length} events, ${last.answer.citations.length} citations`
    })
    await check("H-2", "a conversation exists for its member alone and enters nothing that others read", async () => {
      const params = { conversationId: kept.conversation }
      equal("for an Admin", (await ana.refused("getConversation", { params })).code, "not_found")
      equal("a question by an Admin", (await ana.refused("deleteConversation", { params, body: {} })).code, "not_found")
      equal("the list of the Admin", (await ana.call("listConversations")).total, 0)
      const { total } = await ana.call("listActivity", { query: { q: "What is the limit of an attachment?" } })
      equal("the activity", total, 0)
      const { conversation } = await ben.call("createConversation", { body: { title: "For a moment" } })
      await ben.ask(conversation.id, "Is there a rule about uploads?")
      await ben.call("deleteConversation", { params: { conversationId: conversation.id }, body: {} })
      equal("what is left", await count(`assistant_messages where conversation_id = '${conversation.id}'`), 0)
    })
  }

  // G.
  async function preferences(): Promise<void> {
    await check("G", "preferences, saved filters, the inbox, a conversation and the sessions outlast a restart", async () => {
      await ben.call("updatePreferences", { body: { language: "de", timeZone: "Europe/Berlin" } })
      const query = { list: "findings", filters: { status: "resolved" } } as const
      const { id } = await ben.call("createSavedFilter", { body: { name: "Answered", query } })
      kept.filter = id
      equal("the same name", (await ben.refused("createSavedFilter", { body: { name: "answered", query } })).code, "conflict")
      const [before, session] = [await rowsOf(PERSONAL), await ben.call("getSession")]
      await restart()
      equal("the rows", await rowsOf(PERSONAL), before)
      equal("the session", (await ben.call("getSession")).member.id, session.member.id)
      equal("the preferences", await ben.call("getPreferences"), { language: "de", timeZone: "Europe/Berlin" })
      const { filters } = await ben.call("listSavedFilters")
      equal("the filter", filters.map(({ name, query }) => [name, query]), [["Answered", query]])
      const { items } = await ben.call("listFindings", { query: filters[0]!.query.filters })
      holds("what it finds", items.length > 0 && items.every(({ status }) => status === "resolved"))
      equal("the inbox", (await ben.call("listNotifications", { query: { limit: 100 } })).items.map(({ id }) => id), kept.inbox)
      equal("the conversation", (await ben.call("getConversation", { params: { conversationId: kept.conversation } })).messages.length, 2)
      equal("a kind that is off", (await ben.call("getNotificationPreferences")).inApp.pinned_topic, false)
    })
  }

  // K.
  async function isolation(): Promise<void> {
    await check("K", "nobody reads, changes or ends what belongs to somebody else, also no Admin", async () => {
      const filterId = kept.filter
      equal("a saved filter", [(await ana.refused("updateSavedFilter", { params: { filterId }, body: { name: "Mine" } })).code, (await ana.refused("deleteSavedFilter", { params: { filterId }, body: {} })).code], ["not_found", "not_found"])
      equal("the filters of Ana", (await ana.call("listSavedFilters")).filters, [])
      equal("the preferences of Ana", await ana.call("getPreferences"), { language: null, timeZone: null })
      const second = browser()
      await second.signIn("ben")
      const { items } = await ben.call("listSessions")
      const other = items.find(({ isCurrent }) => !isCurrent)!
      equal("a session", (await ana.refused("endSession", { params: { sessionId: other.id }, body: {} })).code, "not_found")
      const { ended } = await ben.call("endOtherSessions", { body: {} })
      holds("the others ended", ended >= 1)
      equal("the second browser", (await second.refused("getSession")).code, "unauthenticated")
      equal("the first one", (await ben.call("listSessions")).items.map(({ isCurrent }) => isCurrent), [true])
      const { items: signIns } = await ben.call("listSignIns", { query: { limit: 100 } })
      equal("the own sign-ins", signIns.length, await count(`audit_events where action = 'session.signed_in' and target_id = '${await idOf(ben)}'`))
      return `${ended} sessions ended, ${signIns.length} sign-ins`
    })
  }

  // I.
  async function audit(): Promise<void> {
    await check("I", "the audit log names who changed what and holds no secret", async () => {
      const a = await idOf(ana)
      equal("a Member", (await ben.refused("listAuditEvents")).code, "forbidden")
      const events: Awaited<ReturnType<typeof page>>["items"] = []
      const page = (after?: string) => ana.call("listAuditEvents", { query: { limit: 25, ...(after && { after }) } })
      for (let after: string | null | undefined; after !== null; ) {
        const { items, nextAfter } = await page(after)
        events.push(...items)
        after = nextAfter
      }
      equal("each once", new Set(events.map(({ id }) => id)).size, events.length)
      const actions = new Set(events.map(({ action }) => action))
      for (const action of ["setup.code_issued", "setup.code_redeemed", "session.signed_in", "member.registered", "settings.updated", "group.created", "group.member_added", "document.added", "repository.added", "repository.backfill_requested", "access.refused"] as const) holds(action, actions.has(action))
      const named = events.find(({ action }) => action === "group.created")!
      equal("who", [named.actor, named.outcome], [{ kind: "member", memberId: a }, "applied"])
      const text = JSON.stringify(events) + (await query("select coalesce(string_agg(t::text, ' '), '') from audit_events t"))
      for (const secret of [ACCEPTANCE.clientSecret, ACCEPTANCE.sessionSecret, ACCEPTANCE.settingsKey, ...ACCEPTANCE.modelKeys, ACCEPTANCE.githubToken, "sam@example.org", "pat@example.com", ana.session()!, ben.session()!]) holds(`${secret.slice(0, 5)}… is absent`, !text.includes(secret))
      const { items: refused } = await ana.call("listAuditEvents", { query: { action: "session.signed_in", outcome: "refused" } })
      holds("a refused sign-in without a name", refused.length > 0 && refused.every(({ actor }) => actor.memberId === null))
      return `${events.length} events of ${actions.size} kinds`
    })
  }

  return { evidence, discovery, inbox, measurement, assistant, preferences, isolation, audit, control }
}

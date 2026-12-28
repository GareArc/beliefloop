import { type AssistantEvent, destinationOf, type EntityRef } from "../../contracts/http"
import { DOCUMENTS } from "../../backend/evals/development/scenario"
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
  // Ends the server without a warning. `restart` starts it again.
  kill(): Promise<void>
  // `asked` counts the calls of the simulated model by role, and `waiting` those that it holds back.
  calls(): Promise<{ model: number; asked: Record<string, number>; waiting: number }>
  control(path: string): Promise<unknown>
}

// Nothing that somebody reads, marks or asks may change one of these.
const COGNITION = ["tickets", "ticket_turns", "ticket_resolutions", "beliefs", "sources", "commits", "seeds", "candidates", "intake_deliveries"]
const PERSONAL = ["member_preferences", "saved_filters", "notification_preferences", "notifications", "assistant_conversations", "assistant_messages"]
const REPOSITORY = { owner: "example", name: "harbor" }

export function completeness({ ana, ben, browser, check, equal, holds, until, query, rowsOf, restart, kill, calls: modelNow, control }: Tools) {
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
      const { premises } = await ben.call("getTicket", { params: { ticketId: laterId } })
      // The conclusion can have brought several Beliefs, and the later question rests on one of them.
      const answer = ticket.resolution!.processing.beliefs.find(({ ref }) => premises.some(({ belief_id }) => belief_id === ref.belief_id))
      const beliefId = answer!.ref.belief_id
      const { root, graph } = await ben.call("getBeliefGraph", { params: { beliefId }, query: { direction: "both", depth: 10, nodes: 200 } })
      equal("the root", root, `belief:${beliefId}`)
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
      for (const node of graph.nodes) if (node.kind === "belief") await ben.call("getBelief", { params: { beliefId: node.id.slice("belief:".length) } })
      const impact = await ben.call("getBeliefImpact", { params: { beliefId }, query: { nodes: 200 } })
      const affected = impact.tickets.map(({ finding }) => finding.id)
      // Found again from the other side, in what each Ticket itself names.
      const reached = new Set([beliefId, ...impact.beliefs.map(({ belief }) => belief.ref.belief_id)])
      const { items } = await ben.call("listFindings", { query: { limit: 100 } })
      const naming: string[] = []
      for (const { id } of items) {
        const { target, premises } = await ben.call("getTicket", { params: { ticketId: id } })
        if ([target, ...premises].some(ref => ref && reached.has(ref.belief_id))) naming.push(id)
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
        const citing = await query(`select count(*) from beliefs where basis -> 'source_refs' @> '[{"source_id": "${sourceId}"}]'`)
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
        // Another question can be published just now. Its notification comes a moment later, and not between two reads below.
        const published = await count("tickets where delivery = 'notify'")
        const both = await Promise.all([listOf(ana), listOf(ben)])
        const isTold = both.every(items => items.filter(({ kind }) => kind === "finding_published").length === published)
        return isTold && about(both[0]).includes("ticket_resolved") && both[1].some(({ kind }) => kind === "conclusion_admitted") && both
      })
      equal("Ana", about(ofAna), ["finding_published", "mentioned", "ticket_resolved"])
      equal("Ben", about(ofBen), ["finding_published"])
      equal("who named Ana", ofAna.find(({ kind }) => kind === "mentioned")!.actor!.id, b)
      equal("rows of both", [ofAna.length, ofBen.length], [await count(`notifications where person_id = '${a}'`), await count(`notifications where person_id = '${b}'`)])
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
      const resolved = await count("ticket_resolutions")
      const tickets = await count("tickets")
      equal("Tickets", [now.tickets, inPeriod.ticketsPublished, inPeriod.ticketsResolved], [{ open: tickets - resolved, resolved }, tickets, resolved])
      equal("the list of Tickets", (await ben.call("listFindings", { query: { status: "open", limit: 1 } })).total, now.tickets.open)
      equal("Beliefs", now.beliefs, { active: await count("beliefs where retired_at is null"), retired: await count("beliefs where retired_at is not null") })
      equal("the list of Beliefs", (await ben.call("listBeliefs", { query: { state: "active", limit: 1 } })).total, now.beliefs.active)
      equal("members", now.members, await count("members where disabled_at is null"))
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
        const before = (await modelNow()).asked
        const answer = await ben.call("getUsageStatistics", { query: period() })
        await Bun.sleep(3000)
        return Bun.deepEquals(before, (await modelNow()).asked) && { answer, before }
      })
      // Reviews are private, so what they asked is in no report: `review`, `compare` and `review plan`.
      const { extraction = 0, investigator = 0, plan = 0, skeptic = 0, "skeptic plan": skepticPlan = 0, dream = 0, assistant = 0, review = 0 } = usage.before
      holds("a review", review > 0)
      // The embeddings of the search run on the server and cost nothing. The settings of the models tell them apart.
      const { lines } = await ana.call("getModelUsage")
      const callsOf = (found: typeof lines) => {
        const sums: Record<string, number> = {}
        for (const { role, calls } of found) sums[String(role)] = (sums[String(role)] ?? 0) + calls
        return sums
      }
      const expected = { provider: extraction, investigator: investigator + plan, skeptic: skeptic + skepticPlan, dream, assistant }
      equal("calls by role", callsOf(lines.filter(({ isPaid }) => isPaid)), Object.fromEntries(Object.entries(expected).filter(([, calls]) => calls > 0)))
      equal("both reports", Object.fromEntries(usage.answer.byRole.map(({ role, calls }) => [role, calls])), callsOf(lines))
      const paid = Object.values(expected).reduce((total, calls) => total + calls, 0)
      const { calls, inputTokens, outputTokens, estimatedCostUsd } = usage.answer.totals
      const local = calls - paid
      // The simulated model reports 100 and 20 tokens for each call. Nobody set a price for it, so its cost is not known.
      equal("tokens", [inputTokens, outputTokens], [{ known: paid * 100, unknownCalls: local }, { known: paid * 20, unknownCalls: local }])
      equal("calls of an unknown cost", estimatedCostUsd.unknownCalls, paid)
      const runs = await ben.call("getRunStatistics", { query: period() })
      holds("no run of a review", runs.byRole.every(({ role }) => role in expected))
      return `${paid} paid and ${local} local calls, ${runs.totals.runs} runs`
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
      equal("what stands in it", text, "The records name a limit [[cite:1]]. Nothing else is known [[cite:?]]. The list was items[1].")
      equal("the citations", last.answer.citations.map(({ number }) => number), [1])
      for (const { link } of last.answer.citations) await open(ben, link.ref)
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
      const read = JSON.stringify([await ana.call("listActivity", { query: { limit: 100 } }), await ana.call("listTasks", { query: { limit: 100 } }), await ana.call("listAuditEvents", { query: { limit: 100 } }), await ana.call("discover", { query: { q: "attachment", limit: 50 } })])
      equal("what an Admin reads", ["What is the limit of an attachment", kept.conversation].filter(text => read.includes(text)), [])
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
      const inbox = async () => (await ben.call("listNotifications", { query: { limit: 100 } })).items.map(({ id }) => id)
      const [before, session, told] = [await rowsOf(PERSONAL), await ben.call("getSession"), await inbox()]
      // Later questions can have added to it.
      equal("the inbox since the first look", told.slice(-kept.inbox.length), kept.inbox)
      await restart()
      equal("the rows", await rowsOf(PERSONAL), before)
      equal("the session", (await ben.call("getSession")).member.id, session.member.id)
      equal("the preferences", await ben.call("getPreferences"), { language: "de", timeZone: "Europe/Berlin" })
      const { filters } = await ben.call("listSavedFilters")
      equal("the filter", filters.map(({ name, query }) => [name, query]), [["Answered", query]])
      const { items } = await ben.call("listFindings", { query: filters[0]!.query.filters })
      holds("what it finds", items.length > 0 && items.every(({ status }) => status === "resolved"))
      equal("the inbox", await inbox(), told)
      equal("the conversation", (await ben.call("getConversation", { params: { conversationId: kept.conversation } })).messages.length, 2)
      equal("a kind that is off", (await ben.call("getNotificationPreferences")).inApp.pinned_topic, false)
    })
  }

  // J.
  async function recovery(): Promise<void> {
    const add = async (name: string) => {
      await ana.call("addDocument", { body: { name, content: { text: `Nothing to record in ${name}.\n` } } })
      return until(`the task of ${name}`, async () => (await ana.call("listTasks", { query: { kind: "document", limit: 100 } })).items.find(({ document }) => document?.name === name)?.id)
    }
    const detail = (taskId: string) => ana.call("getTask", { params: { taskId } })
    const settled = (taskId: string) =>
      until("the task goes on by itself", async () => {
        const found = await detail(taskId)
        return found.task.state === "succeeded" && found
      }, 240)
    await check("J-1", "an outage of the model stands at the task with what helps, and the task goes on by itself", async () => {
      await control("model?down=true")
      const taskId = await add("during-an-outage.md")
      const failed = await until("the first attempt fails", async () => {
        const found = await detail(taskId)
        return found.task.failure && found
      })
      const [attempt] = failed.attempts.items
      equal("the attempt", [attempt!.outcome, attempt!.failure?.code], ["failed", "unavailable"])
      equal("the task", [failed.task.state, failed.task.waitsFor, failed.recovery[0]?.code], ["pending", "retry_scheduled", "wait"])
      holds("nothing of the provider", !JSON.stringify(failed).includes("simulated outage"))
      const { schedule, index } = await ana.call("getRuntimeDiagnostics")
      holds("the diagnostics", schedule.length > 0 && index.projections.length > 0)
      equal("a Member", (await ben.refused("getTask", { params: { taskId } })).code, "forbidden")
      await control("model?down=false")
      const { attempts } = await settled(taskId)
      equal("the attempts", attempts.items.map(({ outcome }) => outcome), ["failed", "completed"])
    })
    await check("J-2", "after a crash in the middle of a call the document is read once more, and an open answer has an end", async () => {
      const { conversation } = await ben.call("createConversation", { body: { title: null } })
      const params = { conversationId: conversation.id }
      await control("model?hold=true")
      const taskId = await add("during-a-crash.md")
      const answer = ben.ask(conversation.id, "Is there a limit?").catch(() => null)
      await until("both wait for the model", async () => (await modelNow()).waiting >= 2)
      await kill()
      await answer
      await control("model?hold=false")
      const { model } = await modelNow()
      await restart()
      const last = await until("the answer has an end", async () => {
        const { messages } = await ben.call("getConversation", { params })
        const found = messages.at(-1)!
        return found.role === "assistant" && found.state !== "running" && found
      })
      equal("the answer", [last.state, last.state === "failed" && last.failure.code], ["failed", "unavailable"])
      const { attempts } = await settled(taskId)
      equal("the attempts", attempts.items.map(({ outcome }) => outcome), ["unfinished", "completed"])
      equal("one more call", (await modelNow()).model - model, 1)
      equal("the next answer", (await ben.ask(conversation.id, "And now?")).at(-1)!.type, "completed")
    })
  }

  // What GitHub shows to the stored token, and what the readings brought (#122). GitHub is simulated.
  async function repositories(): Promise<void> {
    await check("P", "an Admin sees what the token reaches, and every member how the readings went", async () => {
      const { reason, account } = await ana.call("getGitHubConnection")
      equal("the account", [reason, account?.login], ["available", "example-reader"])
      const { items } = await ana.call("discoverRepositories")
      equal("the repositories", items.map(({ repository, subscription }) => [repository, subscription?.enabled]), [["example/harbor", true], ["example/lighthouse", true]])
      const { remote, collectsDefaultBranch } = await ana.call("inspectRepository", { params: REPOSITORY })
      equal("the branch", [remote?.defaultBranch, collectsDefaultBranch], ["main", true])
      const { items: readings } = await ben.call("listRepositorySyncs", { params: REPOSITORY, query: { limit: 100 } })
      equal("no failure", readings.filter(({ outcome }) => outcome !== "completed"), [])
      const found = readings.filter(({ found }) => found > 0)
      // The backfill widened the period, and the usual reading before it found the pull request already.
      equal("what they found", found.map(({ pullRequests }) => pullRequests.map(({ number }) => number)), [[41]])
      holds("both kinds", new Set(readings.map(({ kind }) => kind)).size === 2)
      const { foundBy, links } = await ana.call("getTask", { params: { taskId: found[0]!.pullRequests[0]!.taskId } })
      equal("the reading", foundBy?.id, found[0]!.id)
      for (const { ref } of links) await open(ana, ref)
      for (const name of ["getGitHubConnection", "discoverRepositories"] as const) equal(name, (await ben.refused(name)).code, "forbidden")
      return `${readings.length} readings`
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

  return { evidence, discovery, inbox, measurement, assistant, preferences, isolation, audit, recovery, repositories }
}

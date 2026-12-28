// The explorer over HTTP on the composed application and PostgreSQL. Every graph and every impact is compared with what this
// file finds in the tables on its own. SIMULATED: a person wrote the judgments, and the one model answer that reads the
// conclusion.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { type SQL, sql } from "drizzle-orm"
import { ActorKind, type Basis, type BeliefRef, beliefKey, type Mutation } from "@beliefloop/contracts"
import { type ApiOperations, type BeliefImpact, type EvidenceGraph, type FindingSummary, findGraphProblem, NOT_SHOWN, type OperationResult, SIMULATED_MEMBER_HEADER } from "@beliefloop/contracts/http"
import { type Application, compose } from "../../src/composition"
import type { Database } from "../../src/infrastructure/postgres/database"
import { createInteractionStore } from "../../src/infrastructure/postgres/interaction-store"
import { draft, prepared } from "../contract/examples"
import { FakeGitHub } from "../github"
import { SIMULATED_IDENTITY } from "../identity"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { historian } from "./evidence-support"
import { conclude, discuss, TWO_DEFAULTS } from "./interaction-support"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

// In every private text. It must never leave the server.
const PRIVATE = "kestrel"

let modelCalls = 0
const vendor = Bun.serve({
  port: 0,
  fetch() {
    modelCalls++
    return Response.json({
      model: "served",
      choices: [{ message: { role: "assistant", content: JSON.stringify({ beliefs: TWO_DEFAULTS }) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    })
  },
})
const open = (url: string) =>
  compose(
    { databaseUrl: url, memoryDatabaseUrl: memoryUrlOf(url), host: "127.0.0.1", port: 0 },
    { identity: SIMULATED_IDENTITY, log: () => {}, modelDefaults: simulatedModels(vendor.url.href.replace(/\/$/, "/v1")), encoder: encoderA(), github: new FakeGitHub([]) },
  )

async function answered(app: Pick<Application, "api">, path: string, member = "alex") {
  const response = await app.api.request(path, { headers: { [SIMULATED_MEMBER_HEADER]: member } })
  return { status: response.status, text: await response.text() }
}
async function get<K extends keyof ApiOperations>(_: K, path: string, member?: string, from: Pick<Application, "api"> = app): Promise<OperationResult<ApiOperations[K]>> {
  const { status, text } = await answered(from, path, member)
  if (status !== 200) throw new Error(`${path}: ${status} ${text}`)
  return JSON.parse(text)
}
type Limits = { direction?: "upstream" | "downstream" | "both"; depth?: number; nodes?: number }
const WHOLE = { depth: 10, nodes: 200 }
const queryOf = (limits: Limits) => new URLSearchParams(Object.entries(limits).map(([name, value]): [string, string] => [name, String(value)]))
const graphOf = (ref: BeliefRef, limits: Limits = {}, member?: string) => get("getBeliefGraph", `/api/beliefs/${beliefKey(ref)}/graph?${queryOf(limits)}`, member)
const impactOf = (ref: BeliefRef, nodes = 200, member?: string) => get("getBeliefImpact", `/api/beliefs/${beliefKey(ref)}/impact?nodes=${nodes}`, member)

let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let app: Application
let history: ReturnType<typeof historian>
const refs: Record<string, BeliefRef> = {}
const tickets: Record<string, string> = {}

const resting = (premises: BeliefRef[], sources: string[] = []): Basis => ({ source_refs: sources.map(source_id => ({ source_id, locator: "L1" })), premise_refs: premises, reason: "The records say so" })

let operations = 0
const commit = (kind: ActorKind, mutations: Mutation[], sources: string[] = []) => history.commit(kind, `op-${++operations}`, mutations, sources.map(id => prepared(id, `${id}\nsecond line\n`)))
// `captured` is a new capture that this operation brings in.
async function observe(name: string, sources: string[], captured: string[] = []) {
  const { changes } = await commit(ActorKind.Provider, [{ type: "create", draft: draft({ claim: `Claim ${name}`, basis: resting([], sources) }) }], captured)
  return (refs[name] = changes[0]!.belief)
}
async function infer(name: string, premises: BeliefRef[], sources: string[] = []) {
  const { changes } = await commit(ActorKind.Investigator, [{ type: "create", draft: draft({ claim: `Claim ${name}`, kind: "inferred", confidence: "medium", basis: resting(premises, sources) }) }])
  return (refs[name] = changes[0]!.belief)
}
const retire = (target: BeliefRef, replacement?: BeliefRef) =>
  commit(ActorKind.Dream, [{ type: "retire", target, reason: "It was replaced", ...(replacement && { replacement: { ref: replacement } }) }])

// Writes what the database itself refuses, as a damaged copy could hold it. No code of the application can do this.
const damage = (statement: SQL) =>
  app.database.transaction(async queries => {
    await queries.execute(sql`set local session_replication_role = replica`)
    await queries.execute(statement)
  })

// SIMULATED. A published Ticket without a judgment or a review behind it.
async function publish(id: string, target: BeliefRef, basis: Basis) {
  const store = createInteractionStore(app.database)
  const content = { question: `Is ${id} intended?`, reason: "It differs", classification: "difference" as const, delivery: "board" as const, tags: [], reads: [], approval: { runId: `run-${id}`, sequence: 0 } }
  await store.publish({ id, candidate: { operationId: `asked-${id}`, output: { resultIndex: 0, outputIndex: 0 } }, proposer: { kind: ActorKind.Investigator, id: "investigator" }, target, basis, publishedAt: new Date().toISOString(), ...content }, [target, ...basis.premise_refs])
}

// Asks one question about a Belief with the real recorder, candidates and Tickets, and decides about it or leaves it.
async function ask(operationId: string, about: BeliefRef, words: string, decision: "approve" | "suppress" | null) {
  await history.judge(operationId, [about], reads => ({
    results: [{ seed: about, status: "covered", outputs: [{ type: "review", classification: "open_question", intent: { target: { ref: about }, question: words, reason: words, delivery: "board" }, basis: { ...resting([about]), reason: words }, reads: reads(about) }] }],
  }))
  return decision && (await history.review(operationId, { resultIndex: 0, outputIndex: 0 }, [about], decision, words))
}

// A sequence that is the same in every run.
function sequence(seed: number) {
  let state = seed
  return (below: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31
    return Math.floor((state / 2 ** 31) * below)
  }
}

beforeAll(async () => {
  database = await createEmptyDatabase()
  app = await open(database.url)
  history = historian(app)

  // rule <- web, archive <- both: a diamond. `page` shares the capture of the rule, and `other` has nothing to do with it.
  await observe("rule", ["S-rule"], ["S-rule"])
  await observe("page", ["S-rule"])
  await observe("change", ["S-change"], ["S-change"])
  await observe("other", ["S-other"], ["S-other"])
  await infer("web", [refs.rule!, refs.change!])
  await infer("archive", [refs.rule!, refs.page!])
  await infer("both", [refs.web!, refs.archive!])
  // The page is replaced. One inference from before cites it, and one that is made after its retirement.
  await observe("newPage", ["S-new"], ["S-new"])
  await retire(refs.page!, refs.newPage)
  await infer("epilogue", [refs.page!])
  await infer("dropped", [refs.both!])
  await retire(refs.dropped!)

  tickets.open = (await ask("investigate-open", refs.web!, "Is the web limit intended?", "approve"))!.id
  await ask("investigate-suppressed", refs.web!, `Does ${PRIVATE} need it?`, "suppress")
  await ask("investigate-waiting", refs.rule!, `Who owns ${PRIVATE}?`, null)
  const answered = (await ask("investigate-answered", refs.rule!, "Which limit holds?", "approve"))!
  tickets.answered = answered.id
  await discuss(app.interaction, answered.id)
  await conclude(app.interaction, answered.id)
  const [processed] = await app.interaction.processResolutions()
  if (processed?.admission?.status !== "admitted") throw new Error(JSON.stringify(processed))
  ;[refs.answer] = processed.admission.commit.changes.map(({ belief }) => belief) as [BeliefRef]
  await infer("afterAnswer", [refs.answer])

  // Records that a person removed from the storage behind the back of the application.
  await observe("lost", ["S-lost"], ["S-lost"])
  await infer("orphan", [refs.lost!, refs.change!])
  await observe("bare", ["S-gone"], ["S-gone"])
  const { db } = app.database
  await damage(sql`delete from beliefs where id = ${refs.lost!.belief_id}`)
  await db.execute(sql`delete from sources where id = 'S-gone'`)

  // Many more in several layers, with premises, captures, retirements and Tickets by chance.
  const chance = sequence(7)
  const known: BeliefRef[] = []
  const retired = new Set<string>()
  for (let index = 0; index < 6; index++) known.push(await observe(`base-${index}`, [`M-${index % 4}`], index < 4 ? [`M-${index}`] : []))
  for (let index = 0; index < 34; index++) {
    // Mostly recent ones, so that it gets deep.
    const pick = () => known[Math.max(0, known.length - 1 - chance(9))]!
    const premises = [...new Map(Array.from({ length: 1 + chance(3) }, pick).map(ref => [ref.belief_id, ref])).values()]
    known.push(await infer(`layer-${index}`, premises, chance(4) === 0 ? [`M-${chance(4)}`] : []))
    if (chance(4) !== 0) continue
    const target = known[chance(known.length)]!
    if (retired.has(target.belief_id)) continue
    await retire(target)
    // It stays among the ones to cite.
    retired.add(target.belief_id)
  }
  for (let index = 0; index < 8; index++) {
    const [target, premise] = [known[chance(known.length)]!, known[chance(known.length)]!]
    await publish(`by-chance-${index}`, target, resting([premise], index % 3 === 0 ? ["M-1"] : []))
  }
})
afterAll(async () => {
  await app.close()
  await database.drop()
  await vendor.stop(true)
})

// What the tables hold, read with none of the code under test.
type Row = { id: string; basis: Basis }
type Link = { type: string; from: string; to: string }
type Asked = { id: string; target: BeliefRef; basis: Basis; admission: { status: string; commit: { changes: { belief: BeliefRef }[] } } | null }
async function readTables({ db }: Pick<Database, "db">) {
  const beliefs = (await db.execute(sql`select id, basis from beliefs`)) as Row[]
  const asked = (await db.execute(sql`select tickets.id, target, basis, admission from tickets left join ticket_resolutions on ticket_id = tickets.id`)) as Asked[]
  const captures = new Set((await db.execute<{ id: string }>(sql`select id from sources`)).map(({ id }) => id))
  const links: Link[] = beliefs.flatMap(({ id, basis }) => {
    const from = `belief:${id}`
    return [
      ...basis.premise_refs.map(ref => ({ type: "rests_on", from, to: `belief:${beliefKey(ref)}` })),
      ...basis.source_refs.map(ref => ({ type: "cites", from, to: `source:${ref.source_id}` })),
    ]
  })
  for (const { id, target, basis, admission } of asked) {
    const from = `ticket:${id}`
    links.push({ type: "asks_about", from, to: `belief:${beliefKey(target)}` })
    links.push(...basis.premise_refs.map(ref => ({ type: "adopts", from, to: `belief:${beliefKey(ref)}` })))
    links.push(...basis.source_refs.map(ref => ({ type: "cites", from, to: `source:${ref.source_id}` })))
    if (admission?.status === "admitted") links.push(...admission.commit.changes.map(({ belief }) => ({ type: "answered_in", from: `belief:${beliefKey(belief)}`, to: from })))
  }
  const exists = new Set([...beliefs.map(({ id }) => `belief:${id}`), ...asked.map(({ id }) => `ticket:${id}`), ...[...captures].map(id => `source:${id}`)])
  return { links, exists, beliefs, asked }
}
type Tables = Awaited<ReturnType<typeof readTables>>
const textOf = ({ type, from, to }: Link) => `${type} ${from} ${to}`

// Everything that a graph without a limit has to hold, with the shortest number of steps to each Belief.
function expectedGraph({ links, exists }: Tables, root: string, direction: "upstream" | "downstream" | "both") {
  const isStep = ({ type }: Link) => type === "rests_on"
  const walk = (next: (at: string) => string[]) => {
    const steps = new Map([[root, 0]])
    for (const [at, distance] of steps) for (const to of next(at)) if (exists.has(to) && !steps.has(to)) steps.set(to, distance + 1)
    return steps
  }
  const up = direction === "downstream" ? new Map([[root, 0]]) : walk(at => links.filter(link => isStep(link) && link.from === at).map(({ to }) => to))
  const down = direction === "upstream" ? new Map([[root, 0]]) : walk(at => links.filter(link => isStep(link) && link.to === at).map(({ from }) => from))
  const beliefs = new Set([...up.keys(), ...down.keys()])
  const nodes = new Set(beliefs)
  for (const { type, from, to } of links) {
    if (direction !== "downstream" && beliefs.has(from) && exists.has(to) && (type === "cites" || type === "answered_in")) nodes.add(to)
    if (direction !== "upstream" && beliefs.has(to) && (type === "asks_about" || type === "adopts")) nodes.add(from)
  }
  // Only what was followed can lead to something that is lost.
  const followed = (link: Link) => direction !== "downstream" && (isStep(link) ? up.has(link.from) : link.type === "cites" && beliefs.has(link.from))
  const kept = links.filter(link => nodes.has(link.from) && (nodes.has(link.to) || (!exists.has(link.to) && followed(link))))
  return { nodes, gaps: new Set(kept.flatMap(({ to }) => (exists.has(to) ? [] : [to]))), edges: new Set(kept.map(textOf)) }
}
const sorted = (items: Iterable<string>) => [...items].sort()
const shownIn = ({ nodes, edges, gaps }: EvidenceGraph) => ({ nodes: sorted(nodes.map(({ id }) => id)), edges: sorted(edges.map(textOf)), gaps: sorted(gaps.map(({ id }) => id)) })
const nodeOf = (name: string) => `belief:${beliefKey(refs[name]!)}`

describe("the graph of a Belief", () => {
  test("holds in every direction exactly what the tables hold around each Belief", async () => {
    const tables = await readTables(app.database)
    for (const direction of ["upstream", "downstream", "both"] as const) {
      for (const { id } of tables.beliefs) {
        const { graph, root } = await graphOf({ belief_id: id }, { ...WHOLE, direction })
        const expected = expectedGraph(tables, root, direction)
        expect([direction, id, shownIn(graph)]).toEqual([direction, id, { nodes: sorted(expected.nodes), edges: sorted(expected.edges), gaps: sorted(expected.gaps) }])
        expect(graph.gaps.every(({ reason }) => reason === "missing")).toBe(true)
        expect([graph.unlisted, graph.isComplete]).toEqual([0, expected.gaps.size === 0])
        expect(findGraphProblem(graph)).toBeNull()
      }
    }
    // The comparison means nothing on a small history.
    expect(tables.beliefs.length).toBeGreaterThan(50)
  })

  test("a Belief that two branches share stands there once with an edge from each", async () => {
    const { graph } = await graphOf(refs.both!, { direction: "upstream" })
    expect(graph.nodes.filter(({ id }) => id === nodeOf("rule"))).toHaveLength(1)
    expect(graph.edges.filter(({ to }) => to === nodeOf("rule")).map(({ from }) => from).toSorted()).toEqual([nodeOf("web"), nodeOf("archive")].toSorted())
    // So does the capture that two Beliefs cite, and what shares nothing is not there.
    expect(graph.edges.filter(({ to }) => to === "source:S-rule").map(({ from }) => from).toSorted()).toEqual([nodeOf("rule"), nodeOf("page")].toSorted())
    expect(graph.nodes.map(({ id }) => id)).not.toContain(nodeOf("other"))
  })

  test("a retired Belief is one node that keeps every citation, from before its retirement and after it", async () => {
    const { graph } = await graphOf(refs.page!, { depth: 1 })
    expect(graph.edges.filter(({ type, to }) => type === "rests_on" && to === nodeOf("page")).map(({ from }) => from).toSorted()).toEqual([nodeOf("archive"), nodeOf("epilogue")].toSorted())
    const pages = graph.nodes.filter(({ id }) => id === nodeOf("page"))
    expect(pages).toMatchObject([{ ref: refs.page, belief: { ref: refs.page, state: "retired", retiredAt: expect.any(String), claim: "Claim page" } }])
    // Its replacement is no evidence for it, so no edge leads there. `getBeliefReplacements` has it.
    expect(graph.nodes.map(({ id }) => id)).not.toContain(nodeOf("newPage"))
    const { steps } = await get("getBeliefReplacements", `/api/beliefs/${beliefKey(refs.page!)}/replacements`)
    expect(steps).toMatchObject([{ retired: { ref: refs.page }, replacedBy: { ref: refs.newPage } }])
  })

  test("a cycle in the stored premises ends, with each Belief once", async () => {
    // Lifecycle admits none. This is what a damaged storage could hold.
    const [one, two] = [await observe("cycle-one", ["S-rule"]), await infer("cycle-two", [refs["cycle-one"]!])]
    const [stored] = await app.database.db.execute<{ basis: Basis }>(sql`select basis from beliefs where id = ${one.belief_id}`)
    const setBasis = (basis: Basis) => damage(sql`update beliefs set basis = ${JSON.stringify(basis)}::text::jsonb where id = ${one.belief_id}`)
    await setBasis({ ...stored!.basis, premise_refs: [two] })
    try {
      const { graph } = await graphOf(one, WHOLE)
      expect(graph.nodes.map(({ id }) => id).toSorted()).toEqual([nodeOf("cycle-one"), nodeOf("cycle-two"), "source:S-rule"].toSorted())
      expect(graph.edges.filter(({ type }) => type === "rests_on").map(textOf).toSorted()).toEqual([`rests_on ${nodeOf("cycle-one")} ${nodeOf("cycle-two")}`, `rests_on ${nodeOf("cycle-two")} ${nodeOf("cycle-one")}`].toSorted())
      expect(graph.isComplete).toBe(true)
      expect((await impactOf(one)).beliefs.map(({ belief, distance }) => [belief.claim, distance])).toEqual([["Claim cycle-two", 1]])
    } finally {
      await setBasis(stored!.basis)
    }
  })

  test("the answer of a person leads to its Ticket, and through its capture to nothing private", async () => {
    const { graph } = await graphOf(refs.answer!, { direction: "upstream" })
    expect(graph.edges.map(({ type, to }) => [type, to])).toEqual([["cites", `source:source-human-resolution-${tickets.answered}`], ["answered_in", `ticket:${tickets.answered}`]])
  })

  test("what cannot be found is a gap, and its edge stays", async () => {
    const orphan = (await graphOf(refs.orphan!, { direction: "upstream" })).graph
    expect(orphan.gaps).toEqual([{ id: nodeOf("lost"), ref: { kind: "belief", belief: refs.lost! }, reason: "missing" }])
    expect(orphan.edges.map(textOf)).toContain(`rests_on ${nodeOf("orphan")} ${nodeOf("lost")}`)
    expect(orphan.isComplete).toBe(false)
    expect((await graphOf(refs.bare!)).graph.gaps).toMatchObject([{ id: "source:S-gone", reason: "missing" }])
    expect((await answered(app, `/api/beliefs/${beliefKey(refs.lost!)}/graph`)).status).toBe(404)
    expect((await answered(app, `/api/beliefs/${beliefKey(refs.rule!)}9/impact`)).status).toBe(404)
  })

  test("a depth ends the way at gaps that say so", async () => {
    const { graph, depth } = await graphOf(refs.both!, { direction: "upstream", depth: 1 })
    expect(depth).toBe(1)
    expect(graph.nodes.map(({ id }) => id).toSorted()).toEqual([nodeOf("both"), nodeOf("web"), nodeOf("archive")].toSorted())
    expect(graph.gaps.map(({ id, reason }) => [id, reason]).toSorted()).toEqual([nodeOf("rule"), nodeOf("page"), nodeOf("change")].map(id => [id, "depth_limit"]).toSorted())
    expect(graph).toMatchObject({ unlisted: 0, isComplete: false })
  })

  test("any limit keeps the nearest records and tells about each one just behind it", async () => {
    const tables = await readTables(app.database)
    const chance = sequence(11)
    for (let round = 0; round < 60; round++) {
      const { id } = tables.beliefs[chance(tables.beliefs.length)]!
      const direction = (["upstream", "downstream", "both"] as const)[chance(3)]!
      const limits = { direction, depth: 1 + chance(4), nodes: 1 + chance(14) }
      const { graph, root } = await graphOf({ belief_id: id }, limits)
      const whole = expectedGraph(tables, root, direction)
      const inside = new Set(graph.nodes.map(node => node.id))
      const at = [id, limits]
      expect([at, inside.has(root), inside.size <= limits.nodes, [...inside].filter(node => !whole.nodes.has(node))]).toEqual([at, true, true, []])
      expect([at, graph.edges.map(textOf).filter(edge => !whole.edges.has(edge))]).toEqual([at, []])
      expect([at, graph.isComplete]).toEqual([at, inside.size === whole.nodes.size && whole.gaps.size === 0])
      // No link between two records that are in is left out.
      const named = new Set(graph.gaps.map(gap => gap.id))
      const between = [...whole.edges].filter(edge => edge.split(" ").slice(1).every(end => inside.has(end)))
      expect([at, between.filter(edge => !graph.edges.some(each => textOf(each) === edge))]).toEqual([at, []])
      // Along one direction, whatever stands one step outside is named. Few enough stand there, so none is only counted.
      const isAhead = ([type, from, to]: string[]) => (direction === "upstream" ? inside.has(from!) && !inside.has(to!) && !["asks_about", "adopts"].includes(type!) && from!.startsWith("belief:") : direction === "downstream" && inside.has(to!) && !inside.has(from!) && type !== "cites")
      const ahead = [...whole.edges].map(edge => edge.split(" ")).filter(isAhead).map(([, from, to]) => (direction === "upstream" ? to! : from!))
      expect([at, ahead.filter(node => !named.has(node)), graph.unlisted]).toEqual([at, [], 0])
      expect([at, graph.gaps.filter(gap => gap.reason === "missing" && tables.exists.has(gap.id))]).toEqual([at, []])
      expect([at, [...named].filter(gap => tables.exists.has(gap) && !whole.nodes.has(gap))]).toEqual([at, []])
      expect(findGraphProblem(graph)).toBeNull()
    }
  })
})

describe("the impact of a Belief", () => {
  // The Beliefs that rest on this one along premises alone, with the shortest distance.
  function expectedImpact({ links, asked }: Tables, root: string) {
    const distances = new Map([[root, 0]])
    for (const [at, distance] of distances) for (const { type, from, to } of links) if (type === "rests_on" && to === at && !distances.has(from)) distances.set(from, distance + 1)
    const reached = [...distances].filter(([node]) => node !== root).map(([node, distance]) => [node.slice("belief:".length), distance])
    const about = asked.filter(({ target, basis }) => [target, ...basis.premise_refs].some(ref => distances.has(`belief:${beliefKey(ref)}`))).map(({ id }) => id)
    // Every premise that stands one step nearer, and no other.
    const via = (node: string) => links.filter(({ type, from, to }) => type === "rests_on" && from === node && distances.get(to) === distances.get(node)! - 1).map(({ to }) => to.slice("belief:".length))
    return { reached: Object.fromEntries(reached), about: about.toSorted(), via: Object.fromEntries(reached.map(([id]) => [id, via(`belief:${id}`).toSorted()])) }
  }

  test("equals what the tables hold downstream of each Belief", async () => {
    const tables = await readTables(app.database)
    for (const { id } of tables.beliefs) {
      const { ref, beliefs, tickets, counts, unlisted } = await impactOf({ belief_id: id })
      const expected = expectedImpact(tables, `belief:${id}`)
      expect([id, Object.fromEntries(beliefs.map(({ belief, distance }) => [belief.ref.belief_id, distance]))]).toEqual([id, expected.reached])
      expect(beliefs).toHaveLength(Object.keys(expected.reached).length)
      expect([id, Object.fromEntries(beliefs.map(({ belief, via }) => [belief.ref.belief_id, via.map(beliefKey).toSorted()]))]).toEqual([id, expected.via])
      expect([id, tickets.map(({ finding }) => finding.id).toSorted()]).toEqual([id, expected.about])
      expect(counts.beliefs.active + counts.beliefs.retired).toBe(beliefs.length)
      expect(counts.tickets.open + counts.tickets.resolved).toBe(tickets.length)
      expect(unlisted).toBe(0)
      expect(beliefKey(ref)).toBe(id)
      expect(beliefs.map(({ distance }) => distance)).toEqual(beliefs.map(({ distance }) => distance).toSorted((a, b) => a - b))
    }
  })

  test("counts a shared descendant once and names the other captures behind it", async () => {
    const impact = await impactOf(refs.rule!)
    expect(impact.beliefs.map(({ belief, distance, via }) => [belief.claim, belief.state, distance, via.length])).toEqual([
      ["Claim web", "active", 1, 1], ["Claim archive", "active", 1, 1], ["Claim both", "active", 2, 2], ["Claim dropped", "retired", 3, 1],
    ])
    expect(impact.counts).toEqual({ beliefs: { active: 3, retired: 1 }, tickets: { open: 1, resolved: 1 }, sources: 2 })
    expect(impact.tickets.map(({ finding, via }) => [finding.id, via])).toEqual([[tickets.open, [refs.web]], [tickets.answered, [refs.rule]]] as never)
    // Of the change behind `web`, and of the page behind `archive`. It is the capture of the rule too, and still supports the page.
    expect(impact.sources.map(({ ref }) => ref.source_id).toSorted()).toEqual(["S-change", "S-rule"])
    expect(impact).toMatchObject({ unlisted: 0, isComplete: true, notShown: NOT_SHOWN })
  })

  test("a limit keeps the nearest and counts who stands just behind", async () => {
    const impact = await impactOf(refs.rule!, 2)
    expect(impact.beliefs.map(({ belief }) => belief.claim)).toEqual(["Claim web", "Claim archive"])
    expect(impact).toMatchObject({ unlisted: 1, isComplete: false, counts: { beliefs: { active: 2, retired: 0 } } })
    expect(await impactOf(refs.rule!, 1)).toMatchObject({ beliefs: [{ belief: { claim: "Claim web" } }], unlisted: 2, isComplete: false })
  })

  test("nothing rests on a leaf, and lost evidence makes an impact incomplete", async () => {
    expect(await impactOf(refs.epilogue!)).toMatchObject({ beliefs: [], tickets: [], sources: [], isComplete: true })
    // No limit was reached. A premise is gone.
    const { isComplete, omitted, missing, unlisted } = await impactOf(refs.change!)
    expect({ isComplete, omitted, unlisted }).toEqual({ isComplete: false, omitted: [], unlisted: 0 })
    expect(missing).toMatchObject([{ what: "belief" }])
  })

  const stepsOf = ({ beliefs }: Pick<BeliefImpact, "beliefs">) => beliefs.map(({ belief, distance, via }) => [belief.claim.slice("Claim ".length), distance, via.map(ref => Object.keys(refs).find(name => beliefKey(refs[name]!) === beliefKey(ref)))])

  test("`via` names the premises one step nearer, and every one of them", async () => {
    // B stands two steps away through A, and C only one, although C rests on B as well.
    const root = await observe("R", ["S-R"], ["S-R"])
    const a = await infer("A", [root])
    const b = await infer("B", [a])
    const c = await infer("C", [b, root])
    expect(stepsOf(await impactOf(root))).toEqual([["A", 1, ["R"]], ["C", 1, ["R"]], ["B", 2, ["A"]]])
    // Two equally short ways meet in D. The way through B is longer, and E rests on two of the same distance.
    const a2 = await infer("A2", [root])
    const d = await infer("D", [a, b, a2])
    await infer("E", [b, d])
    // What was retired since is still a step of the way.
    await retire(a)
    const impact = await impactOf(root)
    expect(stepsOf(impact)).toEqual([["A", 1, ["R"]], ["C", 1, ["R"]], ["A2", 1, ["R"]], ["B", 2, ["A"]], ["D", 2, ["A", "A2"]], ["E", 3, ["B", "D"]]])
    expect(impact.beliefs[0]!.belief.state).toBe("retired")
    // A Ticket names what it asks about and adopts, whatever the distances.
    await publish("across", c, resting([b, root]))
    expect((await impactOf(root)).tickets.map(({ finding, via }) => [finding.id, via])).toEqual([["across", [c, b, root]]])
    // With a limit, whoever is shown keeps the whole of its nearest premises.
    expect(stepsOf(await impactOf(root, 5))).toEqual(stepsOf(impact).slice(0, 5))
  })

  test("of several roots, the nearest one counts", async () => {
    const first = await observe("first", ["S-roots"], ["S-roots"])
    const second = await observe("second", ["S-roots"])
    await infer("ofFirst", [first])
    await infer("ofBoth", [refs.ofFirst!, second, first])
    const { direct, downstream } = await get("getProvenance", "/api/provenance?sourceId=S-roots")
    expect(direct.beliefs).toHaveLength(2)
    expect(stepsOf(downstream)).toEqual([["ofFirst", 1, ["first"]], ["ofBoth", 1, ["second", "first"]]])
  })

  test("each list of a provenance has its own limit, and says only what itself left out", async () => {
    const first = await observe("cited", ["S-limits"], ["S-limits"])
    const later = await infer("rests", [first])
    const provenance = (nodes: number) => get("getProvenance", `/api/provenance?sourceId=S-limits&nodes=${nodes}`)
    const idsOf = ({ tickets }: { tickets: { finding: FindingSummary }[] }) => tickets.map(({ finding }) => finding.id)
    for (const id of ["direct-0", "direct-1", "direct-2"]) await publish(id, first, resting([first]))
    // Nothing is downstream but the one Belief, so a shortened `direct` does not touch it.
    const before = await provenance(2)
    expect([idsOf(before.direct), before.direct.omitted]).toEqual([["direct-0", "direct-1"], ["tickets"]])
    expect(before.downstream).toMatchObject({ tickets: [], omitted: [], isComplete: true })
    // These are younger than all the direct ones, and still have the room of their own list.
    for (const id of ["behind-0", "behind-1", "behind-2"]) await publish(id, later, resting([later]))
    const after = await provenance(2)
    expect([idsOf(after.direct), idsOf(after.downstream), after.downstream.omitted, after.downstream.isComplete]).toEqual([["direct-0", "direct-1"], ["behind-0", "behind-1"], ["tickets"], false])
    const whole = await provenance(3)
    expect([idsOf(whole.direct), whole.direct.omitted, idsOf(whole.downstream), whole.downstream.omitted, whole.downstream.isComplete]).toEqual([["direct-0", "direct-1", "direct-2"], [], ["behind-0", "behind-1", "behind-2"], [], true])
    // With a direct Belief cut off, neither its Tickets nor what rests on it can be shown.
    await observe("alsoCited", ["S-limits"])
    expect(await provenance(1)).toMatchObject({ direct: { omitted: ["beliefs"], tickets: [] }, downstream: { isComplete: false } })
  })

  test("a long way costs a bounded number of reads in either direction, and says that it goes on", async () => {
    const top = await observe("top", ["S-top"], ["S-top"])
    const long = 60
    let last = top
    for (let index = 0; index < long; index++) last = await infer(`step ${index}`, [last])
    const down = await impactOf(top)
    expect([down.beliefs.length, down.beliefs.at(-1)!.distance, down.unlisted, down.omitted, down.missing, down.isComplete]).toEqual([20, 20, 1, ["beliefs"], [], false])
    // The other premise of `heir` stands at the end of the same way.
    const root = await observe("besides", ["S-besides"], ["S-besides"])
    await infer("heir", [root, last])
    const up = await impactOf(root)
    expect([up.beliefs.length, up.unlisted, up.omitted, up.missing, up.isComplete]).toEqual([1, 0, ["sources"], [], false])
    // From the middle, the end is in reach, and that is all there is.
    expect(await impactOf(refs["step 45"]!)).toMatchObject({ unlisted: 0, omitted: [], isComplete: true })
  })
})

test("a private question changes no graph and no impact, whoever asks", async () => {
  const paths = ["rule", "web", "both", "answer"].flatMap(name => ["graph", "impact"].map(view => `/api/beliefs/${beliefKey(refs[name]!)}/${view}`))
  await app.interaction.setRead([tickets.open!], "alex", true)
  const read = (text: string) => text.replaceAll('"isRead":true', '"isRead":false')
  for (const path of paths) {
    const [admin, member] = [await answered(app, path, "alex"), await answered(app, path, "robin")]
    expect(admin.text.toLowerCase()).not.toContain(PRIVATE)
    for (const operation of ["investigate-suppressed", "investigate-waiting"]) expect(admin.text).not.toContain(operation)
    // Only whether the viewer has read a finding differs.
    expect([path, read(admin.text)]).toEqual([path, member.text])
  }
  const findingFor = async (member: string) => (await impactOf(refs.web!, 200, member)).tickets.find(({ finding }) => finding.id === tickets.open)!.finding as FindingSummary
  expect([(await findingFor("alex")).isRead, (await findingFor("robin")).isRead]).toEqual([true, false])
})

test("another process answers the same, and none of it asks a model", async () => {
  const before = modelCalls
  const restarted = await open(database.url)
  try {
    for (const name of ["rule", "both", "answer", "orphan"]) {
      for (const view of ["graph", "impact"]) {
        const path = `/api/beliefs/${beliefKey(refs[name]!)}/${view}`
        expect(await answered(restarted, path)).toEqual(await answered(app, path))
      }
    }
  } finally {
    await restarted.close()
  }
  expect(modelCalls).toBe(before)
})

// Counts each statement that Drizzle sends, also inside a transaction.
function countStatements({ database }: Pick<Application, "database">) {
  let statements = 0
  type Logged = { session: { logger: { logQuery(): void } } }
  const listen = (queries: unknown) => void ((queries as Logged).session.logger = { logQuery: () => void statements++ })
  const { transaction } = database
  listen(database.db)
  database.transaction = work =>
    transaction(queries => {
      listen(queries)
      return work(queries)
    })
  return async (work: () => Promise<unknown>) => {
    const before = statements
    await work()
    return statements - before
  }
}

test("a wide fan-out costs as many statements as a narrow one", async () => {
  const wide = 320
  const fan = async (name: string, count: number, asked: number) => {
    const hub = await observe(name, [`S-${name}`], [`S-${name}`])
    const mutations = Array.from({ length: count }, (_, index): Mutation => ({ type: "create", draft: draft({ claim: `${name} dependent ${index}`, kind: "inferred", confidence: "medium", basis: resting([hub]) }) }))
    const dependents: BeliefRef[] = []
    for (let start = 0; start < count; start += 40) dependents.push(...(await commit(ActorKind.Investigator, mutations.slice(start, start + 40))).changes.map(({ belief }) => belief))
    for (let index = 0; index < asked; index++) await publish(`${name}-${index}`, dependents[index]!, resting([hub]))
    return hub
  }
  const [narrow, broad] = [await fan("narrow", 3, 1), await fan("broad", wide, 20)]
  const statements = countStatements(app)
  const cost = async (hub: BeliefRef) => [await statements(() => graphOf(hub, WHOLE)), await statements(() => impactOf(hub, 200))]
  const [few, many] = [await cost(narrow), await cost(broad)]
  if (process.env.SHOW_TIMES) console.log({ few, many })
  // With the limit reached, one more read counts what stands behind it, and there is no second ring to look at.
  expect(many[0]!).toBeLessThanOrEqual(few[0]!)
  expect(many[1]!).toBeLessThanOrEqual(few[1]! + 1)
  // It was really counted. The impact of the narrow one takes the Belief, two rings of what rests on it, and the Tickets.
  expect(Math.min(...few)).toBeGreaterThanOrEqual(4)
  expect(Math.max(...few, ...many)).toBeLessThan(40)

  const { graph } = await graphOf(broad, { nodes: 100 })
  const total = 1 + 1 + wide + 20
  expect([graph.nodes.length, graph.gaps.length, graph.unlisted]).toEqual([100, 100, total - 200])
  expect(new Set(graph.gaps.map(({ reason }) => reason))).toEqual(new Set(["node_limit"]))
  expect(await impactOf(broad, 200)).toMatchObject({ unlisted: wide - 200, omitted: ["beliefs"], isComplete: false, counts: { beliefs: { active: 200, retired: 0 }, tickets: { open: 20 } } })

  // Beliefs, Tickets and captures are limited each on their own, and what is left out is always the same.
  const small = await impactOf(broad, 10)
  expect([small.beliefs.length, small.tickets.length, small.unlisted, small.omitted, small.missing]).toEqual([10, 10, wide - 10, ["beliefs", "tickets"], []])
  expect(await impactOf(broad, 10)).toEqual(small)
  expect(small.tickets).toEqual((await impactOf(broad, 200)).tickets.slice(0, 10))
  const captures = Array.from({ length: 12 }, (_, index) => `S-many-${index}`)
  await observe("many", captures, captures)
  const shared = await observe("shared", ["S-shared"], ["S-shared"])
  await infer("ofMany", [shared, refs.many!])
  const cited = await impactOf(shared, 5)
  expect([cited.beliefs.length, cited.sources.length, cited.unlisted, cited.omitted, cited.isComplete]).toEqual([1, 5, 0, ["sources"], false])
  expect(await impactOf(shared, 12)).toMatchObject({ omitted: [], missing: [], isComplete: true })
})

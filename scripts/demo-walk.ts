// Walks the four journeys of docs/mvp-sprint.md over HTTP only, against a running `demo:start`, and checks each step by
// the exact IDs that the server returned. It reads no database and calls no module.
//
//   bun run demo:walk [--until bootstrap|inspect|learn|maintain] [--out <file>]
//   bun run demo:walk --verify <file>
//
// `--until` leaves the rest to a person in the browser. `--verify` takes the record of an earlier walk and checks after a
// restart, or in a replay, that everything still stands. Exits with 1 if a check failed. `not observed` is no failure and
// no success: it names something that this run of the models did not bring up.
import { parseArgs } from "node:util"
import { beliefKey, type BeliefRef, BeliefState, type SourceRef } from "../contracts"
import { API_OPERATIONS, type ApiOperations, ApiFailure, SIMULATED_MEMBER_HEADER, type OperationInput } from "../contracts/http"
import type { z } from "zod"
import { DOCUMENTS, PULL_REQUESTS, RULE_UPDATE } from "../evals/development/scenario"

const JOURNEYS = ["bootstrap", "inspect", "learn", "maintain"] as const
type Journey = (typeof JOURNEYS)[number]
const { values } = parseArgs({
  options: {
    url: { type: "string", default: `http://127.0.0.1:${process.env.PORT ?? 3100}` },
    until: { type: "string", default: "maintain" },
    out: { type: "string", default: "dist/demo-walk.json" },
    verify: { type: "string" },
  },
})
if (!JOURNEYS.includes(values.until as Journey)) throw new Error(`--until takes one of ${JOURNEYS.join(", ")}`)
const BASE = new URL(values.url)
const DOUBLE = new URL(BASE)
DOUBLE.port = String(Number(BASE.port) + 1)

const [ALEX, ROBIN] = ["alex", "robin"]
const { rule } = DOCUMENTS
const repository = { owner: "example", name: "harbor" }
// SIMULATED. What the two invented people say. The last remark of the discussion is a wish and must not become a Belief.
const DISCUSSION = [
  { member: ALEX, text: "Was the web editor supposed to go to 50 MB? @robin, do you remember?", mentions: [ROBIN] },
  { member: ROBIN, text: "Yes. Since February the scanner reads files from the web editor as a stream.", mentions: [] },
  { member: ALEX, text: "I wonder whether we should drop all limits one day.", mentions: [] },
]
const CONCLUSION =
  "Attachments from the web editor may have up to 50 MB. The mobile app keeps its limit of 20 MB, because its files are not scanned as a stream."

type Check = { journey: string; name: string; result: "passed" | "failed" | "not observed"; detail?: unknown }
// The exact records that the later journeys and `--verify` go back to.
type Ids = Partial<{ ruleBeliefs: BeliefRef[]; ticketId: string; asserted: BeliefRef[]; reuse: { belief: BeliefRef; operationId: string }; retired: BeliefRef; replacement: BeliefRef }>
const checks: Check[] = []
const ids: Ids = {}
let journey = ""

function check(name: string, isPassed: boolean, detail?: unknown): void {
  checks.push({ journey, name, result: isPassed ? "passed" : "failed", ...(detail !== undefined && { detail }) })
  console.log(`${isPassed ? "passed      " : "FAILED      "} ${journey}: ${name}${!isPassed && detail !== undefined ? ` ${JSON.stringify(detail)}` : ""}`)
}
function notObserved(name: string, detail?: unknown): void {
  checks.push({ journey, name, result: "not observed", ...(detail !== undefined && { detail }) })
  console.log(`not observed ${journey}: ${name}`)
}
// Ends the walk, because nothing after it can be checked.
function need<T>(value: T | null | undefined, name: string): T {
  if (value === null || value === undefined) {
    check(name, false)
    throw new Stopped(name)
  }
  return value
}
class Stopped extends Error {}

type Answer<K extends keyof ApiOperations> = z.output<ApiOperations[K]["response"]>
type Input<K extends keyof ApiOperations> = Partial<OperationInput<ApiOperations[K]>>
class Refused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

async function call<K extends keyof ApiOperations>(name: K, input: Input<K> = {}, member?: string): Promise<Answer<K>> {
  const { method, path, response } = API_OPERATIONS[name]
  const { params, query, body } = input as { params?: Record<string, unknown>; query?: Record<string, unknown>; body?: unknown }
  const url = new URL(path.replace(/:(\w+)/g, (_, key: string) => encodeURIComponent(String(params?.[key]))), BASE)
  for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, String(value))
  const headers = { ...(member && { [SIMULATED_MEMBER_HEADER]: member }), ...(body !== undefined && { "Content-Type": "application/json" }) }
  const answer = await fetch(url, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) })
  const content: unknown = await answer.json()
  if (!answer.ok) {
    const { error } = ApiFailure.parse(content)
    throw new Refused(answer.status, error.code, `${name}: ${error.message}`)
  }
  return response.parse(content) as Answer<K>
}

async function refusal(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run()
    return null
  } catch (error) {
    if (error instanceof Refused) return error.code
    throw error
  }
}

// Asks every two seconds, as a screen would. Null if the time runs out.
async function until<T>(seconds: number, ask: () => Promise<T | null | undefined | false>): Promise<T | null> {
  const end = Date.now() + seconds * 1_000
  for (;;) {
    const found = await ask()
    if (found) return found
    if (Date.now() > end) return null
    await Bun.sleep(2_000)
  }
}

const keyOf = (ref: BeliefRef) => ({ beliefKey: beliefKey(ref) }) as never
const belief = (ref: BeliefRef) => call("getBelief", { params: keyOf(ref) })
const has = (refs: BeliefRef[], ref: BeliefRef) => refs.some(other => beliefKey(other) === beliefKey(ref))

// Whether every fragment has cited lines with text in it.
// A reference without a locator cites the whole capture, which marks no line.
async function opens(refs: SourceRef[]): Promise<boolean> {
  for (const { source_id, locator } of refs) {
    const { lines } = await call("getSourceFragment", { params: { sourceId: source_id }, query: { ...(locator && { locator }), context: "0" } as never })
    if (!lines.some(({ isCited, text }) => (isCited || !locator) && text.trim() !== "")) return false
  }
  return true
}

const pullRequest = async (number: number) => {
  const found = await call("getPullRequest", { params: { ...repository, number } }).catch(error => {
    if (error instanceof Refused && error.code === "not_found") return null
    throw error
  })
  return found && found.pullRequest.processing.state !== "pending" ? found : null
}
async function merge(name: keyof typeof PULL_REQUESTS) {
  const answer = await fetch(new URL(`/merge/${name}`, DOUBLE), { method: "POST" })
  if (!answer.ok) throw new Error(`The GitHub double refused ${name}`)
}

async function bootstrap() {
  const { mode, modeNote } = await call("getSession")
  check("the session says that this is a live development demo", mode === "live" && modeNote !== null, { mode, modeNote })
  const input = { name: rule.name, guidance: true, content: { text: rule.text } }
  const before = await call("listDocuments")
  if (before.documents.length > 0) {
    check("the demo starts empty. Run demo:reset and demo:start", false)
    throw new Stopped("not empty")
  }
  const preview = await call("previewDocument", { body: { name: rule.name, content: input.content } })
  check("the preview shows the exact text and writes nothing", preview.text === rule.text && (await call("listDocuments")).documents.length === 0)
  await call("addDocument", { body: input })
  const again = await call("addDocument", { body: input })
  check("the same document again adds no version", again.versions.length === 1)
  const readVersion = async (version: number) => {
    const found = await call("getDocumentVersion", { params: { document: rule.name, version } as never })
    return found.version.processing.state === "pending" ? null : found
  }
  const first = need(await until(300, () => readVersion(1)), "the document was read")
  check("the document was admitted with Beliefs", first.version.processing.state === "admitted" && first.admitted.beliefs.length > 0, first.version.processing)
  check("its stored text is the exact text", first.text === rule.text)
  const fragments = first.admitted.beliefs.flatMap(({ locators }) => first.admitted.sources.flatMap(({ source_id }) => locators.map(locator => ({ source_id, locator }))))
  check("each Belief of the document opens at its lines", fragments.length > 0 && (await opens(fragments)), { fragments: fragments.length })
  ids.ruleBeliefs = first.admitted.beliefs.map(({ ref }) => ref)

  const { repository: name } = PULL_REQUESTS.webLimit
  await call("addRepository", { body: { repository: name } })
  const { access } = await call("checkRepository", { params: repository, body: {} })
  check("access to the repository was checked", access.status === "authorized", access)
  await call("backfillRepository", { params: repository, body: { since: "2026-03-01T00:00:00.000Z" } })
  const { number, headRevision } = PULL_REQUESTS.webLimit
  const merged = need(await until(300, () => pullRequest(number)), "the merged pull request was read")
  check("the merged pull request was admitted at its revision", merged.pullRequest.processing.state === "admitted" && merged.pullRequest.headRevision === headRevision, merged.pullRequest)
  const operation = merged.admitted.operationId
  await call("syncRepository", { params: repository, body: {} })
  await Bun.sleep(12_000)
  const repeated = need(await pullRequest(number), "the pull request is still there")
  const { total } = await call("listPullRequests", { params: repository })
  check("collecting again admits nothing twice", total === 1 && repeated.admitted.operationId === operation)
}

const listFindings = (query: Input<"listFindings">["query"] = {}, member?: string) => call("listFindings", { query: { limit: "200", ...query } as never }, member)

// Waits until a finding is there and none was added for a while, so that the last ones of a change are in the list too.
async function settledFindings(since: Set<string>) {
  let last = ""
  let quietSince = Date.now()
  return until(900, async () => {
    const { items } = await listFindings()
    const fresh = items.filter(({ id }) => !since.has(id))
    const state = JSON.stringify(fresh.map(({ id }) => id).sort())
    if (state !== last) {
      last = state
      quietSince = Date.now()
    }
    return fresh.length > 0 && Date.now() - quietSince > 90_000 ? fresh : null
  })
}

async function traceToSources(ticketId: string) {
  const trace = await call("getTicketTrace", { params: { ticketId } })
  const nodes = new Map(trace.nodes.map(node => [beliefKey(node.ref), node]))
  const reached = new Set<string>()
  const sources: SourceRef[] = []
  const dead: string[] = []
  const follow = (ref: BeliefRef): void => {
    const key = beliefKey(ref)
    if (reached.has(key)) return
    reached.add(key)
    const node = nodes.get(key)
    if (!node || node.premises.length + node.sources.length === 0) return void dead.push(key)
    sources.push(...node.sources)
    node.premises.forEach(follow)
  }
  trace.roots.forEach(follow)
  return { trace, dead, sources, reached: reached.size }
}

async function inspect() {
  const findings = need(await settledFindings(new Set()), "a finding was published")
  check("a conflict became a published finding", findings.some(({ classification }) => classification === "difference"), findings.map(({ question }) => question))
  for (const delivery of ["notify", "board"] as const) {
    const label = delivery === "notify" ? "priority" : "ordinary"
    const filtered = await listFindings({ delivery })
    const [first] = filtered.items
    if (!first) {
      notObserved(`a ${label} finding`)
      continue
    }
    const { trace, dead, sources, reached } = await traceToSources(first.id)
    check(`every adopted branch of a ${label} finding ends in source lines`, dead.length === 0 && trace.missing.length === 0 && sources.length > 0 && (await opens(sources)), { ticketId: first.id, beliefs: reached, fragments: sources.length, dead, missing: trace.missing })
    const { operationId } = trace.proposal
    const judgment = await call("getJudgment", { params: { operationId } })
    const uses = judgment.runs.flatMap(({ evidence }) => evidence)
    check(`the analysis of a ${label} finding tells adopted from merely found`, uses.some(({ stage }) => stage === "adopted") && uses.some(({ stage }) => stage !== "adopted"), { operationId })
    const published = judgment.results.flatMap(({ outputs }) => outputs).filter(output => output.type === "review")
    const all = await listFindings()
    check(`the analysis of a ${label} finding shows published questions only`, published.every(output => all.items.some(({ id }) => id === output.ticketId)))
  }

  const [one] = findings
  const { id, question } = need(one, "a finding")
  const unread = async (member: string) => (await listFindings({}, member)).items.find(item => item.id === id)?.isRead === false
  await call("markFindings", { body: { ticketIds: [id], read: true } }, ALEX)
  check("reading is personal", !(await unread(ALEX)) && (await unread(ROBIN)))
  const [mine, theirs] = await Promise.all([ALEX, ROBIN].map(member => call("countFindings", {}, member)))
  check("the counts follow the viewer", mine!.unread === theirs!.unread - 1 && mine!.total === theirs!.total, { mine, theirs })
  const found = await call("search", { query: { q: question.split(/\s+/).slice(0, 4).join(" ") } as never })
  check("the search finds the finding by its words", found.findings.items.some(item => item.id === id))
  const { items: events } = await call("listActivity", { query: { limit: "200" } as never })
  const types = new Set(events.map(({ type }) => type))
  check("the activity shows intake, analysis and publication", ["intake", "investigation", "publication"].every(type => types.has(type as never)), [...types])

  const { items: topics } = await call("listTopics")
  const [topic] = topics
  if (!topic) return notObserved("a Topic with enough published findings")
  const inTopic = await listFindings({ topic: topic.id } as never)
  check("a Topic is shown from two distinct findings on and counts them", topic.findings >= 2 && inTopic.total === topic.findings, { topic: topic.name, findings: topic.findings })
  await call("pinTopic", { params: { topicId: topic.id }, body: { pinned: true } }, ALEX)
  const pinned = await Promise.all([ALEX, ROBIN].map(async member => (await call("getTopic", { params: { topicId: topic.id } }, member)).isPinned))
  check("a pin is personal", pinned[0] === true && pinned[1] === false)
}

async function learn() {
  const { items: open } = await listFindings({ status: "open" })
  // The one about the limit of the web editor. The conclusion is written for it.
  const chosen = need(open.find(({ question }) => /web/i.test(question) && !/scan/i.test(question)) ?? open[0], "an open finding")
  const params = { ticketId: chosen.id }
  ids.ticketId = chosen.id
  const existing = new Set((await listFindings()).items.map(({ id }) => id))
  for (const { member, text, mentions } of DISCUSSION) await call("addComment", { params, body: { text, mentions } }, member)
  const resolved = await call("resolveTicket", { params, body: { conclusion: CONCLUSION } }, ROBIN)
  check("the finding was resolved and its discussion is closed", resolved.resolution?.conclusion === CONCLUSION && !resolved.canComment && resolved.discussion.length === DISCUSSION.length)
  check("the same resolution again returns the first one", (await call("resolveTicket", { params, body: { conclusion: CONCLUSION } }, ROBIN)).resolution?.resolvedAt === resolved.resolution?.resolvedAt)
  check("another resolution is a conflict", (await refusal(() => call("resolveTicket", { params, body: { conclusion: "Something else." } }, ALEX))) === "conflict")
  check("a later comment is a conflict", (await refusal(() => call("addComment", { params, body: { text: "One more thing." } }, ALEX))) === "conflict")
  const processed = need(
    await until(300, async () => {
      const { resolution } = await call("getTicket", { params })
      return resolution && resolution.processing.state !== "pending" ? resolution.processing : null
    }),
    "the conclusion was processed",
  )
  check("the conclusion became asserted Beliefs", processed.state === "admitted" && processed.beliefs.length > 0, processed)
  const assertions = processed.beliefs.map(({ ref }) => ref)
  ids.asserted = assertions
  const asserted = await Promise.all(assertions.map(belief))
  check("they are asserted, and each opens at the captured conversation", asserted.every(({ belief: { kind } }) => kind === "asserted") && (await opens(asserted.flatMap(({ belief: { basis } }) => basis.source_refs))))
  check("the wish in the discussion became no Belief", asserted.every(({ belief: { claim } }) => !/drop all|all limits/i.test(claim)), asserted.map(({ belief: { claim } }) => claim))

  await merge("mobileLimit")
  await call("syncRepository", { params: repository, body: {} })
  const { number } = PULL_REQUESTS.mobileLimit
  const later = need(await until(300, () => pullRequest(number)), "the later pull request was read")
  const cause = need(later.admitted.operationId, "the later pull request was admitted")
  // The service lists a judgment only if its recorded Basis cites a Belief of the resolution. The Basis itself is shown
  // unless it belongs to a question that is not published.
  const adoption = await until(900, async () => {
    const { reuse } = await call("getTicketTrace", { params })
    for (const use of reuse) {
      const judgment = await call("getJudgment", { params: { operationId: use.operationId } })
      if (!judgment.causes.includes(cause) || !has(assertions, use.belief)) continue
      const result = judgment.results[use.resultIndex]
      const shown = [...(result?.premises ?? []), ...(result?.outputs.flatMap(output => ("premises" in output ? output.premises : [])) ?? [])]
      return { use, judgment: judgment.summary, isShown: has(shown, use.belief) }
    }
    return null
  })
  check("a judgment about the later pull request adopted the exact assertion in its Basis", adoption !== null, adoption ?? { reuse: (await call("getTicketTrace", { params })).reuse })
  if (adoption) {
    ids.reuse = { belief: adoption.use.belief, operationId: adoption.use.operationId }
    check("that judgment is later than the resolution", adoption.judgment.recordedAt > resolved.resolution!.resolvedAt)
    if (adoption.isShown) check("the judgment shows the assertion among its premises", true)
    else notObserved("the premises of that judgment, because its question is not published")
  }
  const fresh = await settledFindings(existing)
  if (fresh) console.log(`             ${fresh.length} new findings after the later pull request`)
  else notObserved("a new finding about the later pull request")
}

async function maintain() {
  const old = await Promise.all(need(ids.ruleBeliefs, "the Beliefs of the first version").map(belief))
  const target = need(old.find(({ belief: { claim } }) => /web/i.test(claim) && /20/.test(claim)), "a Belief of the first version about the limit of the web editor")
  const ref = { belief_id: target.belief.id, revision: target.belief.revision }
  const added = await call("addDocumentVersion", { params: { document: rule.name }, body: { content: { text: RULE_UPDATE } } })
  check("the update is a second version and keeps the first", added.versions.map(({ version }) => version).join() === "2,1")
  const updated = need(
    await until(900, async () => {
      const found = await call("getDocumentVersion", { params: { document: rule.name, version: 2 } as never })
      return found.version.maintenance === "done" || found.version.processing.state === "failed" ? found : null
    }),
    "Dream checked the update",
  )
  check("the update was admitted and Dream has checked it", updated.version.processing.state === "admitted")
  const now = await belief(ref)
  check("the exact old revision still opens as it was", JSON.stringify(now.belief) === JSON.stringify(target.belief))
  const head = await belief(now.head)
  const { state, retirement_reason, replaced_by, scope, basis } = head.belief
  check("the superseded limit of the web editor was retired with a reason", state === BeliefState.Retired && Boolean(retirement_reason), { state, retirement_reason, replaced_by })
  if (state !== BeliefState.Retired) return
  ids.retired = ref
  check("its scope and its evidence did not change", scope === target.belief.scope && JSON.stringify(basis) === JSON.stringify(target.belief.basis))
  const fresh = updated.admitted.beliefs.map(({ ref: each }) => each)
  check("its replacement is a Belief of the new version", replaced_by !== undefined && has(fresh, replaced_by), { replaced_by })
  if (replaced_by) ids.replacement = replaced_by
  const listed = async (query: object) => (await call("listBeliefs", { query: { limit: "200", ...query } as never })).items.some(({ ref: { belief_id } }) => belief_id === ref.belief_id)
  check("it left the active Beliefs and stands in the archive", !(await listed({ state: "active" })) && (await listed({ state: "retired" })))
  const mobile = old.filter(({ belief: { claim } }) => /mobile/i.test(claim) && !/web/i.test(claim))
  const kept = await Promise.all(mobile.map(async ({ belief: { id, revision } }) => (await belief({ belief_id: id, revision })).isCurrent))
  check("the limit of the mobile app, which the update repeats, is still held by an active Belief", kept.includes(true) || updated.admitted.beliefs.some(({ claim, isActive }) => /mobile/i.test(claim) && isActive), { kept })
  const { items: events } = await call("listActivity", { query: { type: "maintenance" } as never })
  check("the activity shows the retirement", events.some(({ beliefs }) => beliefs.some(({ belief_id }) => belief_id === ref.belief_id)))
  const [citing] = target.findings
  if (!citing) return notObserved("a finding that cites the retired limit")
  const detail = await call("getTicket", { params: { ticketId: citing.id } })
  const cited = detail.cited.find(each => beliefKey(each.ref) === beliefKey(ref))
  check("a finding that cites it keeps the old reference and shows what is current", cited?.belief?.claim === target.belief.claim && !cited.isActive && cited.current?.state === BeliefState.Retired)
}

async function verify(file: string) {
  journey = "verify"
  const { ids: recorded } = (await Bun.file(file).json()) as { ids: Ids }
  Object.assign(ids, recorded)
  const { ticketId, asserted = [], reuse, retired, replacement } = recorded
  const params = { ticketId: need(ticketId, "the record names a resolved finding") }
  const { resolution, canComment, discussion } = await call("getTicket", { params })
  check("the finding is still resolved with the same words", resolution?.conclusion === CONCLUSION && !canComment && discussion.length === DISCUSSION.length)
  check("its conclusion still names the same Beliefs", asserted.length > 0 && asserted.every(ref => has(resolution?.processing.beliefs.map(each => each.ref) ?? [], ref)))
  const { trace, dead, sources } = await traceToSources(params.ticketId)
  const areOpen = await opens(sources)
  check("every adopted branch still ends in source lines", dead.length === 0 && trace.missing.length === 0 && areOpen, { dead, missing: trace.missing, areOpen })
  if (reuse) check("the later judgment still adopts the exact assertion", trace.reuse.some(({ operationId, belief: used }) => operationId === reuse.operationId && beliefKey(used) === beliefKey(reuse.belief)))
  const { counts } = await call("listActivity")
  check("the activity still shows intake, analysis, publication and the resolution", [counts.intake, counts.investigation, counts.publication, counts.feedback].every(count => count > 0), counts)
  if (!retired || !replacement) return notObserved("a retirement in the recorded walk")
  const old = await belief(retired)
  const head = await belief(old.head)
  check("the retired limit still opens and names its replacement", head.belief.state === BeliefState.Retired && head.belief.replaced_by !== undefined && beliefKey(head.belief.replaced_by) === beliefKey(replacement))
  check("its replacement is active", (await belief(replacement)).isCurrent)
}

const started = new Date()
const steps: Record<Journey, () => Promise<void>> = { bootstrap, inspect, learn, maintain }
try {
  if (values.verify) await verify(values.verify)
  else {
    for (const name of JOURNEYS.slice(0, JOURNEYS.indexOf(values.until as Journey) + 1)) {
      journey = name
      await steps[name]()
    }
  }
} catch (error) {
  if (!(error instanceof Stopped)) check("the walk went on without an error", false, error instanceof Error ? error.message : String(error))
}
const failed = checks.filter(({ result }) => result === "failed").length
if (!values.verify) {
  const revision = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: import.meta.dir }).stdout.toString().trim()
  const session = await call("getSession").catch(() => null)
  const record = { revision, startedAt: started.toISOString(), seconds: Math.round((Date.now() - started.getTime()) / 1000), mode: session?.mode ?? null, modeNote: session?.modeNote ?? null, failed, checks, ids }
  await Bun.write(values.out, `${JSON.stringify(record, null, 2)}\n`)
}
const count = (result: Check["result"]) => checks.filter(each => each.result === result).length
console.log(`${count("passed")} passed, ${failed} failed, ${count("not observed")} not observed`)
process.exit(failed > 0 ? 1 : 0)

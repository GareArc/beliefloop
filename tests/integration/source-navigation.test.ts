// From a pull request or a document to the Beliefs that cite it and back, and the comparison of two versions, over HTTP on
// the composed application and PostgreSQL. SIMULATED: the model, GitHub and the sign-in.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test"
import { ActorKind, MutationStatus } from "../../contracts"
import { FakeGitHub, fromScenario } from "../github"
import { extracted } from "../ingestion-harness"
import { SIMULATED_KEY } from "../simulated-services"
import { startProcess, startVendor } from "./operational-support"
import { createEmptyDatabase } from "./support"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

const HARBOR = "/api/integrations/github/repositories/example/harbor"
const RULES = "/api/documents/upload%20rules.md"
const FIRST = "# Upload rules\n\nThe limit is 20 MB.\nAsk the platform team.\n"
const SECOND = "# Upload rules\n\nThe limit is 50 MB.\nAsk the platform team."
const vendor = startVendor()
let database: Awaited<ReturnType<typeof createEmptyDatabase>>
let server: Awaited<ReturnType<typeof startProcess>>

const get = async (path: string, status = 200) => {
  const answer = await server.send("GET", path, "robin")
  expect({ path, ...answer }).toMatchObject({ status })
  return answer.body
}
const claims = async (query: string) => (await get(`/api/beliefs?${query}`)).items.map(({ claim, state }: any) => `${state}: ${claim}`)
const asserted = (claim: string, line: string) => [extracted({ claim, evidence: [{ lines: line, quote: claim }] })]

beforeAll(async () => {
  database = await createEmptyDatabase()
  server = await startProcess(database.url, vendor.url, { github: new FakeGitHub([fromScenario("webLimit"), fromScenario("importLimit")]) })
  const { app, send } = server
  const process = async (beliefs: object[]) => {
    vendor.beliefs = beliefs
    await app.sources.drain()
  }
  await send("POST", "/api/documents", "alex", { name: "upload rules.md", content: { text: FIRST } })
  await process(asserted("The limit is 20 MB.", "L3"))
  await send("POST", `${RULES}/versions`, "alex", { content: { text: SECOND } })
  await process(asserted("The limit is 50 MB.", "L3"))
  await send("POST", "/api/documents", "alex", { name: "empty.txt", content: { text: "Hello\n" } })
  await process([])
  await send("POST", "/api/integrations/github/repositories", "alex", { repository: "example/harbor" })
  await send("POST", `${HARBOR}/backfill`, "alex", { since: "2026-01-01T00:00:00.000Z" })
  await process([extracted({ kind: "observed", claim: "A pull request sets a limit", evidence: [{ lines: "L1", quote: "diff --git" }] })])

  // A maintenance retires what the first version said.
  const [old] = (await send("GET", `${RULES}/versions/1`)).body.admitted.beliefs
  const as = { actor: { kind: ActorKind.Dream, id: "dream" } }
  const retired = await app.core.commit({ operation_id: "dream-1", ...as, causes: [], mutations: [{ type: "retire", target: old.ref, reason: "The new version says otherwise" }] } as never, as)
  expect(retired.status).toBe(MutationStatus.Committed)
})
afterAll(async () => {
  await server.app.close()
  await vendor.stop()
  await database.drop()
})

test("a document, one of its versions, a repository or one pull request leads to the Beliefs that cite it, also to retired ones", async () => {
  const document = "document=upload%20rules.md"
  expect(await claims(document)).toEqual(["retired: The limit is 20 MB.", "active: The limit is 50 MB."])
  expect(await claims(`${document}&state=active`)).toEqual(["active: The limit is 50 MB."])
  expect(await claims(`${document}&version=1`)).toEqual(["retired: The limit is 20 MB."])
  expect(await claims("document=empty.txt")).toEqual([])

  const repository = "repository=Example/Harbor"
  expect(await get(`/api/beliefs?${repository}&limit=1&offset=1`)).toMatchObject({ items: [expect.anything()], total: 2, counts: { active: { observed: 2, asserted: 0 } } })
  expect(await claims(`${repository}&number=41`)).toEqual(["active: A pull request sets a limit"])
  expect(await claims(`${repository}&number=41&text=nothing`)).toEqual([])
})

test("what does not exist leads nowhere, and a filter that says nothing alone is refused", async () => {
  for (const query of ["document=unknown.md", "document=upload%20rules.md&version=9", "repository=example/unknown", "repository=example/harbor&number=999", "repository=example/harbor&number=99999999999"]) expect(await get(`/api/beliefs?${query}`)).toMatchObject({ items: [], total: 0 })
  for (const query of ["number=41", "version=1", "document=a.md&number=1", "document=a.md&repository=example/harbor", "repository=harbor"]) {
    expect((await get(`/api/beliefs?${query}`, 400)).error.code).toBe("invalid_input")
  }
})

test("a Belief leads to its sources, and each source to its record, from where the way leads back", async () => {
  const records: string[] = []
  for (const { ref } of (await get("/api/beliefs")).items) {
    const belief = await get(`/api/beliefs/${ref.belief_id}%40${ref.revision}`)
    for (const { ref: cited } of belief.sources) {
      const source = await get(`/api/sources/${cited.source_id}`)
      const query = Object.entries(source.intake).map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`).join("&")
      expect((await get(`/api/beliefs?${query}`)).items.map((item: any) => item.ref.belief_id)).toContain(ref.belief_id)
      expect(source.citedBy.map(({ belief }: any) => belief.ref.belief_id)).toContain(ref.belief_id)
      records.push(JSON.stringify(source.intake))
    }
  }
  expect(records.toSorted()).toEqual(['{"document":"upload rules.md","version":1}', '{"document":"upload rules.md","version":2}', '{"repository":"example/harbor","number":41}', '{"repository":"example/harbor","number":42}'].toSorted())
})

test("a capture that no data source collected names no record, also if its place looks like one", async () => {
  const { app } = server
  const content = { location: "example/harbor/pull/41", version: "1", mediaType: "text/plain", coverage: "All of it.", content: "The limit is 20 MB.\n" }
  vendor.beliefs = asserted("The limit is 20 MB.", "L1")
  const result = await app.ingestion.text.deliver(content as never)
  expect(result.status).toBe("admitted")
  const { sources } = result as Extract<typeof result, { status: "admitted" }>
  expect((await get(`/api/sources/${sources[0]!.source_id}`)).intake).toBeNull()
})

test("two versions are compared line by line in either direction, and nothing is read by a model", async () => {
  const { calls } = vendor
  const forward = await get(`${RULES}/comparison?from=1&to=2`)
  expect(forward).toMatchObject({
    document: "upload rules.md",
    from: { version: 1, lines: 4, endsWithLineFeed: true },
    to: { version: 2, lines: 4, endsWithLineFeed: false },
    isIdentical: false,
    added: 1,
    removed: 1,
    isMinimal: true,
    isComplete: true,
  })
  expect(forward.hunks).toEqual([
    {
      lines: [
        { change: "same", from: 1, to: 1, text: "# Upload rules" },
        { change: "same", from: 2, to: 2, text: "" },
        { change: "removed", from: 3, to: null, text: "The limit is 20 MB." },
        { change: "added", from: null, to: 3, text: "The limit is 50 MB." },
        { change: "same", from: 4, to: 4, text: "Ask the platform team." },
      ],
    },
  ])
  const versions = await Promise.all([1, 2].map(version => get(`${RULES}/versions/${version}`)))
  expect([forward.from.contentHash, forward.to.contentHash]).toEqual(versions.map(({ version }) => version.contentHash))
  const back = await get(`${RULES}/comparison?from=2&to=1&context=0`)
  expect(back.hunks[0].lines.map(({ change, text }: any) => [change, text])).toEqual([["removed", "The limit is 50 MB."], ["added", "The limit is 20 MB."]])
  expect(await get(`${RULES}/comparison?from=2&to=2`)).toMatchObject({ isIdentical: true, hunks: [], added: 0, removed: 0 })
  expect(vendor.calls).toBe(calls)

  for (const path of [`${RULES}/comparison?from=1&to=3`, "/api/documents/unknown.md/comparison?from=1&to=1"]) expect((await get(path, 404)).error.code).toBe("not_found")
  for (const query of ["", "from=1", "from=0&to=1", "from=1&to=2&context=51"]) expect((await get(`${RULES}/comparison?${query}`, 400)).error.code).toBe("invalid_input")
})

// What the public judgment says about an answer that M4 did not accept. SIMULATED: the model answers are written here.
// The Investigator itself runs, so a change of its wording that the views no longer recognise fails this test.
import { expect, setDefaultTimeout, test } from "bun:test"
import { ActorKind } from "@beliefloop/contracts"
import { compose } from "../../src/composition"
import { draft, prepared } from "../contract/examples"
import { SIMULATED_KEY, simulatedModels } from "../simulated-services"
import { completion, fakeVendor } from "../unit/models/support"
import { historian } from "./evidence-support"
import { encoderA } from "./memory-support"
import { createEmptyDatabase, memoryUrlOf } from "./support"
import { SIMULATED_IDENTITY } from "../identity"

setDefaultTimeout(60_000)
process.env[SIMULATED_KEY] = "sk-simulated"

const answer = (content: object) => completion({ content: JSON.stringify(content) }, "stop", { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 })

test("a question that was refused leaves no sign in the reason of its Seed", async () => {
  const database = await createEmptyDatabase()
  const vendor = fakeVendor()
  const app = await compose(
    { databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 },
    { identity: SIMULATED_IDENTITY, log: () => {}, modelDefaults: simulatedModels(vendor.url), encoder: encoderA() },
  )
  try {
    const basis = { source_refs: [{ source_id: "S-limit", locator: "L1" }], premise_refs: [], reason: "The line says so" }
    const create = { type: "create" as const, draft: draft({ claim: "Uploads may be 200 MB at most", kind: "asserted", basis }) }
    const { changes } = await historian(app).commit(ActorKind.Provider, "ingest-limit", [create], [prepared("S-limit", "Uploads may be 200 MB at most\n")])
    const refused = answer({
      results: [
        {
          seed: "S1",
          comparison: "different",
          rationale: "kestrel",
          evidence: ["S1"],
          inferences: [],
          questions: [{ about: "S1", question: "kestrel?", reason: "kestrel", delivery: "notify", evidence: ["B99"] }],
          set_aside: [],
        },
      ],
    })
    vendor.reply(answer({ seeds: [{ seed: "S1", questions: ["Which limit holds"], queries: ["upload limit"] }] }), refused, refused, refused, refused)
    await app.investigations.investigate("refused", [changes[0]!.belief])

    const read = async (path: string) => JSON.parse(await (await app.api.request(path)).text())
    const { results } = await read("/api/judgments/refused")
    expect(results).toMatchObject([{ status: "unresolved", reason: "The investigation gave no valid result for this Seed" }])
    expect((await read("/api/search?q=question+evidence")).judgments.total).toBe(0)
  } finally {
    await app.close()
    await database.drop()
  }
})

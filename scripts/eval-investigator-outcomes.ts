// REAL MODEL, INVENTED RECORDS, SIMULATED SEARCH. Runs the Investigator on the development cases of
// evals/investigator/outcomes.json and compares the outcome of each Seed with what a person expects. The reads and the
// trace are the doubles of the tests, so this shows how the model decides, not how well anything is found.
//
//   bun scripts/eval-investigator-outcomes.ts run --out <dir> [--runs 3] [--only <case>,<case>] [--parallel 3]
//   bun scripts/eval-investigator-outcomes.ts score --out <dir>
//
// `--out` belongs outside the repository, because the recorded events hold the raw answers of the model. Exits with 2,
// without a call, if the key of the profile is not set.
import { mkdir, readdir } from "node:fs/promises"
import { parseArgs } from "node:util"
import { z } from "zod"
import { ActorKind, OutputType, ReadStatus, type SeedResult, SeedStatus, type TraceEvent } from "../contracts"
import { Cases } from "../evals/skeptic/evaluation"
import { DEFAULT_SETTINGS } from "../src/composition"
import { createModels, parseModelConfig } from "../src/infrastructure/models"
import { OUTCOME } from "../src/modules/investigation"
import { breakDownUsage } from "../src/modules/trace"
import { callsIn, investigationHarness } from "../tests/investigation-harness"
import { admitCapture } from "./skeptic-records"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, runs: { type: "string", default: "3" }, only: { type: "string" }, parallel: { type: "string", default: "3" } },
})
const { tokensForOneSeed, modelCalls, timeoutMs } = DEFAULT_SETTINGS.limits

const load = async (name: string): Promise<unknown> => Bun.file(new URL(`../evals/investigator/${name}.json`, import.meta.url)).json()
// `unreadable` names captures whose text cannot be read, although their Beliefs can.
const Case = Cases.shape.cases.element.omit({ candidate: true, later: true }).extend({ unreadable: z.array(z.string()).default([]) })
type Case = z.infer<typeof Case>
const { background, cases } = Cases.extend({ cases: z.array(Case) }).parse(await load("outcomes"))
const Expectation = z.strictObject({ status: z.enum(SeedStatus), outputs: z.boolean(), aligned: z.boolean().nullable() })
const { cases: expectations } = z.strictObject({ about: z.string(), cases: z.record(z.string(), Expectation) }).parse(await load("outcomes-expectations"))

type Stored = { case: string; repeat: number; result: SeedResult | null; comparison: string | null; error: string | null; events: TraceEvent[] }

if (!values.out) throw new Error("--out <dir> is required")
const out = values.out
if (positionals[0] === "run") await run()
else if (positionals[0] !== "score") throw new Error("Use run or score")
await score()

async function run() {
  const models = createModels(parseModelConfig(await Bun.file(new URL("../models.yaml", import.meta.url)).text()), process.env)
  if (models.missingSecrets.length > 0) {
    console.error(`PENDING: no live call was made. Set ${models.missingSecrets.join(", ")}.`)
    process.exit(2)
  }
  const gateway = models.generation(ActorKind.Investigator)
  const wanted = values.only?.split(",") ?? cases.map(({ id }) => id)
  const chosen = cases.filter(({ id }) => wanted.includes(id))
  if (chosen.length < wanted.length) throw new Error("--only names an unknown case")
  await mkdir(out, { recursive: true })
  const waiting = Array.from({ length: Number(values.runs) }, (_, repeat) => chosen.map(own => ({ own, repeat }))).flat()

  async function perform({ id, change, unreadable }: Case, repeat: number): Promise<Stored> {
    const harness = investigationHarness()
    for (const capture of background) await admitCapture(harness.core, capture, new Date())
    const [seed] = (await admitCapture(harness.core, change, new Date())).values()
    const hidden = new Set(unreadable.map(capture => `source-${capture}`))
    const ran = await harness
      .investigate([seed!], gateway, {
        budget: { maxTokens: tokensForOneSeed, maxModelCalls: modelCalls, timeoutMs },
        signal: AbortSignal.timeout(timeoutMs),
        read: own => ({ ...own, readSource: async (ref, limits) => (hidden.has(ref.source_id) ? { status: ReadStatus.NotFound } : own.readSource(ref, limits)) }),
      })
      .catch(error => ({ results: [null], events: (error.events ?? []) as TraceEvent[], error: String(error) }))
    const outcome = callsIn(ran.events).find(({ operation }) => operation === OUTCOME)
    return { case: id, repeat, result: ran.results[0]!, comparison: outcome?.output.seeds[0].comparison ?? null, error: "error" in ran ? ran.error : null, events: ran.events }
  }

  await Promise.all(
    Array.from({ length: Number(values.parallel) }, async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        const { own, repeat } = next
        await Bun.write(`${out}/${own.id}_${repeat}.json`, JSON.stringify(await perform(own, repeat)))
        console.error(`${own.id} #${repeat + 1}`)
      }
    }),
  )
  await models.close()
}

// What differs from the expectation, or null. A question where the Seed should stay open is neither of the two wrong
// statuses, so it is counted for itself.
function differenceOf({ case: id, result }: Stored): string | null {
  const expected = expectations[id]!
  if (!result) return "failed"
  if (result.outputs.length > 0) return expected.outputs ? null : "unexpected output"
  if (result.status !== expected.status) return result.status === SeedStatus.Covered ? "wrongly covered" : "wrongly unresolved"
  if (expected.outputs) return "missing output"
  const isAligned = result.status === SeedStatus.Covered && result.assessment !== undefined
  return expected.aligned === null || expected.aligned === isAligned ? null : isAligned ? "wrongly aligned" : "missing alignment"
}

async function score() {
  const files = (await readdir(out)).filter(name => name.endsWith(".json")).sort()
  const runs: Stored[] = await Promise.all(files.map(name => Bun.file(`${out}/${name}`).json()))
  const counts = Object.entries(Object.groupBy(runs, run => differenceOf(run) ?? "as expected")).map(([what, found]) => [what, found!.length])
  const usage = breakDownUsage(runs.flatMap(({ events }) => events)).map(({ model, purpose, calls, failed, unfinished, tokens }) => ({ model, purpose, calls, failed, unfinished, tokens }))
  const shown = runs.map(run => {
    const { case: id, repeat, result, comparison, error } = run
    const outputs = result?.outputs.map(output => (output.type === OutputType.Inferred ? `inference: ${output.draft.claim}` : `question: ${output.intent.question}`))
    return {
      run: `${id} #${repeat + 1}`,
      difference: differenceOf(run),
      status: result?.status ?? null,
      comparison,
      ...(result && "assessment" in result && { assessment: result.assessment }),
      reason: error ?? (result?.status === SeedStatus.Unresolved ? result.reason : (result?.basis?.reason ?? null)),
      outputs,
    }
  })
  console.log(JSON.stringify({ runs: runs.length, counts: Object.fromEntries(counts), shown, usage }, null, 2))
}

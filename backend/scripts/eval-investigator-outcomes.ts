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
import { ActorKind, OutputType, SeedStatus } from "@beliefloop/contracts"
import { createModels, parseModelConfig } from "../src/infrastructure/models"
import { breakDownUsage } from "../src/modules/trace"
import { decideOutcome, differenceOf, OutcomeCases, OutcomeExpectations, type OutcomeRun } from "./outcome-case"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, runs: { type: "string", default: "3" }, only: { type: "string" }, parallel: { type: "string", default: "3" } },
})

const load = async (name: string): Promise<unknown> => Bun.file(new URL(`../evals/investigator/${name}.json`, import.meta.url)).json()
const { background, cases } = OutcomeCases.parse(await load("outcomes"))
const { cases: expectations } = OutcomeExpectations.parse(await load("outcomes-expectations"))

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

  await Promise.all(
    Array.from({ length: Number(values.parallel) }, async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        const { own, repeat } = next
        await Bun.write(`${out}/${own.id}_${repeat}.json`, JSON.stringify(await decideOutcome(own, background, repeat, { gateway })))
        console.error(`${own.id} #${repeat + 1}`)
      }
    }),
  )
  await models.close()
}

async function score() {
  const files = (await readdir(out)).filter(name => name.endsWith(".json")).sort()
  const runs: OutcomeRun[] = await Promise.all(files.map(name => Bun.file(`${out}/${name}`).json()))
  const usage = breakDownUsage(runs.flatMap(({ events }) => events)).map(({ model, purpose, calls, failed, unfinished, tokens }) => ({ model, purpose, calls, failed, unfinished, tokens }))
  const failed = runs.flatMap(({ case: id, repeat, error }) => (error ? [`${id} #${repeat + 1}: ${error}`] : []))
  const seeds = runs.flatMap(({ case: id, repeat, results, comparisons }) =>
    results.map((result, index) => ({
      seed: `${id} #${repeat + 1} S${index + 1}`,
      difference: differenceOf(expectations[id]!, result),
      status: result.status,
      comparison: comparisons[index],
      ...("assessment" in result && { assessment: result.assessment }),
      reason: result.status === SeedStatus.Unresolved ? result.reason : (result.basis?.reason ?? null),
      outputs: result.outputs.map(output => (output.type === OutputType.Inferred ? `inference: ${output.draft.claim}` : `question: ${output.intent.question}`)),
    })),
  )
  const counts = Object.fromEntries(Object.entries(Object.groupBy(seeds, ({ difference }) => difference ?? "as expected")).map(([what, found]) => [what, found!.length]))
  console.log(JSON.stringify({ runs: runs.length, failed, counts, seeds, usage }, null, 2))
}

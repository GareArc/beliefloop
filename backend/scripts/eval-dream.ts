// REAL MODEL, INVENTED RECORDS. Lets Dream check one record per development case of evals/dream and compares what it
// changed with what a person expects. Search, exact reads, Lifecycle and Trace are real. See evals/dream/README.md.
//
//   bun run eval:dream run --out <dir> [--runs 2] [--only <case>,<case>] [--parallel 3]
//   bun run eval:dream score --out <dir>
//
// Every run gets a database of its own and drops it. `--out` belongs outside the repository, because the recorded events
// hold the raw answers of the model. Exits with 2, without a call, if the key of the profile is not set.
import { mkdir, readdir } from "node:fs/promises"
import { parseArgs } from "node:util"
import type { EmbeddingModel } from "@beliefloop/contracts"
import { compose } from "../src/composition"
import { createModels, parseModelConfig } from "../src/infrastructure/models"
import { breakDownUsage } from "../src/modules/trace"
import { createEmptyDatabase, memoryUrlOf } from "../tests/integration/support"
import { type DreamCase, DreamCases, DreamExpectations, type DreamRun, judge, maintain } from "./dream-case"
import { worldOf } from "./eval-world"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, runs: { type: "string", default: "2" }, only: { type: "string" }, parallel: { type: "string", default: "3" } },
})
const load = async (name: string): Promise<unknown> => Bun.file(new URL(`../evals/dream/${name}.json`, import.meta.url)).json()
const { background, cases } = DreamCases.parse(await load("cases"))
const { cases: expectations } = DreamExpectations.parse(await load("expectations"))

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
  const wanted = values.only?.split(",") ?? cases.map(({ id }) => id)
  const chosen = cases.filter(({ id }) => wanted.includes(id))
  if (chosen.length < wanted.length) throw new Error("--only names an unknown case")
  await mkdir(out, { recursive: true })
  const waiting = Array.from({ length: Number(values.runs) }, (_, repeat) => chosen.map(own => ({ own, repeat }))).flat()
  await Promise.all(
    Array.from({ length: Number(values.parallel) }, async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        const { own, repeat } = next
        // A run that breaks must not take the others with it: they cost money.
        const stored = await perform(own, repeat, models.embedding).catch((error): DreamRun => ({ case: own.id, repeat, result: null, reason: "", retired: {}, error: String(error), events: [], names: {} }))
        await Bun.write(`${out}/${own.id}_${repeat}.json`, JSON.stringify(stored))
        console.error(`${own.id} #${repeat + 1}: ${stored.error ?? stored.result}`)
      }
    }),
  )
  await models.close()
}

async function perform(own: DreamCase, repeat: number, encoder: EmbeddingModel): Promise<DreamRun> {
  const database = await createEmptyDatabase()
  const app = await compose({ databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 }, { log: () => {}, encoder })
  try {
    return await maintain(own, background, repeat, worldOf(app))
  } finally {
    await app.close()
    await database.drop()
  }
}

async function score() {
  const files = (await readdir(out)).filter(name => name.endsWith(".json")).sort()
  const runs: DreamRun[] = await Promise.all(files.map(name => Bun.file(`${out}/${name}`).json()))
  const judged = runs.map(run => judge(run, expectations[run.case]!))
  console.log(
    JSON.stringify(
      {
        runs: judged.length,
        passed: judged.filter(({ passed }) => passed).length,
        // The worse kind of mistake: something that still holds was withdrawn.
        wronglyRetired: judged.filter(({ changedTooMuch }) => changedTooMuch.length > 0).map(({ run }) => run),
        missed: judged.filter(({ missed, error }) => !error && missed.length > 0).map(({ run }) => run),
        failed: judged.filter(({ error }) => error).map(({ run, error }) => `${run}: ${error}`),
        details: judged,
        // Unknown counters stand beside what was reported and are never counted as zero.
        usage: breakDownUsage(runs.flatMap(({ events }) => events)).map(({ model, purpose, calls, failed, unfinished, tokens }) => ({ model, purpose, calls, failed, unfinished, tokens })),
      },
      null,
      2,
    ),
  )
}

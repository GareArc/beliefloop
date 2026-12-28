// REAL MODEL, INVENTED RECORDS. Compares two policies on the development cases of evals/skeptic: the Investigator alone,
// where every question would be published, and the Investigator with the Skeptic, which looks for conflicts itself and
// makes the final review. Both start from the same frozen cognition, and the review sees the questions of the same
// judgments. See evals/skeptic/README.md.
//
//   bun run eval:skeptic run --out <dir> [--runs 3] [--only <case>,<case>] [--parallel 3]
//   bun run eval:skeptic score --out <dir>
//
// Every run gets a database of its own and drops it. `--out` belongs outside the repository, because the recorded events
// hold the raw answers of the model. Exits with 2, without a call, if the key of the profile is not set.
import { mkdir, readdir } from "node:fs/promises"
import { parseArgs } from "node:util"
import type { EmbeddingModel, TraceEvent } from "@beliefloop/contracts"
import { type Case, Cases, Expectations, scoreArms, scoreDispositions } from "../evals/skeptic/evaluation"
import { compose } from "../src/composition"
import { createModels, parseModelConfig } from "../src/infrastructure/models"
import { breakDownUsage } from "../src/modules/trace"
import { createEmptyDatabase, memoryUrlOf } from "../tests/integration/support"
import { worldOf } from "./eval-world"
import { investigateAndReview, type SkepticRun } from "./skeptic-case"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, runs: { type: "string", default: "3" }, only: { type: "string" }, parallel: { type: "string", default: "3" } },
})

const load = async (name: string): Promise<unknown> => Bun.file(new URL(`../evals/skeptic/${name}.json`, import.meta.url)).json()
const { background, cases } = Cases.parse(await load("cases"))
const { cases: expectations } = Expectations.parse(await load("expectations"))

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
        const started = performance.now()
        // A run that breaks must not take the others with it: they cost money.
        const stored = await perform(own, repeat, models.embedding).catch((error): SkepticRun => ({ case: own.id, repeat, findings: [], errors: [String(error)], events: {}, names: {} }))
        await Bun.write(`${out}/${own.id}_${repeat}.json`, JSON.stringify(stored))
        console.error(`${own.id} #${repeat + 1}: ${Math.round((performance.now() - started) / 1000)} s ${stored.errors.join("; ")}`)
      }
    }),
  )
  await models.close()
}

async function perform(own: Case, repeat: number, encoder: EmbeddingModel): Promise<SkepticRun> {
  const database = await createEmptyDatabase()
  const app = await compose({ databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 }, { log: () => {}, encoder })
  try {
    return await investigateAndReview(own, background, repeat, worldOf(app))
  } finally {
    await app.close()
    await database.drop()
  }
}

async function score() {
  const files = (await readdir(out)).filter(name => name.endsWith(".json")).sort()
  const runs: SkepticRun[] = await Promise.all(files.map(name => Bun.file(`${out}/${name}`).json()))
  const byRole = new Map<string, TraceEvent[]>()
  for (const { events } of runs) for (const [role, own] of Object.entries(events)) byRole.set(role, [...(byRole.get(role) ?? []), ...own])
  console.log(
    JSON.stringify(
      {
        runs: runs.length,
        errors: runs.flatMap(({ case: id, repeat, errors }) => errors.map(error => `${id} #${repeat + 1}: ${error}`)),
        arms: scoreArms(runs, expectations),
        dispositions: { prepared: scoreDispositions(runs, expectations, true), found: scoreDispositions(runs, expectations, false) },
        findings: runs.map(({ case: id, repeat, findings }) => ({ run: `${id} #${repeat + 1}`, findings: findings.map(({ proposer, cites, decision, verdict }) => `${proposer} [${cites.join(", ")}] ${verdict ?? "-"} -> ${decision ?? "failed"}`) })),
        // Unknown counters stand beside what was reported and are never counted as zero.
        usage: [...byRole].flatMap(([role, events]) => breakDownUsage(events).map(({ model, purpose, calls, failed, unfinished, tokens }) => ({ role, model, purpose, calls, failed, unfinished, tokens }))),
      },
      null,
      2,
    ),
  )
}

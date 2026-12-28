// OFFLINE. Runs development cases of the Investigator, the Skeptic and Dream with a script instead of a model, writes one
// summary, and compares two of them. No key, no network, no cost. See evals/offline/README.md.
//
//   bun run eval:offline run --out <file> [--suite <suite>,…] [--only <case>,…] [--retrieval words|memory]
//   bun run eval:offline compare <baseline> <current> [--out <file>]
//
// Exits with 1 for deterministic failures (`run`) or new ones (`compare`), and with 2 if it refused to start.
import { realpath } from "node:fs/promises"
import { basename, dirname, join, resolve, sep } from "node:path"
import { parseArgs } from "node:util"
import { checkout } from "./checkout"
import { SCRIPT } from "./offline-model"
import { inputOf, LIMITS, type Options, RETRIEVALS, SUITES } from "./offline-suites"
import { compare, normalize, reportDiff, reportSummary, Summary } from "./offline-summary"

export class Refused extends Error {}
const EVALS = resolve(import.meta.dir, "../evals")
const hashOf = (...parts: string[]) => `sha256:${new Bun.CryptoHasher("sha256").update(parts.join("\0")).digest("hex")}`

type Selection = { suites?: string[]; only?: string[] } & Options

export async function evaluate({ suites: names = Object.keys(SUITES), only, ...options }: Selection): Promise<Summary> {
  const refused = names.filter(name => !Object.hasOwn(SUITES, name))
  if (refused.length > 0) throw new Refused(`Refused: ${refused.join(", ")} is no development suite of this command. It runs only ${Object.keys(SUITES).join(", ")}.`)
  const chosen = await Promise.all(Object.entries(SUITES).filter(([name]) => names.includes(name)).map(async ([suite, own]) => ({ suite, own, all: await own.cases() })))
  const unknown = only?.filter(id => !chosen.some(({ all }) => all.includes(id))) ?? []
  if (unknown.length > 0) throw new Refused(`Refused: no chosen suite has a case ${unknown.join(", ")}.`)
  const configuration = { model: SCRIPT, retrieval: options.retrieval, limits: LIMITS }
  const suites = []
  const cases = []
  for (const { suite, own, all } of chosen) {
    const ids = all.filter(id => only?.includes(id) ?? true)
    if (ids.length === 0) continue
    const { reports, score } = await own.run(ids, options)
    suites.push({ suite, inputs: hashOf(...(await Promise.all(own.files.map(file => inputOf(file).text())))), cases: ids, score: score as Summary["suites"][number]["score"] })
    cases.push(...reports)
  }
  return normalize({ code: await checkout(), configuration: { ...configuration, fingerprint: hashOf(JSON.stringify(configuration)) }, suites, cases })
}

// A summary never lies among the inputs, so neither a mistake nor a link can make this command read or replace one.
export async function summaryPath(path: string): Promise<string> {
  const full = resolve(path)
  const real = await realpath(full).catch(async () => join(await realpath(dirname(full)).catch(() => dirname(full)), basename(full)))
  if (`${real}${sep}`.startsWith(`${EVALS}${sep}`)) throw new Refused("Refused: evals/ holds inputs, some of them reserved. Keep summaries outside of it.")
  return real
}

async function load(path: string): Promise<Summary> {
  const found = Summary.safeParse(await Bun.file(await summaryPath(path)).json().catch(() => null))
  if (!found.success) throw new Refused(`Refused: ${path} is no summary of this version of the command.`)
  return found.data
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { out: { type: "string" }, suite: { type: "string" }, only: { type: "string" }, retrieval: { type: "string", default: "words" } },
  })
  const [step, ...paths] = positionals
  const out = values.out === undefined ? null : await summaryPath(values.out)
  const save = (value: unknown) => out && Bun.write(out, `${JSON.stringify(value, null, 2)}\n`)
  if (step === "run") {
    const retrieval = RETRIEVALS.find(name => name === values.retrieval)
    if (!out || !retrieval || paths.length > 0) throw new Refused(`run needs --out <file>, and --retrieval is one of ${RETRIEVALS.join(", ")}.`)
    const summary = await evaluate({ suites: values.suite?.split(","), only: values.only?.split(","), retrieval })
    await save(summary)
    console.log(reportSummary(summary))
    return summary.cases.some(({ failures }) => failures.length > 0)
  }
  const [baseline, current] = paths
  if (step !== "compare" || !baseline || !current || paths.length > 2) throw new Refused("Use run --out <file>, or compare <baseline> <current>.")
  const diff = compare(await load(baseline), await load(current))
  await save(diff)
  console.log(reportDiff(diff))
  return diff.cases.some(({ failures }) => failures.added.length > 0)
}

if (import.meta.main) {
  process.exitCode = await main().then(Number, (error: unknown) => {
    const isMisuse = error instanceof Error && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS")
    if (!isMisuse && !(error instanceof Refused)) throw error
    console.error((error as Error).message)
    return 2
  })
}

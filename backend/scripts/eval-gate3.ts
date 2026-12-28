// Gate 3 (issue #34): one fixed counterfactual group and its cases, from identical cognition, through the real
// composition with real models. The steps, the checks and their limits are in evals/gate3/README.md.
//
//   bun run eval:gate3 prepare --group development --out <dir> [--quiet-ms 300000]
//       [--states control,a]   a part of the development group, to spend less
//   bun run eval:gate3 prepare --group regression --sha <sha> --out <dir>
//   bun run eval:gate3 prepare --group external --folder <dir> --hash <hash> --sha <sha> --out <dir>
//   bun run eval:gate3 check --folder <dir>     the format and the hash of an external group, needs nothing else
//   bun run eval:gate3 run --out <dir> --repetition <n> [--parallel 4]       REAL MODEL, paid
//   bun run eval:gate3 replay --out <dir>       every model disabled, needs the databases
//   bun run eval:gate3 score --out <dir>        needs neither a model nor a database
//   bun run eval:gate3 drop --out <dir>         drops the databases of <dir>
//   bun run eval:gate3 selftest                 SIMULATED model, needs a database
//
// Without the key of a profile, `run` exits with 2 before any call. It also stops with 2 at the first refusal that no
// retry can mend, such as an account without credit. SIGINT and SIGTERM end it at once and mark the repetition as broken.
// `score` exits with 1 if a check did not pass.
import { renameSync, writeFileSync } from "node:fs"
import { mkdir, readdir } from "node:fs/promises"
import { resolve } from "node:path"
import { parseArgs } from "node:util"
import { $ } from "bun"
import { loadExpectations } from "../evals/expectations"
import { loadInputs } from "../evals/scenario"
import { createModels, parseModelConfig } from "../src/infrastructure/models"
import { startForwarder } from "./eval-gate3-forwarder"
import { EVIDENCE, type Group, hashOfFolder, problemsOf, requireUnchanged, scenarioOf } from "./eval-gate3-group"
import { invalidIn, withoutInvalid } from "./eval-gate3-aborted"
import { replayState } from "./eval-gate3-replay"
import { type ForwardedCalls, reportOf, verdictOn } from "./eval-gate3-report"
import { changedSettings, dropState, type Plan, runRepetition, settingsFor, type StateRecord, WORLDS } from "./eval-gate3-run"
import { type ReplayResult, scoreRepetition, usageOf } from "./eval-gate3-score"
import { selftest } from "./eval-gate3-selftest"

// Paths start at backend/. The old locked inputs and labels, the loaders and the scorer, as git objects. Any change makes another evaluation, so a
// locked group then refuses to start.
const PINNED = {
  "evals/publishing-defaults": "332eeb64216194e3cd99730abd646c3b57921c97",
  "evals/expectations.ts": "debcf173e8ec2518d50e23783431fdb5cdf8592b",
  "evals/scenario.ts": "7971083fbb291387a0682c38a75477388ce1eec9",
  "scripts/eval-gate3-score.ts": "ef987f4cdf1d4e725711a12f4eb13436a1890ccf",
}
const MODELS_FILE = new URL("../models.yaml", import.meta.url)
const ROOT = new URL("..", import.meta.url).pathname
const PENDING = 2
const STOPPED = 130

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    group: { type: "string", default: "development" },
    folder: { type: "string" },
    hash: { type: "string" },
    sha: { type: "string" },
    states: { type: "string" },
    "quiet-ms": { type: "string", default: "300000" },
    repetition: { type: "string", default: "1" },
    parallel: { type: "string", default: "4" },
  },
})
const out = resolve(values.out ?? ".")
const [command] = positionals
if (command !== "selftest" && command !== "check" && !values.out) throw new Error("--out <dir> is required. Keep it outside the repository.")

// In one step and without waiting, so that a signal can neither leave half a file nor lose the last one.
function save(file: string, value: unknown): void {
  writeFileSync(`${out}/${file}.part`, `${JSON.stringify(value, null, 2)}\n`)
  renameSync(`${out}/${file}.part`, `${out}/${file}`)
}
const load = async <T>(file: string) => (await Bun.file(`${out}/${file}`).json()) as T
const loadIfAny = async <T>(file: string) => ((await Bun.file(`${out}/${file}`).exists()) ? load<T>(file) : null)
const say = (line: string) => console.error(`${new Date().toISOString().slice(11, 19)} ${line}`)
const git = async (...args: string[]) => (await $`git -C ${ROOT} ${args}`.text()).trim()
const prefixOf = (repetition: string) => `gate3_${new Bun.CryptoHasher("sha256").update(out).digest("hex").slice(0, 6)}_${repetition}`

async function stateOfCode() {
  return { sha: await git("rev-parse", "HEAD"), isClean: (await git("status", "--porcelain")) === "" }
}

async function requireLocked(sha: string | undefined) {
  const code = await stateOfCode()
  if (!sha || code.sha !== sha) throw new Error(`The locked group runs only on the commit that --sha names, and this is ${code.sha}`)
  if (!code.isClean) throw new Error("The locked group runs only on a clean checkout")
  for (const [path, pinned] of Object.entries(PINNED)) {
    if ((await git("rev-parse", `HEAD:./${path}`)) !== pinned) throw new Error(`${path} is not what was locked`)
  }
}

async function loadGroup(group: Group) {
  await requireUnchanged(group)
  const scenario = scenarioOf(group)
  return { inputs: await loadInputs(scenario), expectations: await loadExpectations(scenario) }
}

async function check() {
  if (!values.folder) throw new Error("--folder <dir> is required")
  const folder = resolve(values.folder)
  const hash = await hashOfFolder(folder)
  const { inputs, expectations } = await loadGroup({ group: "external", folder, hash })
  const problems = problemsOf(inputs, expectations)
  for (const problem of problems) console.log(`- ${problem}`)
  console.log(`${problems.length} problems. Hash of the folder: ${hash}`)
  process.exitCode = problems.length === 0 ? 0 : 1
}

async function prepare() {
  const { group } = values
  if (group !== "development" && group !== "regression" && group !== "external") throw new Error("--group is development, regression or external")
  const isLocked = group !== "development"
  if (isLocked) await requireLocked(values.sha)
  if (isLocked && values.states) throw new Error("A locked group runs as a whole")
  const source: Group = group === "external" ? { group, folder: resolve(values.folder ?? ""), hash: values.hash } : { group }
  if (await Bun.file(`${out}/plan.json`).exists()) throw new Error(`${out} holds a plan already`)
  const { inputs, expectations } = await loadGroup(source)
  const problems = group === "external" ? problemsOf(inputs, expectations) : []
  if (problems.length > 0) throw new Error(`The group has ${problems.length} problems. See: eval:gate3 check`)
  const { captures, replies } = inputs
  // Only what has to be admitted and in which order. The expected actions stay behind.
  const { counterfactual, cases } = expectations
  const { known, incoming, worlds } = counterfactual
  const branches = [
    ...WORLDS.map(name => ({ name, known, incoming, reply: worlds[name].reply })),
    ...cases.map(({ id, known, incoming, reply }) => ({ name: `case-${id}`, known, incoming, reply })),
  ]
  const wanted = values.states?.split(",") ?? branches.map(({ name }) => name)
  const unknown = wanted.filter(name => !branches.some(branch => branch.name === name))
  if (unknown.length > 0) throw new Error(`There is no state ${unknown.join(", ")}`)
  const plan: Plan = {
    ...source,
    evidence: EVIDENCE[group],
    isLocked,
    ...(await stateOfCode()),
    inputs: Object.fromEntries([...captures.map(({ source }) => [source.id, source.content_hash]), ["replies", `sha256:${new Bun.CryptoHasher("sha256").update(JSON.stringify(replies)).digest("hex")}`]]),
    modelsHash: `sha256:${new Bun.CryptoHasher("sha256").update(await Bun.file(MODELS_FILE).text()).digest("hex")}`,
    quietMs: Number(values["quiet-ms"]),
    changedSettings: changedSettings(settingsFor(Number(values["quiet-ms"]))),
    branches: branches.filter(({ name }) => wanted.includes(name)),
  }
  await mkdir(out, { recursive: true })
  save("plan.json", plan)
  say(`prepared ${group}: ${plan.branches.length} states on ${plan.sha}`)
}

async function run() {
  const plan = await load<Plan>("plan.json")
  if (plan.isLocked) await requireLocked(plan.sha)
  else if ((await stateOfCode()).sha !== plan.sha) say("WARNING: the code has another commit than the plan")
  const { inputs } = await loadGroup(plan)
  const modelsYaml = await Bun.file(MODELS_FILE).text()
  const models = createModels(parseModelConfig(modelsYaml), process.env)
  if (models.missingSecrets.length > 0) {
    console.error(`PENDING: no live call was made. Set ${models.missingSecrets.join(", ")}.`)
    process.exit(PENDING)
  }
  const directory = `r${Number(values.repetition)}`
  // A repetition runs once, whatever comes of it. A failed one stays in the report.
  if (await Bun.file(`${out}/${directory}/started.json`).exists()) throw new Error(`Repetition ${values.repetition} has run. Choose another number.`)
  await mkdir(`${out}/${directory}`, { recursive: true })
  const startedAt = new Date().toISOString()
  save(`${directory}/started.json`, { startedAt, ...(await stateOfCode()) })
  const forwarder = startForwarder(modelsYaml)
  const started = performance.now()
  const saveCalls = (stopped: string | null) => save(`${directory}/calls.json`, { ms: Math.round(performance.now() - started), stopped, underWay: forwarder.underWay(), calls: forwarder.calls } satisfies ForwardedCalls)
  // Whoever stops the run may kill it soon after, so nothing is waited for. The databases keep what was under way. The
  // handler stays, because `bun run` passes on a signal that the process got already, and the second one would kill it.
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      saveCalls(`${signal} at ${new Date().toISOString()}`)
      say(`BROKEN: stopped by ${signal}`)
      process.exit(STOPPED)
    })
  }
  try {
    await runRepetition({
      plan,
      inputs,
      settings: settingsFor(plan.quietMs),
      forwarder,
      encoder: models.embedding,
      prefix: prefixOf(directory),
      parallel: Number(values.parallel),
      save: async record => save(`${directory}/state-${record.name}.json`, record),
      say(line) {
        const paid = forwarder.calls.filter(({ reused }) => !reused)
        say(`${line} (${paid.length} calls, ${paid.reduce((sum, { totalTokens }) => sum + (totalTokens ?? 0), 0)} tokens so far)`)
      },
    })
  } finally {
    const refusal = forwarder.refusal()
    if (refusal) {
      say(`ABORTED: the provider refused a call at ${refusal.at} (HTTP ${refusal.status})`)
      process.exitCode = PENDING
    }
    saveCalls(null)
    await forwarder.stop()
    await models.close()
  }
}

const repetitions = async () => (await readdir(out)).filter(name => /^r\d+$/.test(name)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
async function recordsOf(directory: string): Promise<StateRecord[]> {
  const files = (await readdir(`${out}/${directory}`)).filter(name => /^state-.*\.json$/.test(name)).sort()
  return Promise.all(files.map(file => load<StateRecord>(`${directory}/${file}`)))
}

async function replay() {
  const plan = await load<Plan>("plan.json")
  const modelsYaml = await Bun.file(MODELS_FILE).text()
  const { embedding, close } = createModels(parseModelConfig(modelsYaml), {})
  for (const { keyEnv } of Object.values((Bun.YAML.parse(modelsYaml) as { profiles: Record<string, { keyEnv?: string }> }).profiles)) if (keyEnv) delete process.env[keyEnv]
  const { inputs } = await loadGroup(plan)
  for (const directory of await repetitions()) {
    const records = await recordsOf(directory)
    const results: ReplayResult[] = []
    for (const record of records) {
      const origin = records.find(({ name }) => name === record.origin?.name) ?? null
      const result = await replayState(record, origin, inputs, settingsFor(plan.quietMs), modelsYaml, embedding.space).catch(error => ({ state: record.name, judgments: 0, beliefs: 0, fragments: 0, captures: 0, tickets: 0, wrong: [String(error)] }))
      results.push(result)
      say(`${directory} ${record.name}: ${result.judgments} judgments, ${result.fragments} fragments, ${result.wrong.length === 0 ? "identical" : result.wrong.join("; ")}`)
    }
    save(`${directory}/replay.json`, results)
  }
  await close()
}

async function score() {
  const plan = await load<Plan>("plan.json")
  const { inputs: { replies }, expectations } = await loadGroup(plan)
  const scored = []
  for (const directory of await repetitions()) {
    const records = await recordsOf(directory)
    const replays = await loadIfAny<ReplayResult[]>(`${directory}/replay.json`)
    const { startedAt } = await load<{ startedAt: string }>(`${directory}/started.json`)
    const forwarded = await loadIfAny<ForwardedCalls>(`${directory}/calls.json`)
    // Without the list of calls, the process ended without a chance to say so.
    const broken = forwarded === null ? "the process was killed" : (forwarded.stopped ?? null)
    const invalid = invalidIn(records, plan.branches, broken === null)
    const valid = records.filter(({ name }) => !invalid.has(name))
    const ofValid = replays && replays.filter(({ state }) => !invalid.has(state))
    // What an invalid state used was spent all the same.
    const judged = withoutInvalid(scoreRepetition(valid, expectations, replies, ofValid), invalid)
    const score = { ...judged, usage: usageOf(records), passed: judged.passed && broken === null }
    scored.push({ repetition: directory, startedAt, score, broken, invalid: Object.fromEntries(invalid), records, forwarded })
  }
  const { result, markdown, summary } = reportOf(plan, scored)
  save("result.json", result)
  save("summary.json", summary)
  await Bun.write(`${out}/report.md`, markdown)
  for (const { repetition, score } of scored) {
    const checks = [...score.group, ...score.states.flatMap(({ checks }) => checks)]
    say(`${repetition}: ${checks.length} checks, ${verdictOn(checks)}`)
  }
  process.exitCode = scored.length > 0 && scored.every(({ score }) => score.passed) ? 0 : 1
}

async function drop() {
  for (const directory of await repetitions()) for (const { databases } of await recordsOf(directory)) await dropState(databases.core)
  say("dropped")
}

const COMMANDS: Record<string, () => Promise<void>> = {
  check,
  prepare,
  run,
  replay,
  score,
  drop,
  async selftest() {
    const results = await selftest(say)
    for (const { name, expected, found, passed } of results) console.log(`${passed ? "ok  " : "FAIL"} ${name}: ${found.join(", ") || "no failed check"}${passed ? "" : `, expected ${expected.join(", ")}`}`)
    process.exitCode = results.every(({ passed }) => passed) ? 0 : 1
  },
}
if (!command || !COMMANDS[command]) throw new Error(`Use one of: ${Object.keys(COMMANDS).join(", ")}`)
await COMMANDS[command]()

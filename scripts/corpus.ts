// REAL PULL REQUESTS, REAL MODELS, SIMULATED ANSWERS. Runs real merged pull requests of a public repository through the
// whole path. Read evals/corpus/README.md first: it says how the inputs were chosen and what differs from GitHub.
//
//   bun scripts/corpus.ts select
//   bun scripts/corpus.ts intake --run <name> [--only <n>,<n>]       These pull requests in this order, then the document
//   bun scripts/corpus.ts investigate --run <name> --seeds <n> [--investigator-only]
//   bun scripts/corpus.ts answer --run <name> --answers <file>       Simulated people resolve published Tickets
//   bun scripts/corpus.ts report --run <name> --out <dir>
//   bun scripts/corpus.ts drop --run <name>
//
// `--clone` names the clone of the repository. Each run has a database of its own, `beliefloop_corpus_<name>`, which
// stays until `drop`, so the steps can be repeated. `intake` without `--only` takes the document and all of them.
// `intake`, `investigate` and `answer` are paid. They exit with 2, without a call, if the key of the profile is not set.
// `--seeds` bounds the cost: so many Seeds may start in one day, each once per role. What it holds back is reported.
import { createHash } from "node:crypto"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { type Application, compose, DEFAULT_SETTINGS, type Settings } from "../src/composition"
import { logToConsole } from "../src/shared/log"
import { createGitReader, git, readSquash, type SquashCommit, squashCommits } from "./git-reader"
import { configOf, createOwn, dropOwn, existsOwn } from "./own-database"
import { createRunReport } from "./run-report"

const PENDING = 2
const REPOSITORY = "langgenius/dify"
const SELECTION = new URL("../evals/corpus/selection.json", import.meta.url)
const RULE = {
  snapshot: "94a84cd49933da8e2ba31e0d8a79e4a2055e2fe4",
  since: "2026-10-27T00:00:00Z",
  files: [2, 25],
  lines: [20, 800],
  maxBytes: 80 * 1024,
  // Samples of evals/provider-dify.
  excluded: [44982, 48066, 48906, 48934, 48998, 49059],
  count: 15,
} as const
const BACKGROUND = { path: "openspec/architecture/external-services-and-contracts.md", commit: "fa34054254ecdc030656487b5f5e67b43feb18e8" } as const
const TYPE = /^(feat|fix|perf)(\([^)]*\))?!?: /
const IS_TEST = /(^|\/)(tests?|__tests__|e2e)\/|\.(test|spec|stories)\.|(^|\/)test_[^/]*$/
const UPLOAD_PATHS = [
  /^api\/services\/(file_service|file_upload_policy|remote_file_service|upload_file_delivery_service|plugin_file_upload_[a-z]+|human_input_file_upload_service)\.py$/,
  /^api\/services\/knowledge_fs\/uploads\//,
  /^api\/controllers\/files\//,
  /^api\/controllers\/(console|web|service_api|openapi)\/.*(file|upload)[^/]*\.py$/,
  /^api\/core\/(file|file_scan|app\/file_access)\//,
  /^api\/factories\/file_factory\//,
  /^api\/repositories\/file\//,
  /^web\/app\/components\/base\/(file|image)-uploader\//,
]

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    clone: { type: "string", default: "/home/user/langgenius/dify" },
    run: { type: "string" },
    out: { type: "string" },
    only: { type: "string" },
    seeds: { type: "string", default: "0" },
    "investigator-only": { type: "boolean", default: false },
    answers: { type: "string" },
  },
})
const { clone } = values

type Selected = SquashCommit & { files: number; lines: number; bytes: number; sha256: string }
type Selection = { repository: string; rule: typeof RULE; considered: { changesUploads: number; ofModerateSize: number }; pullRequests: Selected[] }

const within = (value: number, [least, most]: readonly [number, number]) => value >= least && value <= most

async function select() {
  const commits = await squashCommits(clone, { until: RULE.snapshot, since: RULE.since })
  const considered = { changesUploads: 0, ofModerateSize: 0 }
  const pullRequests: Selected[] = []
  for (const squashed of commits) {
    if (!TYPE.test(squashed.title) || (RULE.excluded as readonly number[]).includes(squashed.number)) continue
    const names = (await git(clone, ["diff", "--name-only", "-M", `${squashed.commit}^`, squashed.commit])).split("\n")
    if (!names.some(name => !IS_TEST.test(name) && UPLOAD_PATHS.some(path => path.test(name)))) continue
    considered.changesUploads += 1
    const { files, diff } = await readSquash(clone, squashed.commit)
    const lines = diff.split("\n").filter(line => /^[+-](?!\+\+ |-- )/.test(line)).length
    const bytes = Buffer.byteLength(diff)
    if (!within(files.length, RULE.files) || !within(lines, RULE.lines) || bytes > RULE.maxBytes) continue
    considered.ofModerateSize += 1
    if (pullRequests.length < RULE.count) pullRequests.push({ ...squashed, files: files.length, lines, bytes, sha256: createHash("sha256").update(diff).digest("hex") })
  }
  const selection: Selection = { repository: REPOSITORY, rule: RULE, considered, pullRequests }
  await Bun.write(SELECTION, `${JSON.stringify(selection, null, 2)}\n`)
  console.log(JSON.stringify({ considered, selected: pullRequests.map(({ number, title, files, lines, bytes }) => ({ number, title, files, lines, bytes })) }, null, 2))
}

const readSelection = async () => (await Bun.file(SELECTION).json()) as Selection
const databaseOf = () => {
  if (!values.run) throw new Error("--run <name> is required")
  return `beliefloop_corpus_${values.run}`
}

const DAY_MS = 24 * 60 * 60_000
// A question waits this long in real time. No clock is moved.
const QUIET_MS = 2 * 60_000
const seedLimit = Number(values.seeds)
const settings: Settings = {
  ...DEFAULT_SETTINGS,
  // Inferences get a third, so that they do not take the place of the pull requests.
  allowance: { periodMs: DAY_MS, seeds: seedLimit, internalSeeds: Math.floor(seedLimit / 3) },
  skepticDiscovery: !values["investigator-only"],
  candidates: { ...DEFAULT_SETTINGS.candidates, quietMs: QUIET_MS },
}

async function open(selected: Selection["pullRequests"]) {
  return compose(configOf(databaseOf()), { log: logToConsole, settings, github: createGitReader(clone, REPOSITORY, selected) })
}

// Runs one paid step and logs how long it took.
async function paid(step: string, run: (app: Application) => Promise<object>, selected: Selection["pullRequests"] = []) {
  const app = await open(selected)
  try {
    if (app.models.missingSecrets.length > 0) {
      console.log(`PENDING: no live call was made. Set ${app.models.missingSecrets.join(", ")}.`)
      process.exitCode = PENDING
      return
    }
    const started = Date.now()
    const result = await run(app)
    logToConsole("corpus_step_ended", { step, ...result, seconds: Math.round((Date.now() - started) / 1000) })
  } finally {
    await app.close()
  }
}

async function intake() {
  if (!(await existsOwn(databaseOf()))) await createOwn(databaseOf())
  const { pullRequests } = await readSelection()
  const admitDocument = async ({ sources }: Application) => {
    const content = await git(clone, ["show", `${BACKGROUND.commit}:${BACKGROUND.path}`])
    await sources.addDocument({ name: BACKGROUND.path, content, guidance: true })
  }
  const collect = async ({ sources }: Application) => {
    await sources.addRepository(REPOSITORY)
    await sources.backfill(REPOSITORY, { since: new Date(RULE.since) })
    return sources.drain()
  }
  if (!values.only) return paid("intake", async app => (await admitDocument(app), collect(app)), pullRequests)
  // One after the other, because the order of admission is the order of the investigation.
  const only = values.only.split(",").map(number => {
    const found = pullRequests.find(each => each.number === Number(number))
    if (!found) throw new Error(`${number} is not in the selection`)
    return found
  })
  for (const pullRequest of only) {
    await paid(`intake ${pullRequest.number}`, collect, [pullRequest])
    if (process.exitCode) return
  }
  await paid("intake document", async app => (await admitDocument(app), app.sources.drain()))
}

const investigate = () =>
  paid("investigate", async ({ investigations: { runtime } }) => {
    if (seedLimit < 1) throw new Error("--seeds <n> is required")
    for (;;) {
      const drained = await runtime.drain()
      if (drained.halted || drained.waitingCandidates === 0) return drained
      await Bun.sleep(QUIET_MS)
    }
  })

// SIMULATED. Each answer names the Ticket, says who speaks and what is concluded.
type Answer = { ticketId: string; comments: { personId: string; text: string }[]; resolver: string; conclusion: string }

const answer = () =>
  paid("answer", async ({ interaction }) => {
    if (!values.answers) throw new Error("--answers <file> is required")
    const answers = (await Bun.file(values.answers).json()) as Answer[]
    const statuses = []
    for (const { ticketId, comments, resolver, conclusion } of answers) {
      for (const comment of comments) await interaction.comment(ticketId, comment)
      const { status } = await interaction.resolve(ticketId, { personId: resolver, conclusion })
      statuses.push({ ticketId, status })
    }
    return { statuses, processed: await interaction.processResolutions() }
  })

async function intakeReport(app: Application) {
  const documents = (await app.sources.documents()).flatMap(({ versions }) => versions)
  const pullRequests = await app.sources.pullRequests(REPOSITORY)
  const deliveries = [
    ...documents.map(({ document, version, processing }) => ({ key: { document, version }, processing })),
    ...pullRequests.map(({ number, processing }) => ({ key: { repository: REPOSITORY, number }, processing })),
  ]
  return Promise.all(
    deliveries.map(async ({ key, processing: { state, attempts, failure } }) => {
      const admitted = await app.sources.cognitionOf(key)
      const beliefs = admitted?.beliefs.map(({ belief: { id, kind, subject, aspect, claim, scope, confidence, basis } }) => ({ id, kind, subject, aspect, claim, scope, confidence, lines: basis.source_refs.map(({ locator }) => locator ?? null) })) ?? []
      return { ...key, state, attempts, failure, beliefs }
    }),
  )
}

async function report() {
  if (!values.out) throw new Error("--out <dir> is required")
  const app = await open([])
  try {
    const run = createRunReport(app)
    const files = { intake: await intakeReport(app), seeds: await run.seeds(), candidates: await run.candidates(), tickets: await run.tickets(), usage: await run.usage() }
    await mkdir(values.out, { recursive: true })
    for (const [name, content] of Object.entries(files)) await Bun.write(join(values.out, `${name}.json`), `${JSON.stringify(content, null, 1)}\n`)
  } finally {
    await app.close()
  }
}

const COMMANDS: Record<string, () => Promise<void>> = { select, intake, investigate, answer, report, drop: () => dropOwn(databaseOf()) }
const command = COMMANDS[positionals[0] ?? ""]
if (!command) throw new Error(`Commands: ${Object.keys(COMMANDS).join(", ")}`)
await command()
process.exit()

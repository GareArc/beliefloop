// REAL MODEL. Admits pinned excerpts of public langgenius/dify pull requests through the Pull Request Provider on a
// database of its own, and prints every admitted Belief with the exact bytes its locators cite and the usage of each run
// by profile and model. See evals/provider-dify/README.md. It judges nothing: a person compares the claims with the
// bytes. Exits with 2, without a call, if the key of the profile is not set. Each delivery is capped at the Provider
// budget of 4 model calls, so the 3 samples of a set make at most 12.
//
//   bun run eval:provider-dify [--set complete] [--dump <dir>] [sample-id ...]
//
// The default set is the historical baseline of excerpts. `--set complete` admits whole pull request diffs, after it
// checks that the files each diff holds are exactly the pull request's changed-file inventory. `--dump` writes each
// sample's trace events, with the model's raw answers, to a folder that must stay out of git.
import { parseArgs } from "node:util"
import { type AdmissionResult, AdmissionStatus, ReadStatus } from "../contracts"
import { compose } from "../src/composition"
import { createEmptyDatabase, memoryUrlOf } from "../tests/integration/support"
import { wireIngestion } from "./ingestion"

const PENDING = 2
const { values: flags, positionals: only } = parseArgs({
  args: process.argv.slice(2),
  options: { set: { type: "string" }, dump: { type: "string" } },
  allowPositionals: true,
})
const complete = flags.set === "complete"
const folder = new URL(complete ? "../evals/provider-dify/complete/" : "../evals/provider-dify/", import.meta.url)

type Sample = {
  id: string
  repository: string
  number: number
  head: string
  coverage: string
  diff: string
  inventory?: { status: string; path: string }[]
  excluded?: { path: string; reason: string }[]
}

// The files that a unified diff holds, by their new path.
const filesOf = (diff: string) => diff.split("\n").flatMap(line => (line.startsWith("diff --git ") ? [line.split(" b/").slice(1).join(" b/")] : []))

// A complete sample must hold every changed file except the ones it names as excluded, and no other.
function coverageProblem(sample: Sample, diff: string): string | null {
  if (!sample.inventory) return null
  const excluded = new Set((sample.excluded ?? []).map(({ path }) => path))
  const expected = sample.inventory.map(({ path }) => path).filter(path => !excluded.has(path)).sort()
  const held = filesOf(diff).sort()
  if (JSON.stringify(expected) !== JSON.stringify(held)) return `the diff holds ${held.length} files, the inventory needs ${expected.length}`
  if (diff.includes("\nBinary files ") || diff.includes("GIT binary patch")) return "the diff holds binary content"
  return null
}

const database = await createEmptyDatabase()
const app = await compose({ databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 }, { log: () => {} })
try {
  if (app.models.missingSecrets.length > 0) {
    console.log(`PENDING: no live call was made. Set ${app.models.missingSecrets.join(", ")} and run this command again.`)
    process.exitCode = PENDING
  } else {
    process.exitCode = await evaluate(only)
  }
} finally {
  await app.close()
  await database.drop()
}

async function evaluate(only: string[]): Promise<number> {
  const { ingestion, usageOf, callsOf, groundingOf, eventsOf } = wireIngestion(app, () => {})
  const { samples } = (await Bun.file(new URL("samples.json", folder)).json()) as { samples: Sample[] }
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
  const cases: { status: string }[] = []
  for (const sample of samples.filter(({ id }) => only.length === 0 || only.includes(id))) {
    const diff = await Bun.file(new URL(sample.diff, folder)).text()
    const problem = coverageProblem(sample, diff)
    if (problem) throw new Error(`${sample.id} is not the complete pull request: ${problem}`)
    const signal = { repository: sample.repository, number: sample.number, headRevision: sample.head, coverage: sample.coverage, diff }
    const taskId = await ingestion.pullRequest.taskIdOf(signal)
    const started = performance.now()
    const result: AdmissionResult = await ingestion.pullRequest.deliver(signal)
    const latencyMs = Math.round(performance.now() - started)
    const beliefs =
      result.status === AdmissionStatus.Admitted
        ? await Promise.all(
            result.commit.changes.map(async ({ after }) => {
              const read = await app.core.get(after)
              if (read.status !== ReadStatus.Ok) throw new Error(`${after.belief_id} cannot be read`)
              const { subject, aspect, claim, scope, kind, state, confidence, basis } = read.value.belief
              const evidence = await Promise.all(
                basis.source_refs.map(async ref => {
                  const cited = await app.core.readSource(ref)
                  return { locator: ref.locator ?? "whole", cited: cited.status === ReadStatus.Ok ? decode(cited.value.bytes) : null }
                }),
              )
              return { subject, aspect, claim, scope, kind, state, confidence, reason: basis.reason, evidence }
            }),
          )
        : []
    // The stored Source holds the whole diff, whatever was omitted from its Beliefs.
    const source = result.status === AdmissionStatus.Admitted ? await app.core.readSource(result.sources[0]!) : null
    const sourcePreserved = source?.status === ReadStatus.Ok ? decode(source.value.bytes) === diff : null
    const { commit: _, ...status } = result as AdmissionResult & { commit?: unknown }
    cases.push({ ...status })
    const input = { files: filesOf(diff).length, lines: diff.split("\n").length - 1, bytes: Buffer.byteLength(diff) }
    const report = { sample: sample.id, taskId, input, latencyMs, ...status, sourcePreserved, grounding: await groundingOf(taskId), beliefs, calls: await callsOf(taskId), usage: await usageOf(taskId) }
    console.log(JSON.stringify(report, null, 2))
    if (flags.dump) await Bun.write(`${flags.dump}/${sample.id}-events.json`, JSON.stringify(await eventsOf(taskId), null, 2))
  }
  return cases.every(({ status }) => status !== AdmissionStatus.Failed) ? 0 : 1
}

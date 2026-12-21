// REAL MODEL. Admits pinned excerpts of public langgenius/dify pull requests through the Pull Request Provider on a
// database of its own, and prints every admitted Belief with the exact bytes its locators cite and the usage of each run
// by profile and model. See evals/provider-dify/README.md. It judges nothing: a person compares the claims with the
// bytes. Exits with 2, without a call, if the key of the profile is not set. Each delivery is capped at the Provider
// budget of 4 model calls, so the 3 samples make at most 12.
//
//   bun run eval:provider-dify [sample-id ...]
import { type AdmissionResult, AdmissionStatus, ReadStatus } from "../contracts"
import { compose } from "../src/composition"
import { createEmptyDatabase } from "../tests/integration/support"
import { wireIngestion } from "./ingestion"

const PENDING = 2
const folder = new URL("../evals/provider-dify/", import.meta.url)

type Sample = { id: string; repository: string; number: number; head: string; coverage: string; diff: string }

const database = await createEmptyDatabase()
const app = await compose({ databaseUrl: database.url, host: "127.0.0.1", port: 0 }, { log: () => {} })
try {
  if (app.models.missingSecrets.length > 0) {
    console.log(`PENDING: no live call was made. Set ${app.models.missingSecrets.join(", ")} and run this command again.`)
    process.exitCode = PENDING
  } else {
    process.exitCode = await evaluate(process.argv.slice(2))
  }
} finally {
  await app.close()
  await database.drop()
}

async function evaluate(only: string[]): Promise<number> {
  const { ingestion, usageOf, callsOf } = wireIngestion(app, () => {})
  const { samples } = (await Bun.file(new URL("samples.json", folder)).json()) as { samples: Sample[] }
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
  const cases: { status: string }[] = []
  for (const sample of samples.filter(({ id }) => only.length === 0 || only.includes(id))) {
    const signal = {
      repository: sample.repository,
      number: sample.number,
      headRevision: sample.head,
      coverage: sample.coverage,
      diff: await Bun.file(new URL(sample.diff, folder)).text(),
    }
    const taskId = await ingestion.pullRequest.taskIdOf(signal)
    const result: AdmissionResult = await ingestion.pullRequest.deliver(signal)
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
    const { commit: _, ...status } = result as AdmissionResult & { commit?: unknown }
    cases.push({ ...status })
    console.log(JSON.stringify({ sample: sample.id, taskId, ...status, beliefs, calls: await callsOf(taskId), usage: await usageOf(taskId) }, null, 2))
  }
  return cases.every(({ status }) => status !== AdmissionStatus.Failed) ? 0 : 1
}

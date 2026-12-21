// REAL MODEL. Admits the sanitized publishing-defaults inputs through the Providers on a database of its own and prints
// every admitted Belief with the exact bytes that its locators cite. See evals/ingestion/README.md. It judges nothing:
// a person compares the claims with the bytes. Exits with 2, without a call, if the key of the profile is not set.
import {
  ActorKind,
  type AdmissionResult,
  AdmissionStatus,
  type BeliefRef,
  type HumanSignal,
  type Id,
  ReadStatus,
} from "../contracts"
import { checkFixture, loadHumanFixtures, signalOf } from "../evals/ingestion/fixtures"
import { loadInputs } from "../evals/scenario"
import { compose } from "../src/composition"
import { createEmptyDatabase, memoryUrlOf } from "../tests/integration/support"
import { humanCapture } from "../src/modules/ingestion"
import { wireIngestion } from "./ingestion"

const PENDING = 2
const AUTHOR = { kind: ActorKind.Human, id: "product-owner" }

const database = await createEmptyDatabase()
const log = () => {}
const app = await compose({ databaseUrl: database.url, memoryDatabaseUrl: memoryUrlOf(database.url), host: "127.0.0.1", port: 0 }, { log })
try {
  if (app.models.missingSecrets.length > 0) {
    console.log(`PENDING: no live call was made. Set ${app.models.missingSecrets.join(", ")} and run this command again.`)
    process.exitCode = PENDING
  } else {
    process.exitCode = await evaluate()
  }
} finally {
  await app.close()
  await database.drop()
}

async function evaluate(): Promise<number> {
  const { ingestion, usageOf, callsOf } = wireIngestion(app, log)
  const { captures, replies } = await loadInputs("publishing-defaults")
  const fixtures = await loadHumanFixtures()
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
  const cases: object[] = []
  const expectations: object[] = []
  const operations: Id[] = []

  async function report(name: string, provider: string, taskId: Id, result: AdmissionResult) {
    operations.push(taskId)
    const beliefs =
      result.status === AdmissionStatus.Admitted
        ? await Promise.all(
            result.commit.changes.map(async ({ after }) => {
              const read = await app.core.get(after)
              if (read.status !== ReadStatus.Ok) throw new Error(`${after.belief_id} cannot be read`)
              const { id, revision, recorded_at, basis, ...belief } = read.value.belief
              const evidence = await Promise.all(
                basis.source_refs.map(async ref => {
                  const cited = await app.core.readSource(ref)
                  return { locator: ref.locator ?? "whole", cited: cited.status === ReadStatus.Ok ? decode(cited.value.bytes) : null }
                }),
              )
              return { ref: `${id}@${revision}`, ...belief, reason: basis.reason, evidence }
            }),
          )
        : []
    const { commit: _, ...status } = result as AdmissionResult & { commit?: unknown }
    cases.push({ case: name, provider, taskId, ...status, beliefs, calls: await callsOf(taskId), usage: await usageOf(taskId) })
    return result
  }

  let enterpriseObservation: BeliefRef | undefined
  for (const { source, bytes } of captures) {
    const content = decode(bytes)
    if (source.media_type === "text/x-diff") {
      const [repository, number] = source.origin.location.split("/pull/")
      const signal = {
        repository: repository!,
        number: Number(number),
        headRevision: source.origin.version!,
        coverage: source.coverage,
        diff: content,
      }
      const taskId = await ingestion.pullRequest.taskIdOf(signal)
      await report(`${source.id} (synthetic pull request)`, "pull request", taskId, await ingestion.pullRequest.deliver(signal))
      continue
    }
    const signal = {
      location: source.origin.location,
      version: source.origin.version,
      mediaType: source.media_type,
      coverage: source.coverage,
      content,
    }
    const taskId = await ingestion.text.taskIdOf(signal)
    const result = await report(source.id, "text", taskId, await ingestion.text.deliver(signal))
    // The reply below answers about the line that the partial capture S-02 shows. In the product an Investigator picks
    // the target of a Review. Here the evaluator picks the admitted Belief that cites that line, if there is one.
    if (source.id === "S-02" && result.status === AdmissionStatus.Admitted) {
      enterpriseObservation = await findCiting(result.commit.changes.map(({ after }) => after), "L5")
    }
  }

  // The two replies of publishing-defaults are standalone statements: a Teach of one turn. The fixtures show the
  // Final Resolution of a Review and a conversation.
  const teaches: [string, string, BeliefRef | undefined][] = [
    ["both-editions", replies["both-editions"]!, enterpriseObservation],
    ["enterprise-restricted", replies["enterprise-restricted"]!, undefined],
  ]
  for (const [name, content, target] of teaches) {
    const signal: HumanSignal = {
      submissionId: `eval-${name}`,
      author: AUTHOR,
      turns: [{ speaker: AUTHOR, text: content }],
      ...(target && { target }),
    }
    const taskId = await ingestion.human.taskIdOf(signal)
    await report(`reply ${name}${target ? ` about ${target.belief_id}@${target.revision}` : ""}`, "human", taskId, await ingestion.human.deliver(signal))
  }
  for (const [name, fixture] of Object.entries(fixtures).filter(([name]) => !name.startsWith("_"))) {
    // An Answer names its Review and that Review's exact target. Here the evaluator picks the S-02 Belief as the target.
    if (fixture.reviewId && !enterpriseObservation) {
      cases.push({ case: `fixture ${name}`, provider: "human", status: "skipped: no S-02 Belief to target" })
      continue
    }
    const signal = signalOf(fixture, `eval-fixture-${name}`, enterpriseObservation)
    const taskId = await ingestion.human.taskIdOf(signal)
    const result = await report(`fixture ${name}`, "human", taskId, await ingestion.human.deliver(signal))
    const refs = result.status === AdmissionStatus.Admitted ? result.commit.changes.map(({ after }) => after) : []
    const beliefs = await Promise.all(
      refs.map(async ref => {
        const read = await app.core.get(ref)
        if (read.status !== ReadStatus.Ok) throw new Error(`${ref.belief_id} cannot be read`)
        return read.value.belief
      }),
    )
    // A regression check, not a judgment of meaning: status, count and which turns each Belief cites.
    const problems = checkFixture(fixture, result.status, beliefs, humanCapture(signal).contribution.start)
    expectations.push({ fixture: name, expected: fixture.expect, ok: problems.length === 0, problems })
  }

  const lines = (await Promise.all(operations.map(usageOf))).flat()
  console.log(JSON.stringify({ cases, expectations, totals: summarize(lines) }, null, 2))
  return cases.every(entry => (entry as { status: string }).status !== AdmissionStatus.Failed) ? 0 : 1
}

async function findCiting(refs: BeliefRef[], locator: string): Promise<BeliefRef | undefined> {
  for (const ref of refs) {
    const read = await app.core.get(ref)
    if (read.status === ReadStatus.Ok && read.value.belief.basis.source_refs.some(cited => cited.locator === locator)) return ref
  }
  return undefined
}

type Line = Awaited<ReturnType<ReturnType<typeof wireIngestion>["usageOf"]>>[number]

function summarize(lines: Line[]) {
  const byKey = Map.groupBy(lines, line => `${line.model} ${line.purpose}`)
  return [...byKey].map(([key, group]) => ({
    key,
    calls: group.reduce((sum, line) => sum + line.calls, 0),
    failed: group.reduce((sum, line) => sum + line.failed, 0),
    inputTokens: group.reduce((sum, line) => sum + line.tokens.inputTokens.known, 0),
    outputTokens: group.reduce((sum, line) => sum + line.tokens.outputTokens.known, 0),
    reasoningTokens: group.reduce((sum, line) => sum + line.tokens.reasoningTokens.known, 0),
    totalTokens: group.reduce((sum, line) => sum + line.tokens.totalTokens.known, 0),
    unknownTotalCalls: group.reduce((sum, line) => sum + line.tokens.totalTokens.unknownCalls, 0),
  }))
}

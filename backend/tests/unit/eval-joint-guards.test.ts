// The guards that keep what Gate 3 reserves out of the joint evaluation. Synthetic corpora only: the real reserved
// captures are neither read nor replayed here.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { DEFAULT_SEED, FULL_REPLAY_OPTION, FULL_REPLAY_WARNING, refuseReserved, RESERVED_CAPTURES, selectReplay } from "../../scripts/joint-corpus"

const ROOT = new URL("../../", import.meta.url).pathname
const corpusOf = (...fixtures: string[]) => ({
  captures: fixtures.map(fixture => ({ fixture })),
  heads: fixtures.map(fixture => ({ ref: `B-${fixture}@1`, fixture, claim: `SYNTHETIC claim of ${fixture}` })),
})
const SYNTHETIC = corpusOf("S-03", "S-05", "S-04", "human")

let directory: string
beforeAll(async () => (directory = await mkdtemp(`${tmpdir()}/joint-guards-`)))
afterAll(() => rm(directory, { recursive: true }))

const write = (name: string, value: unknown) => Bun.write(`${directory}/${name}`, JSON.stringify(value))
// Nobody calls this. It tells `bun test --changed` what the process below depends on.
export const spawned = () => [import("../../scripts/eval-joint"), import("../../scripts/score-joint")]
async function run(script: string, ...args: string[]) {
  const child = Bun.spawn([process.execPath, `scripts/${script}.ts`, ...args], { cwd: ROOT, stdout: "pipe", stderr: "pipe", env: { ...process.env, DATABASE_URL: "", TEST_DATABASE_URL: "postgres://nobody@127.0.0.1:1/none" } })
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
  return { code: await child.exited, stdout, stderr }
}

test("a replay leaves out the reserved captures and seeds from another one, without being asked", () => {
  expect(RESERVED_CAPTURES).not.toContain(DEFAULT_SEED)
  expect(selectReplay(SYNTHETIC, {})).toEqual({ seed: DEFAULT_SEED, without: ["S-04", "human"] })
  expect(selectReplay(SYNTHETIC, { without: ["S-03", "human"] })).toEqual({ seed: DEFAULT_SEED, without: ["S-03", "human", "S-04"] })
  // A corpus that never held them needs no exception.
  expect(selectReplay(corpusOf("S-03", "S-05"), {})).toEqual({ seed: DEFAULT_SEED, without: [] })
  expect(() => selectReplay(SYNTHETIC, { without: ["S-99"] })).toThrow("The corpus has no S-99")
})

test("a reserved seed and a remaining reserved capture are refused, unless the caller names the full replay", () => {
  expect(() => selectReplay(SYNTHETIC, { seed: "S-04" })).toThrow("reserved for Gate 3")
  expect(() => refuseReserved(corpusOf("S-05", "human"), "S-05", false)).toThrow("human is reserved for Gate 3")
  expect(() => refuseReserved(corpusOf("S-03", "S-05"), "S-05", false)).not.toThrow()
  expect(selectReplay(SYNTHETIC, { seed: "S-04", isFull: true })).toEqual({ seed: "S-04", without: [] })
  expect(FULL_REPLAY_OPTION).toContain("gate3-reserved")
  expect(FULL_REPLAY_WARNING).toContain("WARNING")
})

test("the command refuses a reserved seed, and every later step refuses a directory of an earlier full replay", async () => {
  await write("corpus.json", SYNTHETIC)
  const seeded = await run("eval-joint", "replay", "--corpus", `${directory}/corpus.json`, "--seed", "S-04", "--out", directory)
  expect(seeded.code).not.toBe(0)
  expect(seeded.stderr).toContain("reserved for Gate 3")
  await write("run.json", { databaseUrl: "postgres://nobody@127.0.0.1:1/none", corpus: `${directory}/corpus.json`, seed: "S-04", without: [], refs: {} })
  await write("queries.json", { calls: [] })
  for (const args of [["eval-joint", "query"], ["eval-joint", "clusters"], ["eval-joint", "combinations"], ["eval-joint", "rebuild"], ["score-joint"]] as const) {
    const [script, ...steps] = args
    const { code, stdout, stderr } = await run(script, ...steps, "--out", directory)
    expect(code).not.toBe(0)
    expect(stderr).toContain("reserved for Gate 3")
    expect(stdout).toBe("")
  }
}, 60_000)

test("the scorer takes the labels of the seeds that the run used, and the full replay warns before it does anything", async () => {
  await write("corpus.json", SYNTHETIC)
  await write("queries.json", { calls: [] })
  const labels = { topic: "SYNTHETIC", direct: [], useful: [], scoped: ["B-human@1"], misleading: [] }
  await write("relevance-S-05.json", { seeds: { "B-S-05@1": labels } })
  await write("run.json", { corpus: `${directory}/corpus.json`, seed: "S-05", without: ["S-04", "human"] })
  // The only label is about a capture that was left out, so nothing is left to measure.
  const reduced = await run("score-joint", "--out", directory)
  expect(reduced.stdout).toContain("Seeds: 0. Labelled relevant references: 0")
  expect(reduced.stderr).not.toContain("WARNING")

  await write("run.json", { corpus: `${directory}/corpus.json`, seed: "S-04", without: [] })
  await write("relevance-S-04.json", { seeds: { "B-S-04@1": { ...labels, scoped: [] } } })
  const full = await run("score-joint", "--out", directory, `--${FULL_REPLAY_OPTION}`)
  expect(full.stderr).toContain("WARNING")
  expect(full.stderr).not.toContain("Refused")
}, 60_000)

test("search tools skip the reserved directories, while git still holds them", async () => {
  for (const directory of ["evals/publishing-defaults", "evals/joint/corpora"]) {
    expect((await Bun.file(`${ROOT}${directory}/.ignore`).text()).trimEnd().split("\n").at(-1)).toBe("*")
    const tracked = await Bun.$`git ls-files ${directory}`.cwd(ROOT).quiet().text()
    expect(tracked.split("\n").length).toBeGreaterThan(2)
  }
})

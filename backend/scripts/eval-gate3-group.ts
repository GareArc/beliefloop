// The groups that the Gate 3 runner can use, and what a run on each of them may be called. A group from outside the
// repository is locked by one hash over every file of its folder.
import { createHash } from "node:crypto"
import { readdir, readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { isAbsolute, join, relative, resolve } from "node:path"
import type { Expectations } from "../evals/expectations"
import type { ScenarioInputs } from "../evals/scenario"

// `locked` stands in the plans of the first runs only.
export type GroupName = "development" | "regression" | "external" | "locked"
export type Group = { group: GroupName; folder?: string; hash?: string }

const EVALS = fileURLToPath(new URL("../evals", import.meta.url))
const ROOT = resolve(EVALS, "..")
const INSIDE = { development: "gate3/development", regression: "publishing-defaults", locked: "publishing-defaults" }

// What stands at the top of a plan and a report, so that nobody has to know the history of a group.
export const EVIDENCE: Record<GroupName, string> = {
  development: "DEVELOPMENT material. This is no evidence for Gate 3.",
  regression: "REGRESSION ONLY. The team knows these inputs and changed the product after their results. This run is no acceptance evidence for Gate 3, whatever it shows.",
  external: "An independent group from outside the repository, locked by its hash before the run.",
  locked: "The first locked group, before the product was changed because of its results.",
}

// The loaders resolve a name against evals/, so a folder anywhere is a relative path from there.
export function scenarioOf({ group, folder }: Group): string {
  if (group !== "external") return INSIDE[group]
  if (!folder || !isAbsolute(folder)) throw new Error("An external group needs the absolute path of its folder")
  if (!relative(ROOT, folder).startsWith("..")) throw new Error("An external group has to be outside the repository")
  return relative(EVALS, folder)
}

// The same as: cd <folder> && find . -type f | LC_ALL=C sort | xargs sha256sum | sha256sum
export async function hashOfFolder(folder: string): Promise<string> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true })
  const other = entries.filter(entry => !entry.isFile() && !entry.isDirectory())
  if (other.length > 0) throw new Error(`${other.length} entries of the folder are neither a file nor a directory`)
  const files = entries.filter(entry => entry.isFile()).map(({ parentPath, name }) => `./${relative(folder, join(parentPath, name))}`)
  files.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
  const total = createHash("sha256")
  for (const file of files) total.update(`${createHash("sha256").update(await readFile(join(folder, file))).digest("hex")}  ${file}\n`)
  return total.digest("hex")
}

export async function requireUnchanged({ group, folder, hash }: Group): Promise<void> {
  if (group !== "external") return
  if (!hash) throw new Error("An external group needs --hash, the hash that was fixed before the run")
  const found = await hashOfFolder(folder!)
  if (found !== hash) throw new Error(`The folder is not what was locked: its hash is ${found}`)
}

const CASE_ID = /^[a-z0-9]([a-z0-9-]{0,23}[a-z0-9])?$/

// What the schemas do not check and the runner relies on. Names only files, IDs and rules, never a text.
export function problemsOf({ captures, replies }: ScenarioInputs, { counterfactual, cases }: Expectations): string[] {
  const { worlds, ...world } = counterfactual
  const states = [
    ...Object.entries(worlds).map(([name, { reply }]) => ({ name, known: world.known, incoming: world.incoming, reply, must_cite: [] as string[] })),
    ...cases.map(({ id, known, incoming, reply, must_cite }) => ({ name: `case-${id}`, known, incoming, reply, must_cite })),
  ]
  const ids = captures.map(({ source }) => source.id)
  const twice = (values: string[]) => [...new Set(values.filter((value, index) => values.indexOf(value) !== index))]
  const texts = captures.map(({ source, bytes }) => ({ source, text: new TextDecoder().decode(bytes) }))
  // Everything of a capture that a model reads.
  const shown = texts.map(({ source: { origin, coverage }, text }) => [origin.location, origin.version ?? "", coverage, text].join("\n"))
  const says = (words: string) => [...shown, ...Object.values(replies)].filter(text => text.includes(words)).length > 0
  return [
    ...twice(ids).map(id => `two captures are called ${id}`),
    ...twice(states.map(({ name }) => name.replaceAll("-", "_"))).map(name => `two states are called ${name}`),
    ...cases.filter(({ id }) => !CASE_ID.test(id)).map(({ id }) => `the case ${id} needs an ID of at most 25 lowercase letters, digits and hyphens`),
    ...states.flatMap(({ name, known, incoming, reply, must_cite }) => [
      ...(known.length === 0 ? [`${name} has no known capture`] : []),
      ...twice([...known, incoming]).map(id => `${name} admits ${id} twice`),
      ...[...known, incoming, ...must_cite].filter(id => !ids.includes(id)).map(id => `${name} names ${id}, which is no capture`),
      ...must_cite.filter(id => ids.includes(id) && ![...known, incoming].includes(id)).map(id => `${name} has to cite ${id} and never admits it`),
      ...(reply !== null && replies[reply] === undefined ? [`${name} names ${reply}, which is no reply`] : []),
    ]),
    ...texts.flatMap(({ source, text }) => [
      ...(text.includes("\uFFFD") ? [`${source.id} is not UTF-8 text`] : []),
      ...(!source.origin.version ? [`${source.id} has no version`] : []),
      ...(source.media_type === "text/x-diff" && !/^[^/\s]+\/[^/\s]+\/pull\/[1-9]\d*$/.test(source.origin.location) ? [`${source.id} is a diff and its location is not <owner>/<repo>/pull/<number>`] : []),
    ]),
    // The leak check looks for these in everything that a model was asked.
    ...[...Object.keys(replies), ...cases.map(({ id }) => `case-${id}`)].filter(says).map(name => `the name ${name} stands in a text that a model reads`),
    ...Object.entries(replies).flatMap(([name, text]) => [
      ...(text.trim() !== text || text.includes("\n") ? [`the reply ${name} is not one line of text`] : []),
      ...(shown.some(capture => capture.includes(text)) ? [`the reply ${name} stands in a capture`] : []),
      ...Object.entries(replies).filter(([other, words]) => other !== name && words.includes(text)).map(([other]) => `the reply ${name} stands in the reply ${other}`),
    ]),
  ]
}

import { expect, test } from "bun:test"
import { Glob } from "bun"
import { MEMORY_CAPABILITIES } from "../../src/modules/memory"

const FOLDER = new URL("../../src/modules/investigation/", import.meta.url).pathname

// The Harness must work with whatever a run offers. A name, a schema field or a private diagnostic of one projection in
// its source would tie it to that projection. See "Generic methodology, runtime capabilities" in docs/architecture.md.
const PRIVATE = [
  /native_context/,
  /memory\.\w+/,
  /\b(semantic|lexical|cosine|trigram|pg_trgm|embedding|vector|cluster|neighbou?r|hybrid|fusion)/i,
  /projection\s*===/,
]

const sources = await Promise.all(
  [...new Glob("**/*.ts").scanSync(FOLDER)].map(async file => ({ file, text: await Bun.file(FOLDER + file).text() })),
)

test("the Investigator names no optional capability, retrieval channel or private field of a projection", () => {
  expect(sources.length).toBeGreaterThan(5)
  const own = MEMORY_CAPABILITIES.map(name => new RegExp(name.replaceAll(/[^A-Za-z0-9]/g, "."), "i"))
  const found = sources.flatMap(({ file, text }) => [...PRIVATE, ...own].filter(pattern => pattern.test(text)).map(pattern => `${file}: ${pattern}`))
  expect(found).toEqual([])
})

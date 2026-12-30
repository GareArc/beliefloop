import { expect, test } from "bun:test"
import { Glob } from "bun"
import { dirname, join, normalize } from "node:path"

// The imports inside the backend and the contracts. web/tests/boundaries.test.ts looks after the frontend, and
// scripts/check_boundaries.py after what one project may know of another.
const ROOT = new URL("../..", import.meta.url).pathname
const REPOSITORY = new URL("../../..", import.meta.url).pathname
const IMPORT = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["']([^"']+)["']/g
// What the cognitive loops consist of. The assistant, notifications, audit, personal state and every view may read from
// these modules and their records. None of these may know that such a thing exists, so each of those can be removed.
const COGNITIVE = "cognitive-core|dream|ingestion|interaction|investigation|memory|sources|topics|trace"
const COGNITIVE_ENTRY = new RegExp(`^src/modules/(${COGNITIVE})(/index)?$`)
// With the helpers that these stores share. A new file in these folders has to be named here or in PRODUCT_STORE.
const COGNITIVE_STORE =
  "(src/infrastructure/postgres/(canonical-stores|(candidate|dispatch|intake|interaction|projection|topic|trace)-store|connection-slots|database|errors|intake-conditions|memory-database|ranked-search|transaction)|db/(columns|core/schema/(cognition|dispatch|failures|intake|interaction|scheduling|topics|trace)|memory/schema/projection))"
// The pause of paid calls is here because an Admin sets it together with its audit record. The loops only ask its port.
const PRODUCT_STORE =
  "(src/infrastructure/postgres/((analytics|ingestion-progress|model-call|operational)-records|record-search|paid-call-gate|sign-in-history|(assistant|audit|group|member|notification|personal|session|settings|setup|sign-in)-store)|db/core/schema/(assistant|audit|members|notifications|personal|settings|workspace))"
const MODULE_ENTRY = /^src\/modules\/[\w-]+(\/index)?$/
// A file of the folder itself, or the entry of a capability that has a folder of its own.
const SERVICE_ENTRY = /^src\/application\/[\w-]+(\/index)?$/
const MODEL_VENDORS = /^src\/infrastructure\/models\/providers\//
const ADAPTER_PATHS = [/^contracts(\/http)?$/, /^(src\/(shared|infrastructure|runtime)|db)\//, MODULE_ENTRY]

// `types` can only be imported as types: the shape that an adapter has to answer in, and no code.
type Zone = { files: RegExp; paths: (RegExp | "own folder")[]; types?: RegExp; packages: RegExp }

// The first zone that matches a file applies. Files outside every zone are unrestricted: the command line and tests.
const ZONES: Zone[] = [
  { files: /^contracts\/(?!http\/)/, paths: [/^contracts\/(?!http(\/|$))/], packages: /^zod$/ },
  { files: /^contracts\//, paths: [/^contracts\//], packages: /^zod$/ },
  { files: new RegExp(`^src/modules/(${COGNITIVE})/`), paths: [/^contracts$/, /^src\/shared\//, COGNITIVE_ENTRY, "own folder"], packages: /^zod$/ },
  {
    files: /^src\/modules\//,
    paths: [/^contracts$/, /^src\/shared\//, MODULE_ENTRY, "own folder"],
    packages: /^zod$/,
  },
  { files: /^src\/shared\//, paths: [/^contracts$/, /^src\/shared\//], packages: /^zod$/ },
  // The delivery layer knows HTTP and no module. The services behind it know the ports of modules and no HTTP library.
  { files: /^src\/http\//, paths: [/^contracts(\/http(\/examples)?)?$/, /^src\/(shared|http)\//], packages: /^(zod|hono(\/[\w/]+)?)$/ },
  { files: /^src\/application\//, paths: [/^contracts(\/http)?$/, /^src\/shared\//, SERVICE_ENTRY, MODULE_ENTRY, "own folder"], packages: /^zod$/ },
  { files: /^src\/runtime\//, paths: [/^contracts$/, /^src\/(shared|runtime)\//, COGNITIVE_ENTRY], packages: /^zod$/ },
  {
    files: new RegExp(`^${COGNITIVE_STORE}\\.ts$`),
    paths: [/^contracts$/, /^src\/(shared|runtime)\//, COGNITIVE_ENTRY, new RegExp(`^${COGNITIVE_STORE}$`)],
    packages: /^(bun|drizzle-orm(\/.+)?)$/,
  },
  // What is particular about a vendor of models. It knows the definitions of the platform and nothing of the gateway, the
  // settings or a role, so that a vendor can be added or removed alone.
  { files: MODEL_VENDORS, paths: [/^contracts$/, /^src\/modules\/models$/, MODEL_VENDORS], packages: /^(zod|ai|@ai-sdk\/.+)$/ },
  // An adapter answers the ports that modules, Runtime and services declare. It decides nothing that they decide.
  { files: /^src\/infrastructure\/models\//, paths: ADAPTER_PATHS, packages: /^(?!@ai-sdk\/)/ },
  { files: /^(src\/infrastructure|db)\//, paths: ADAPTER_PATHS, types: SERVICE_ENTRY, packages: /^(?!ai$|@ai-sdk\/)/ },
  // The only place that knows everything, and it knows it by its entries.
  {
    files: /^src\/composition(\.ts|\/)/,
    paths: [/^contracts(\/http)?$/, /^openapi\/openapi\.json$/, /^src\/(shared|infrastructure|runtime|http|composition)\//, SERVICE_ENTRY, MODULE_ENTRY],
    packages: /^(node:url|hono)$/,
  },
  { files: /^tests\/(doubles|conformance)\//, paths: [/^contracts$/, /^tests\//], packages: /^(bun:test|node:crypto)$/ },
  { files: /^evals\//, paths: [/^contracts$/], packages: /^(zod|node:(crypto|fs\/promises))$/ },
]

// A shared package counts as its folder at the root of the repository, and a relative path out of the backend as itself.
function targetOf(file: string, specifier: string): string | null {
  const shared = /^@beliefloop\/(contracts|api)(\/.+)?$/.exec(specifier)
  if (shared) return `${shared[1] === "api" ? "openapi" : "contracts"}${shared[2] ?? ""}`
  return specifier.startsWith(".") ? normalize(join(dirname(file), specifier)) : null
}

function violations(file: string, text: string): string[] {
  const zone = ZONES.find(candidate => candidate.files.test(file))
  // A file that stands directly in src/application has no folder of its own.
  const [root, area, ...rest] = file.split("/")
  const ownFolder = rest.length > 1 ? `${root}/${area}/${rest[0]}/` : null
  return [...text.matchAll(IMPORT)].flatMap(({ index, 1: specifier = "" }) => {
    const target = targetOf(file, specifier)
    if (target === "evals/expectations") return file.endsWith(".test.ts") ? [] : [specifier]
    if (!zone) return []
    if (!target) return zone.packages.test(specifier) ? [] : [specifier]
    if (zone.paths.some(path => (path === "own folder" ? ownFolder !== null && target.startsWith(ownFolder) : path.test(target)))) return []
    return zone.types?.test(target) && isOnlyTypes(text.slice(0, index)) ? [] : [specifier]
  })
}

// Whether the import statement that ends here names types alone.
function isOnlyTypes(before: string): boolean {
  const statement = before.slice(Math.max(before.lastIndexOf("\nimport "), before.lastIndexOf("\nexport "), 0)).trim()
  if (/^(import|export) type\b/.test(statement)) return true
  const names = /^(?:import|export) \{([^}]*)\}$/.exec(statement)?.[1]?.split(",").map(name => name.trim()).filter(Boolean)
  return names !== undefined && names.length > 0 && names.every(name => name.startsWith("type "))
}

test.each([
  ["contracts/read.ts", `import { SQL } from "bun"`],
  ["contracts/read.ts", `import type { Config } from "../backend/src/shared/config"`],
  ["src/modules/memory/index.ts", `import { drizzle } from "drizzle-orm/bun-sql"`],
  ["src/modules/memory/index.ts", `import { generateText } from "ai"`],
  ["src/modules/memory/search.ts", `import { openDatabase } from "../../infrastructure/postgres/database"`],
  ["src/modules/memory/search.ts", `import { revisions } from "../belief/tables"`],
  ["src/modules/memory/search.ts", `import { Belief } from "@beliefloop/contracts/cognition/belief"`],
  ["src/modules/memory/search.ts", `import { Belief } from "../../../../contracts"`],
  ["src/modules/memory/search.ts", `const sdk = await import("openai")`],
  ["src/modules/investigator/prompt.ts", `import { loadExpectations } from "../../../evals/expectations"`],
  ["tests/doubles/model.ts", `import { loadExpectations } from "../../evals/expectations"`],
  ["tests/doubles/model.ts", `export * from "../../src/infrastructure/models/gateway"`],
  ["src/modules/dream/dream.ts", `import { createDeepSeek } from "@ai-sdk/deepseek"`],
  ["src/modules/dream/dream.ts", `import { createModelSettings } from "../models"`],
  ["src/application/models.ts", `import { PROVIDERS } from "../infrastructure/models"`],
  ["src/infrastructure/models/generation.ts", `import { createDeepSeek } from "@ai-sdk/deepseek"`],
  ["src/infrastructure/postgres/settings-store.ts", `import { generateText } from "ai"`],
  ["src/infrastructure/models/providers/deepseek.ts", `import { callOnce } from "../calls"`],
  ["src/infrastructure/models/providers/deepseek.ts", `import { createSettings } from "../../../modules/settings"`],
  ["src/http/api.ts", `import { createMemory } from "../modules/memory"`],
  ["src/application/evidence.ts", `import { Hono } from "hono"`],
  ["src/modules/memory/index.ts", `import { Session } from "@beliefloop/contracts/http"`],
  ["src/application/runtime/index.ts", `import { createBeliefViews } from "../evidence/beliefs"`],
  ["src/application/setup.ts", `import { createBeliefViews } from "./evidence/beliefs"`],
  ["src/application/evidence/index.ts", `import { sql } from "drizzle-orm"`],
  ["src/modules/memory/index.ts", `import { createSetupService } from "../../application/setup"`],
  ["src/infrastructure/postgres/setup-store.ts", `import { createSetupService } from "../../application/setup"`],
  ["src/infrastructure/postgres/setup-store.ts", `import { type SetupStore, createSetupService } from "../../application/setup"`],
  ["src/infrastructure/postgres/setup-store.ts", `import type { BeliefViews } from "../../application/evidence/beliefs"`],
  ["src/infrastructure/postgres/setup-store.ts", `import type { Foundation } from "../../composition/platform"`],
  ["src/composition/knowledge.ts", `import { createTicketGraph } from "../application/evidence/graph"`],
  ["src/runtime/runner.ts", `import { createSetupService } from "../application/setup"`],
  ["src/runtime/runner.ts", `import { type Notifications } from "../modules/notifications"`],
  ["src/modules/investigation/investigator.ts", `import type { Citation } from "../assistant"`],
  ["src/infrastructure/postgres/interaction-store.ts", `import { notifications } from "../../../db/core/schema/notifications"`],
  ["src/infrastructure/postgres/canonical-stores.ts", `import type { RecordSearch } from "../../application/discovery"`],
  ["src/infrastructure/postgres/ranked-search.ts", `import { notifications } from "../../../db/core/schema/notifications"`],
  ["src/infrastructure/postgres/intake-store.ts", `import { NOTIFICATION_KINDS } from "@beliefloop/contracts/http"`],
  ["src/modules/dream/dream.ts", `const audit = require("../audit")`],
  ["contracts/ticket.ts", `import type { Citation } from "./http/assistant"`],
  ["db/core/schema/trace.ts", `import type { Span } from "../../../src/application/analytics"`],
  ["src/modules/memory/search.ts", `import { beliefs } from "../../../db/core/schema/cognition"`],
])("flags %s: %s", (file, statement) => {
  expect(violations(file, statement)).toHaveLength(1)
})

test.each([
  ["src/modules/memory/search.ts", `import { Belief } from "@beliefloop/contracts"`],
  ["src/modules/memory/search.ts", `import { rank } from "./ranking/fuse"`],
  ["src/modules/memory/search.ts", `import { createLifecycle } from "../cognitive-core"`],
  ["src/modules/sessions/index.ts", `import { AuditAction } from "../audit"`],
  ["src/infrastructure/postgres/beliefs.ts", `import { sql } from "drizzle-orm"`],
  ["src/application/evidence/graph.ts", `import { refOf } from "./beliefs"`],
  ["src/application/evidence/graph.ts", `import type { FindingViews } from "../findings"`],
  ["src/application/setup.ts", `import { createBeliefViews } from "./evidence"`],
  ["src/infrastructure/postgres/setup-store.ts", `import type { SetupStore } from "../../application/setup"`],
  ["src/infrastructure/postgres/setup-store.ts", `import { type SetupStore } from "../../application/setup"`],
  ["src/composition/knowledge.ts", `import { createEvidenceHandlers } from "../application/evidence"`],
  ["src/infrastructure/postgres/interaction-store.ts", `import { tickets } from "../../../db/core/schema/interaction"`],
])("allows %s: %s", (file, statement) => {
  expect(violations(file, statement)).toEqual([])
})

test("every table and adapter of PostgreSQL belongs to the cognitive loops or to the product", () => {
  const files = ["src/infrastructure/postgres/**/*.ts", "db/**/*.ts"].flatMap(pattern => [...new Glob(pattern).scanSync(ROOT)]).filter(file => !file.endsWith("drizzle.config.ts")).map(file => file.slice(0, -".ts".length))
  expect(files.length).toBeGreaterThan(40)
  expect(files.filter(file => new RegExp(`^${COGNITIVE_STORE}$`).test(file) === new RegExp(`^${PRODUCT_STORE}$`).test(file))).toEqual([])
})

// Each file with the folder that its path starts at.
function filesOf(...folders: string[]): { file: string; at: string }[] {
  const shared = [...new Glob("contracts/**/*.ts").scanSync(REPOSITORY)].filter(file => !file.includes("node_modules/")).map(file => ({ file, at: REPOSITORY }))
  const own = folders.flatMap(folder => [...new Glob(`${folder}/**/*.ts`).scanSync(ROOT)].map(file => ({ file, at: ROOT })))
  for (const { length } of [shared, own]) expect(length).toBeGreaterThan(40)
  return [...shared, ...own]
}

test("the backend and the contracts respect their import boundaries", async () => {
  const found: string[] = []
  for (const { file, at } of filesOf("db", "evals", "src", "tests")) {
    if (file === "tests/contract/boundaries.test.ts") continue
    const text = await Bun.file(join(at, file)).text()
    found.push(...violations(file, text).map(specifier => `${file} -> ${specifier}`))
  }
  expect(found).toEqual([])
})

// Follows what runs. An import of types alone leaves nothing behind, so it cannot close a cycle.
function cyclesIn(graph: ReadonlyMap<string, string[]>): string[][] {
  const found: string[][] = []
  const done = new Set<string>()
  const visit = (file: string, path: string[]): void => {
    if (path.includes(file)) return void found.push([...path.slice(path.indexOf(file)), file])
    if (done.has(file)) return
    for (const next of graph.get(file) ?? []) visit(next, [...path, file])
    done.add(file)
  }
  for (const file of graph.keys()) visit(file, [])
  return found
}

function runtimeImports(file: string, text: string, files: ReadonlySet<string>): string[] {
  return [...text.matchAll(IMPORT)].flatMap(({ index, 1: specifier = "" }) => {
    const target = targetOf(file, specifier)
    if (!target || isOnlyTypes(text.slice(0, index))) return []
    return [`${target}.ts`, `${target}/index.ts`].filter(path => files.has(path))
  })
}

test("finds a cycle, and not one of types alone", () => {
  const files = { "src/a.ts": `import { b } from "./b"`, "src/b.ts": `import { a } from "./a"`, "src/c.ts": `import type { a } from "./d"`, "src/d.ts": `import { c } from "./c"` }
  const known = new Set(Object.keys(files))
  expect(cyclesIn(new Map(Object.entries(files).map(([file, text]) => [file, runtimeImports(file, text, known)])))).toEqual([["src/a.ts", "src/b.ts", "src/a.ts"]])
})

test("no part of the server imports itself in a circle", async () => {
  const all = filesOf("db", "src")
  const files = new Set(all.map(({ file }) => file))
  const graph = new Map<string, string[]>()
  for (const { file, at } of all) graph.set(file, runtimeImports(file, await Bun.file(join(at, file)).text(), files))
  expect(cyclesIn(graph)).toEqual([])
})

// One protocol has the name of a vendor, and a profile can name it. The contracts name vendors in examples alone.
const VENDOR = /deepseek|openrouter|qwen|dashscope|openai(?!-?compatible)/i
test("no vendor of models is named outside of its own definition", async () => {
  const named = []
  for (const { file, at } of filesOf("src")) {
    if (file.startsWith("src/") && !MODEL_VENDORS.test(file) && VENDOR.test(await Bun.file(join(at, file)).text())) named.push(file)
  }
  expect(named).toEqual([])
})

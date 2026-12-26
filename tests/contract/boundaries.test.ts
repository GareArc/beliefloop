import { expect, test } from "bun:test"
import { Glob } from "bun"
import { dirname, join, normalize } from "node:path"

const ROOT = new URL("../..", import.meta.url).pathname
const IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*["']([^"']+)["']/g
const MODULE_ENTRY = /^src\/modules\/[\w-]+(\/index)?$/

type Zone = { files: RegExp; paths: (RegExp | "own module")[]; packages: RegExp }

// The first zone that matches a file applies. Files outside every zone are unrestricted: the composition
// root, infrastructure adapters and tests.
const ZONES: Zone[] = [
  { files: /^contracts\//, paths: [/^contracts\//], packages: /^zod$/ },
  {
    files: /^src\/modules\//,
    paths: [/^contracts$/, /^src\/shared\//, MODULE_ENTRY, "own module"],
    packages: /^zod$/,
  },
  { files: /^src\/shared\//, paths: [/^contracts$/, /^src\/shared\//], packages: /^zod$/ },
  // The delivery layer knows HTTP and no module. The services behind it know the ports of modules and no HTTP library.
  { files: /^src\/http\//, paths: [/^contracts(\/http(\/examples)?)?$/, /^src\/(shared|http)\//], packages: /^(zod|hono(\/[\w/]+)?)$/ },
  { files: /^src\/application\//, paths: [/^contracts(\/http)?$/, /^src\/(shared|application)\//, MODULE_ENTRY], packages: /^zod$/ },
  { files: /^src\/runtime\//, paths: [/^contracts$/, /^src\/(shared|runtime)\//, MODULE_ENTRY], packages: /^zod$/ },
  { files: /^tests\/(doubles|conformance)\//, paths: [/^contracts$/, /^tests\//], packages: /^(bun:test|node:crypto)$/ },
  { files: /^evals\//, paths: [/^contracts$/], packages: /^(zod|node:(crypto|fs\/promises))$/ },
  {
    files: /^web\/src\//,
    paths: [/^contracts(\/http(\/examples)?)?$/, /^web\/src\//],
    packages:
      /^(@\/.+|@contracts(\/http(\/examples)?)?$|(react|react-dom|@tanstack\/react-router|@tanstack\/react-query|zustand|lucide-react|clsx|tailwind-merge|class-variance-authority|radix-ui|zod)(\/|$))/,
  },
]

function violations(file: string, text: string): string[] {
  const zone = ZONES.find(candidate => candidate.files.test(file))
  const ownModule = file.split("/").slice(0, 3).join("/") + "/"
  const specifiers = [...text.matchAll(IMPORT)].map(match => match[1]!)
  return specifiers.filter(specifier => {
    const target = specifier.startsWith(".") ? normalize(join(dirname(file), specifier)) : null
    if (target === "evals/expectations") return !file.endsWith(".test.ts")
    if (!zone) return false
    if (!target) return !zone.packages.test(specifier)
    return !zone.paths.some(path => (path === "own module" ? target.startsWith(ownModule) : path.test(target)))
  })
}

test.each([
  ["contracts/read.ts", `import { SQL } from "bun"`],
  ["contracts/read.ts", `import type { Config } from "../src/shared/config"`],
  ["src/modules/memory/index.ts", `import { drizzle } from "drizzle-orm/bun-sql"`],
  ["src/modules/memory/index.ts", `import { generateText } from "ai"`],
  ["src/modules/memory/search.ts", `import { openDatabase } from "../../infrastructure/postgres/database"`],
  ["src/modules/memory/search.ts", `import { revisions } from "../belief/tables"`],
  ["src/modules/memory/search.ts", `import { Belief } from "../../../contracts/cognition/belief"`],
  ["src/modules/memory/search.ts", `const sdk = await import("openai")`],
  ["src/modules/investigator/prompt.ts", `import { loadExpectations } from "../../../evals/expectations"`],
  ["tests/doubles/model.ts", `import { loadExpectations } from "../../evals/expectations"`],
  ["tests/doubles/model.ts", `export * from "../../src/infrastructure/models/gateway"`],
  ["src/http/api.ts", `import { createMemory } from "../modules/memory"`],
  ["src/application/evidence.ts", `import { Hono } from "hono"`],
  ["src/modules/memory/index.ts", `import { Session } from "../../../contracts/http"`],
  ["web/src/features/example.tsx", `import { createMemory } from "../../../src/modules/memory"`],
])("flags %s: %s", (file, statement) => {
  expect(violations(file, statement)).toHaveLength(1)
})

test.each([
  ["src/modules/memory/search.ts", `import { Belief } from "../../../contracts"`],
  ["src/modules/memory/search.ts", `import { rank } from "./ranking/fuse"`],
  ["src/modules/memory/search.ts", `import { createBeliefs } from "../belief"`],
  ["src/infrastructure/postgres/beliefs.ts", `import { sql } from "drizzle-orm"`],
  ["web/src/router.tsx", `import { Belief } from "@contracts"`],
  ["web/src/router.tsx", `import { cn } from "@/lib/utils"`],
])("allows %s: %s", (file, statement) => {
  expect(violations(file, statement)).toEqual([])
})

test("the repository respects its import boundaries", async () => {
  const found: string[] = []
  for (const pattern of ["contracts/**/*.ts", "evals/**/*.ts", "src/**/*.ts", "tests/**/*.ts", "web/src/**/*.{ts,tsx}"]) {
    for (const file of new Glob(pattern).scanSync(ROOT)) {
      if (file === "tests/contract/boundaries.test.ts") continue
      const text = await Bun.file(join(ROOT, file)).text()
      found.push(...violations(file, text).map(specifier => `${file} -> ${specifier}`))
    }
  }
  expect(found).toEqual([])
})

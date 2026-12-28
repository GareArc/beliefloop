import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, normalize } from "node:path"
import { expect, test } from "vitest"

// What each part of the frontend may import. backend/tests/contract/boundaries.test.ts looks after the backend, and
// scripts/check_boundaries.py after what one project may know of another.

const ROOT = join(import.meta.dirname, "..")
const IMPORT = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["']([^"']+)["']/g
const PATHS = /^src\//

// The first zone that matches a file applies.
const ZONES: { files: RegExp; packages: RegExp }[] = [
  // Only this folder sends requests. It checks each answer against the contract, and the generated SDK does not.
  { files: /^src\/api\//, packages: /^(@beliefloop\/api$|@\/api\/|@beliefloop\/contracts(\/http)?$|@tanstack\/react-query$|zustand(\/|$)|zod$|react$)/ },
  {
    files: /^src\//,
    packages:
      /^(@\/.+|@beliefloop\/contracts(\/http(\/examples)?)?$|(react|react-dom|@tanstack\/react-router|@tanstack\/react-query|zustand|lucide-react|clsx|tailwind-merge|class-variance-authority|radix-ui|zod|@pierre\/diffs|react-markdown|remark-gfm|three|@react-three\/fiber|@react-three\/drei|@react-three\/postprocessing|postprocessing)(\/|$))/,
  },
]

function violations(file: string, text: string): string[] {
  const zone = ZONES.find(({ files }) => files.test(file))!
  return [...text.matchAll(IMPORT)]
    .map(([, specifier = ""]) => specifier)
    .filter(specifier => !(specifier.startsWith(".") ? PATHS.test(normalize(join(dirname(file), specifier))) : zone.packages.test(specifier)))
}

test.each([
  ["src/features/example.tsx", `import { createMemory } from "../../../backend/src/modules/memory"`],
  ["src/features/example.tsx", `import { Belief } from "../../../contracts"`],
  ["src/features/example.tsx", `import { getTicket } from "@beliefloop/api"`],
])("flags %s: %s", (file, statement) => {
  expect(violations(file, statement)).toHaveLength(1)
})

test.each([
  ["src/router.tsx", `import { Belief } from "@beliefloop/contracts"`],
  ["src/router.tsx", `import { cn } from "@/lib/utils"`],
  ["src/api/client.ts", `import * as sdk from "@beliefloop/api"`],
])("allows %s: %s", (file, statement) => {
  expect(violations(file, statement)).toEqual([])
})

test("the frontend respects its import boundaries", () => {
  const files = readdirSync(join(ROOT, "src"), { recursive: true, encoding: "utf8" }).filter(file => /\.tsx?$/.test(file))
  expect(files.length).toBeGreaterThan(40)
  const found = files.flatMap(name => {
    const file = `src/${name}`
    return violations(file, readFileSync(join(ROOT, file), "utf8")).map(specifier => `${file} -> ${specifier}`)
  })
  expect(found).toEqual([])
})

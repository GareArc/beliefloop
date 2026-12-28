import { expect, test } from "bun:test"
import { ADMIN_URL } from "./support"

// The runner makes its databases beside that of a deployment, unless this names another server.
process.env.TEST_DATABASE_URL ??= ADMIN_URL
const { selftest } = await import("../../scripts/eval-gate3-selftest")

// SIMULATED model. The scorer has to pass a model that follows the feedback, and to fail each wrong one on exactly the
// checks that it breaks.
test("the Gate 3 runner reaches the end of every path, and its scorer catches wrong behaviour", async () => {
  const results = await selftest()
  expect(results.map(({ name, found }) => ({ name, found }))).toEqual(results.map(({ name, expected }) => ({ name, found: [...expected].sort() })))
}, 600_000)

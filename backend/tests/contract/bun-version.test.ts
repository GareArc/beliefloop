import { expect, test } from "bun:test"
import { packageManager } from "../../package.json"

test("this is the Bun that package.json names. docs/development.md says how to install it", () => {
  expect(`bun@${Bun.version}`).toBe(packageManager)
})

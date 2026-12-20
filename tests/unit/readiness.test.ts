import { expect, test } from "bun:test"
import { createHttpApp } from "../../src/infrastructure/http/app"

test.each([
  [true, 200],
  [false, 503],
])("readiness %p answers %p with the probe's report", async (ready, status) => {
  const report = { ready, detail: "from the probe" }
  const response = await createHttpApp(async () => report).request("/readyz")
  expect(response.status).toBe(status)
  expect(await response.json()).toEqual(report)
})

import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHttpApp } from "../../src/infrastructure/http/app"

let webDir = ""

beforeAll(async () => {
  webDir = await mkdtemp(join(tmpdir(), "beliefloop-web-"))
  await mkdir(join(webDir, "assets"), { recursive: true })
  await writeFile(join(webDir, "index.html"), "<!doctype html><html><body>workbench</body></html>")
  await writeFile(join(webDir, "favicon.svg"), "<svg></svg>")
  await writeFile(join(webDir, "assets", "app-abc123.js"), "console.log('ok')")
})

afterAll(async () => {
  if (webDir) await rm(webDir, { recursive: true, force: true })
})

const app = () => createHttpApp(async () => ({ ready: true }), { webDir })

test("serves index.html for root and client-side SPA routes with no-cache", async () => {
  for (const path of ["/", "/alerts", "/beliefs", "/conversations", "/activity"]) {
    const response = await app().request(path)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-cache")
    expect(await response.text()).toContain("workbench")
  }
})

test("serves hashed assets with immutable cache headers and supports HEAD", async () => {
  const response = await app().request("/assets/app-abc123.js")
  expect(response.status).toBe(200)
  expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable")
  expect(await response.text()).toBe("console.log('ok')")

  const head = await app().request("/assets/app-abc123.js", { method: "HEAD" })
  expect(head.status).toBe(200)
  expect(await head.text()).toBe("")
})

test("does not fall back to index.html for reserved API/SSE paths or missing files", async () => {
  for (const path of ["/api/alerts", "/events/stream", "/assets/missing.js", "/robots.txt"]) {
    const response = await app().request(path)
    expect(response.status).toBe(404)
  }
})

test("blocks path traversal and malformed URI encodings", async () => {
  expect((await app().request("/%2e%2e/package.json")).status).toBe(404)
  expect((await app().request("/%E0%A4%A")).status).toBe(400)
})

test("keeps /readyz prioritized when static webDir is configured", async () => {
  const response = await app().request("/readyz")
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ ready: true })
})

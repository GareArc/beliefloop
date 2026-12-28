import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test"
import { spawnApp } from "./spawn-app"
import { createMigratedDatabase } from "./support"

setDefaultTimeout(30_000)

let migrated: Awaited<ReturnType<typeof createMigratedDatabase>>
beforeEach(async () => {
  migrated = await createMigratedDatabase()
})
afterEach(() => migrated.drop())

const run = (...command: string[]) => spawnApp({ DATABASE_URL: migrated.url }, ["src/main.ts", ...command]).exit()
const events = (output: string) =>
  output
    .split("\n")
    .filter(line => line.startsWith("{"))
    .map(line => JSON.parse(line) as { event: string } & Record<string, unknown>)

// Neither command needs the embedding model here: the Space is empty, and search before any sync has no index.
test("search before any sync is unavailable and says so; sync then builds an index at the current watermark", async () => {
  const searched = await run("search", "--text", "default visibility")
  expect(searched.code).toBe(0)
  const result = events(searched.output).find(entry => entry.event === "searched")!
  expect(result).toMatchObject({
    query: { text: "default visibility", limit: 10, include_retired: false },
    hits: [],
    contributions: [
      { projection: "memory.hybrid", checkpoint: 0, status: "not_ready", coverage: "Nothing", hits: [] },
      { projection: "memory.cluster", checkpoint: 0, status: "not_ready", hits: [] },
    ],
  })

  const synced = await run("sync")
  expect(synced.code).toBe(0)
  expect(events(synced.output).find(entry => entry.event === "projection_synced")).toMatchObject({
    checkpoint: 0,
    rebuilt: true,
    activated: true,
    clusters: { projection: "memory.cluster", checkpoint: 0, status: "ready" },
  })
})

test("search refuses a query it cannot parse before it opens the database", async () => {
  for (const argv of [["search"], ["search", "--text", "x", "--limit", "51"], ["search", "--text", " "]]) {
    const { code, output } = await run(...argv)
    expect(code).toBe(1)
    expect(output).toContain("Usage: search --text <query>")
  }
})

test("rebuild-memory builds a new generation from Core alone; with its Memory database unreachable, sync fails and says so", async () => {
  expect((await run("sync")).code).toBe(0)
  const rebuilt = await run("rebuild-memory")
  expect(rebuilt.code).toBe(0)
  expect(events(rebuilt.output).find(entry => entry.event === "memory_rebuilt")).toMatchObject({
    checkpoint: 0,
    rebuilt: true,
    activated: true,
    clusters: { projection: "memory.cluster", status: "ready" },
  })

  const unreachable = { DATABASE_URL: migrated.url, MEMORY_DATABASE_URL: "postgres://user:hunter2@127.0.0.1:1/memory" }
  for (const [command, event] of [["sync", "projection_sync_failed"], ["rebuild-memory", "memory_rebuild_failed"]] as const) {
    const { code, output } = await spawnApp(unreachable, ["src/main.ts", command]).exit()
    expect(code).toBe(1)
    expect(events(output).map(entry => entry.event)).toEqual(expect.arrayContaining(["memory_unavailable", event]))
    expect(output).not.toContain("hunter2")
  }
})

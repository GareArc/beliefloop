import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { SQL } from "bun"
import { MEMORY_MIGRATIONS, readMigrations } from "../migrations"
import { spawnApp } from "./spawn-app"
import { administer, createEmptyDatabase, memoryUrlOf } from "./support"

let database: Awaited<ReturnType<typeof createEmptyDatabase>>

beforeEach(async () => {
  database = await createEmptyDatabase()
})

afterEach(() => database.drop())

async function query<T>(statement: string, url = database.url): Promise<T[]> {
  const client = new SQL(url, { max: 1 })
  const rows = await client.unsafe(statement)
  await client.close()
  return [...rows]
}

async function publicTables(url = database.url): Promise<string[]> {
  const rows = await query<{ name: string }>(
    "select table_name as name from information_schema.tables where table_schema = 'public'",
    url,
  )
  return rows.map(row => row.name).sort()
}

const appliedMigrations = async (url = database.url) => (await query("select 1 from drizzle.__drizzle_migrations", url)).length
const READY = {
  ready: true,
  core: { ready: true, database: "reachable" },
  memory: {
    ready: true,
    database: "reachable",
    migrated: true,
    extensions: { vector: expect.stringMatching(/^\d/), pg_trgm: expect.stringMatching(/^\d/) },
  },
  auth: { ready: true, problems: [], state: "configured" },
}

describe("startup", () => {
  test("migrates an empty database, creates and migrates its Memory database, becomes ready and stops cleanly", async () => {
    const app = spawnApp({ DATABASE_URL: database.url })
    const response = await fetch(`${await app.waitUntilListening()}/readyz`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(READY)
    expect(await publicTables()).toEqual((await readMigrations()).tables)
    expect(await publicTables(memoryUrlOf(database.url))).toEqual((await readMigrations(MEMORY_MIGRATIONS)).tables)
    const { code, output } = await app.exit("SIGTERM")
    expect(code).toBe(0)
    expect(output).toContain(`"event":"memory_database_created"`)
  })

  test("without a usable sign-in it serves its health probe and refuses everything else, and names the settings but no value", async () => {
    const app = spawnApp({ DATABASE_URL: database.url, GOOGLE_CLIENT_SECRET: undefined, GOOGLE_ALLOWED_DOMAIN: "https://wrong.example", SESSION_SECRET: "too-short-secret" })
    const url = await app.waitUntilListening()
    const probe = await fetch(`${url}/readyz`)
    const problems = ["GOOGLE_CLIENT_SECRET is required", "GOOGLE_ALLOWED_DOMAIN must be one domain, such as example.com", "SESSION_SECRET must have at least 32 characters"]
    expect([probe.status, await probe.json()]).toEqual([503, { ...READY, ready: false, auth: { ready: false, problems, state: "misconfigured" } }])
    for (const path of ["/api/session", "/api/findings", "/api/auth/google/login"]) {
      const refused = await fetch(`${url}${path}`, { headers: { "X-Member-Id": "alex" }, redirect: "manual" })
      expect([path, refused.status]).toEqual([path, 503])
    }
    const { output } = await app.exit("SIGTERM")
    expect(output).toContain(`"event":"sign_in_not_configured"`)
    expect(output).not.toContain("wrong.example")
    expect(output).not.toContain("too-short-secret")
  })

  test("restarts against an already migrated database", async () => {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      const app = spawnApp({ DATABASE_URL: database.url })
      await app.waitUntilListening()
      expect((await app.exit(signal)).code).toBe(0)
    }
    expect(await appliedMigrations()).toBe((await readMigrations()).entries.length)
    expect(await appliedMigrations(memoryUrlOf(database.url))).toBe((await readMigrations(MEMORY_MIGRATIONS)).entries.length)
  })

  test("serializes migrations when processes start together", async () => {
    const apps = Array.from({ length: 4 }, () => spawnApp({ DATABASE_URL: database.url }))
    await Promise.all(apps.map(app => app.waitUntilListening()))
    const exits = await Promise.all(apps.map(app => app.exit("SIGTERM")))
    expect(exits.map(exit => exit.code)).toEqual([0, 0, 0, 0])
    const { entries, tables } = await readMigrations()
    expect(await appliedMigrations()).toBe(entries.length)
    expect(await publicTables()).toEqual(tables)
    expect(await appliedMigrations(memoryUrlOf(database.url))).toBe((await readMigrations(MEMORY_MIGRATIONS)).entries.length)
  })
})

describe("missing dependencies", () => {
  test("never listens when the database is unreachable, and keeps the password out of the diagnostic", async () => {
    const { code, output } = await spawnApp({ DATABASE_URL: "postgres://user:hunter2@127.0.0.1:1/app" }).exit()
    expect(code).toBe(1)
    expect(output).toContain("startup_failed")
    expect(output).not.toContain("listening")
    expect(output).not.toContain("hunter2")
  })

  test("fails on a rejected password without printing it", async () => {
    const url = new URL(database.url)
    url.password = "hunter2"
    const { code, output } = await spawnApp({ DATABASE_URL: url.href }).exit()
    expect(code).toBe(1)
    expect(output).toContain("password authentication failed")
    expect(output).not.toContain("hunter2")
  })

  test("names the reason, and not the statement, if its role may not set the database up", async () => {
    const role = `role_${crypto.randomUUID().slice(0, 8)}`
    await administer(`create role ${role} login password 'hunter2'`)
    try {
      const url = Object.assign(new URL(database.url), { username: role, password: "hunter2" })
      const { code, output } = await spawnApp({ DATABASE_URL: url.href }).exit()
      expect(code).toBe(1)
      expect(output).toContain("startup_failed")
      expect(output).toContain("PostgreSQL reported SQLSTATE 42501")
      expect(output).not.toContain("CREATE")
      expect(output).not.toContain("hunter2")
    } finally {
      await administer(`drop role ${role}`)
    }
  })

  test("fails on invalid configuration without printing the value", async () => {
    const { code, output } = await spawnApp({ DATABASE_URL: "mysql://user:hunter2@host/app" }).exit()
    expect(code).toBe(1)
    expect(output).toContain("DATABASE_URL must be a postgres:// URL")
    expect(output).not.toContain("hunter2")
  })

  test("stops reporting ready when the database disappears", async () => {
    const app = spawnApp({ DATABASE_URL: database.url })
    const origin = await app.waitUntilListening()
    await database.drop()

    const response = await fetch(`${origin}/readyz`)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ ready: false, core: { ready: false, database: "unreachable" } })
    expect((await app.exit("SIGTERM")).code).toBe(0)
  })

  test("is not ready when an extension of the Memory database is missing, and says which database lacks it", async () => {
    const app = spawnApp({ DATABASE_URL: database.url })
    const origin = await app.waitUntilListening()
    await query("drop extension vector cascade", memoryUrlOf(database.url))

    const response = await fetch(`${origin}/readyz`)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      ready: false,
      core: { ready: true },
      memory: { ready: false, database: "reachable", extensions: { vector: null } },
    })
    await app.exit("SIGTERM")
  })

  test("fails at the start without a Memory database URL, and never uses the Core database in its place", async () => {
    const { code, output } = await spawnApp({ DATABASE_URL: database.url, MEMORY_DATABASE_URL: undefined }).exit()
    expect(code).toBe(1)
    expect(output).toContain("MEMORY_DATABASE_URL is required")
    expect(output).not.toContain("listening")
    expect(await publicTables()).toEqual([])
  })

  test("starts without its Memory database, says so, serves Core and reports Memory as not ready", async () => {
    // A server that refuses the connection: the Memory database cannot be prepared.
    const app = spawnApp({ DATABASE_URL: database.url, MEMORY_DATABASE_URL: "postgres://user:hunter2@127.0.0.1:1/memory" })
    const origin = await app.waitUntilListening()
    const response = await fetch(`${origin}/readyz`)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      ready: false,
      core: { ready: true, database: "reachable" },
      memory: { ready: false, database: "unreachable", migrated: false },
    })
    const { code, output } = await app.exit("SIGTERM")
    expect(code).toBe(0)
    expect(output).toContain(`"event":"memory_unavailable"`)
    expect(output).not.toContain("hunter2")
    expect(await publicTables()).toEqual((await readMigrations()).tables)
  })
})

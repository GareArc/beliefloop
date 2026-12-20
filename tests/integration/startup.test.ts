import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { SQL } from "bun"
import { createEmptyDatabase, spawnApp } from "./support"

let database: Awaited<ReturnType<typeof createEmptyDatabase>>

beforeEach(async () => {
  database = await createEmptyDatabase()
})

afterEach(() => database.drop())

async function query<T>(statement: string): Promise<T[]> {
  const client = new SQL(database.url, { max: 1 })
  const rows = await client.unsafe(statement)
  await client.close()
  return [...rows]
}

describe("startup", () => {
  test("migrates an empty database, becomes ready and stops cleanly", async () => {
    const app = spawnApp({ DATABASE_URL: database.url })
    const response = await fetch(`${await app.waitUntilListening()}/readyz`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      ready: true,
      database: "reachable",
      extensions: { vector: expect.stringMatching(/^\d/), pg_trgm: expect.stringMatching(/^\d/) },
    })
    expect(await query("select table_name from information_schema.tables where table_schema = 'public'")).toEqual([])
    expect((await app.exit("SIGTERM")).code).toBe(0)
  })

  test("restarts against an already migrated database", async () => {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      const app = spawnApp({ DATABASE_URL: database.url })
      await app.waitUntilListening()
      expect((await app.exit(signal)).code).toBe(0)
    }
    expect(await query("select 1 from drizzle.__drizzle_migrations")).toHaveLength(1)
  })

  test("serializes migrations when processes start together", async () => {
    const apps = Array.from({ length: 4 }, () => spawnApp({ DATABASE_URL: database.url }))
    await Promise.all(apps.map(app => app.waitUntilListening()))
    const exits = await Promise.all(apps.map(app => app.exit("SIGTERM")))
    expect(exits.map(exit => exit.code)).toEqual([0, 0, 0, 0])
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
    expect(await response.json()).toEqual({
      ready: false,
      database: "unreachable",
      extensions: { vector: null, pg_trgm: null },
    })
    expect((await app.exit("SIGTERM")).code).toBe(0)
  })

  test("is not ready when a required extension is missing", async () => {
    const app = spawnApp({ DATABASE_URL: database.url })
    const origin = await app.waitUntilListening()
    await query("drop extension vector")

    const response = await fetch(`${origin}/readyz`)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ ready: false, database: "reachable", extensions: { vector: null } })
    await app.exit("SIGTERM")
  })
})

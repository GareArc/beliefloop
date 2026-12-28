import { SQL } from "bun"
import { type Database, migrateDatabase, openDatabase } from "../../src/infrastructure/postgres/database"

const COMPOSE_URL = `postgres://beliefloop:beliefloop@127.0.0.1:${process.env.TEST_DB_PORT ?? 54321}/beliefloop`
export const ADMIN_URL = process.env.TEST_DATABASE_URL ?? COMPOSE_URL
const PROJECT_ROOT = new URL("../..", import.meta.url).pathname
const START_TIMEOUT_MS = 15_000

export const MIGRATIONS_FOLDER = new URL("../../db/core/migrations", import.meta.url).pathname
export const MEMORY_MIGRATIONS_FOLDER = new URL("../../db/memory/migrations", import.meta.url).pathname

export async function administer(statement: string, url = ADMIN_URL): Promise<void> {
  const client = new SQL(url, { max: 1 })
  await client.unsafe(statement)
  await client.close()
}

// The Memory database that goes with a Core database of these tests: the same server, the name with `_memory`. The
// application creates it on start if it does not exist, and `drop` of the Core database drops it too.
export function memoryUrlOf(coreUrl: string): string {
  const url = new URL(coreUrl)
  url.pathname = `${url.pathname}_memory`
  return url.href
}

// Its `drop` also drops the Memory database that `memoryUrlOf` names for it, if one was created.
export async function createEmptyDatabase(): Promise<{ url: string; drop(): Promise<void> }> {
  const name = `test_${crypto.randomUUID().replaceAll("-", "")}`
  await administer(`create database ${name}`)
  const url = new URL(ADMIN_URL)
  url.pathname = `/${name}`
  return {
    url: url.href,
    async drop() {
      await administer(`drop database if exists ${name} with (force)`)
      await administer(`drop database if exists ${name}_memory with (force)`)
    },
  }
}

// A Memory database with the Memory migrations applied, on its own: no Core tables.
export async function createMemoryDatabase(): Promise<{ url: string; database: Database; drop(): Promise<void> }> {
  const empty = await createEmptyDatabase()
  await migrateDatabase(empty.url, MEMORY_MIGRATIONS_FOLDER)
  const database = openDatabase(empty.url)
  return {
    url: empty.url,
    database,
    async drop() {
      await database.close()
      await empty.drop()
    },
  }
}

export async function createMigratedDatabase(): Promise<{ url: string; database: Database; drop(): Promise<void> }> {
  const empty = await createEmptyDatabase()
  await migrateDatabase(empty.url, MIGRATIONS_FOLDER)
  const database = openDatabase(empty.url)
  return {
    url: empty.url,
    database,
    async drop() {
      await database.close()
      await empty.drop()
    },
  }
}

// A complete sign-in configuration with invented values, so that the application is ready. Nobody can sign in with it.
export const SIGN_IN_ENVIRONMENT = {
  GOOGLE_CLIENT_ID: "simulated-client",
  GOOGLE_CLIENT_SECRET: "simulated-client-secret",
  GOOGLE_ALLOWED_DOMAIN: "example.com",
  PUBLIC_BASE_URL: "http://127.0.0.1:3000",
  SESSION_SECRET: "simulated-session-secret-of-32-characters",
  BOOTSTRAP_ADMIN_EMAIL: "admin@example.com",
}

// Unless `environment` names MEMORY_DATABASE_URL, the app gets the Memory database that `memoryUrlOf` names for its
// DATABASE_URL. Set it to undefined to start the app without one.
export function spawnApp(environment: Record<string, string | undefined>, command = ["src/main.ts"]) {
  const memory = "MEMORY_DATABASE_URL" in environment ? {} : { MEMORY_DATABASE_URL: defaultMemoryUrl(environment.DATABASE_URL) }
  const env = Object.fromEntries(
    Object.entries({ PATH: process.env.PATH ?? "", PORT: "0", ...SIGN_IN_ENVIRONMENT, ...memory, ...environment }).filter(([, value]) => value !== undefined),
  ) as Record<string, string>
  const child = Bun.spawn([process.execPath, ...command], {
    cwd: PROJECT_ROOT,
    env,
    stdout: "pipe",
    stderr: "pipe",
  })
  let output = ""
  const collect = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder()
    for await (const chunk of stream) output += decoder.decode(chunk, { stream: true })
  }
  const drained = Promise.all([collect(child.stdout), collect(child.stderr)])

  const findEvent = (event: string) =>
    output
      .split("\n")
      .filter(line => line.startsWith("{") && line.endsWith("}"))
      .map(line => JSON.parse(line) as { event: string; port?: number })
      .find(entry => entry.event === event)

  async function waitFor(event: string) {
    const deadline = Date.now() + START_TIMEOUT_MS
    while (Date.now() < deadline && child.exitCode === null) {
      const found = findEvent(event)
      if (found) return found
      await Bun.sleep(25)
    }
    throw new Error(`The app never logged ${event}:\n${output}`)
  }

  return {
    waitFor,
    waitUntilListening: async () => `http://127.0.0.1:${(await waitFor("listening")).port}`,
    async exit(signal?: NodeJS.Signals): Promise<{ code: number; output: string }> {
      if (signal) child.kill(signal)
      const code = await child.exited
      await drained
      return { code, output }
    },
  }
}

function defaultMemoryUrl(coreUrl: string | undefined) {
  if (coreUrl === undefined || !URL.canParse(coreUrl)) return undefined
  return memoryUrlOf(coreUrl)
}

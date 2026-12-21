import { SQL } from "bun"
import { type Database, migrateDatabase, openDatabase } from "../../src/infrastructure/postgres/database"

const COMPOSE_URL = `postgres://beliefloop:beliefloop@127.0.0.1:${process.env.DB_PORT ?? 54320}/beliefloop`
const ADMIN_URL = process.env.TEST_DATABASE_URL ?? COMPOSE_URL
const REPOSITORY_ROOT = new URL("../..", import.meta.url).pathname
const START_TIMEOUT_MS = 15_000

export const MIGRATIONS_FOLDER = new URL("../../drizzle", import.meta.url).pathname

export async function administer(statement: string): Promise<void> {
  const client = new SQL(ADMIN_URL, { max: 1 })
  await client.unsafe(statement)
  await client.close()
}

export async function createEmptyDatabase(): Promise<{ url: string; drop(): Promise<void> }> {
  const name = `test_${crypto.randomUUID().replaceAll("-", "")}`
  await administer(`create database ${name}`)
  const url = new URL(ADMIN_URL)
  url.pathname = `/${name}`
  return { url: url.href, drop: () => administer(`drop database if exists ${name} with (force)`) }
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

export function spawnApp(environment: Record<string, string>, command = ["src/main.ts"]) {
  const child = Bun.spawn([process.execPath, ...command], {
    cwd: REPOSITORY_ROOT,
    env: { PATH: process.env.PATH ?? "", PORT: "0", ...environment },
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

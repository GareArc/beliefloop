import { fileURLToPath } from "node:url"
import { createHttpApp } from "./infrastructure/http/app"
import { migrateDatabase, openDatabase, probeDatabase } from "./infrastructure/postgres/database"
import { loadConfig } from "./shared/config"

// Resolves for both src/main.ts and the bundled dist/main.js, which sit one level below the root.
const MIGRATIONS_FOLDER = fileURLToPath(new URL("../drizzle", import.meta.url))

function log(event: string, fields: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields }))
}

async function start(): Promise<void> {
  const config = loadConfig(process.env)
  await migrateDatabase(config.databaseUrl, MIGRATIONS_FOLDER)
  const database = openDatabase(config.databaseUrl)
  const app = createHttpApp(() => probeDatabase(database.db))
  const server = Bun.serve({ hostname: config.host, port: config.port, fetch: app.fetch })

  let stopping = false
  const stop = async (signal: string) => {
    if (stopping) return
    stopping = true
    log("stopping", { signal })
    await server.stop()
    await database.close()
    log("stopped")
    process.exit(0)
  }
  process.on("SIGTERM", stop)
  process.on("SIGINT", stop)
  // Last, because whoever waits for this line may stop the process right after it.
  log("listening", { host: config.host, port: server.port })
}

// Exit explicitly: Bun SQL keeps the process alive after a connection attempt times out.
start().catch((error: Error & { code?: string }) => {
  log("startup_failed", { error: error.name, code: error.code, message: error.message })
  process.exit(1)
})

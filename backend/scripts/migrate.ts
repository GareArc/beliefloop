import { migrateDatabase } from "../src/infrastructure/postgres/database"
import { createMemoryStorage } from "../src/infrastructure/postgres/memory-database"
import { loadConfig } from "../src/shared/config"

// Applies the migrations of both databases and exits, exactly as every start of the server does. Nothing else runs.
//   bun run db:migrate
const folder = (name: string) => Bun.fileURLToPath(new URL(`../db/${name}/migrations`, import.meta.url))
const { databaseUrl, memoryDatabaseUrl } = loadConfig(process.env)
await migrateDatabase(databaseUrl, folder("core"))
console.log("Core is up to date")
const memory = createMemoryStorage(memoryDatabaseUrl, folder("memory"))
await memory.prepare()
await memory.close()
console.log("Memory is up to date")

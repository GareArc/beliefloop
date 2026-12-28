import { defineConfig } from "drizzle-kit"

// The Memory database of M3. Its own schema files and its own migration history, apart from the Core database.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/infrastructure/postgres/memory-schema/*.ts",
  out: "./drizzle-memory",
})

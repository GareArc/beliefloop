import { defineConfig } from "drizzle-kit"

// Paths start at backend/, where `bun run db:generate` runs.
export default defineConfig({
  dialect: "postgresql",
  schema: "./db/core/schema/*.ts",
  out: "./db/core/migrations",
})

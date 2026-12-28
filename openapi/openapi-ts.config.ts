import { defineConfig } from "@hey-api/openapi-ts"

export default defineConfig({
  input: "./openapi.json",
  // `bun run docs:api --check` writes to another folder and compares the two.
  output: { path: process.env.SDK_DIRECTORY ?? "./sdk", module: { extension: ".js" } },
  logs: { file: false },
  plugins: ["@hey-api/typescript", "@hey-api/sdk", "@hey-api/client-fetch"],
})
